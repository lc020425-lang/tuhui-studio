import type { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { releaseGenerationSlot, reserveGenerationSlot, withGenerationQuotaTransaction } from '../src/services/generationQuota';
import { withDatabaseRetry } from '../src/utils/databaseRetry';
import { prisma } from '../src/utils/prisma';

const tx = {
  siteConfig: { findMany: vi.fn() }, user: { findUnique: vi.fn(), updateMany: vi.fn() },
  dailyGenerationQuota: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  userDailyGenerationQuota: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  generatedImage: { count: vi.fn() }, generatedVideo: { count: vi.fn() },
};
const reserve = () => reserveGenerationSlot(tx as unknown as Prisma.TransactionClient, 'user-1');
beforeEach(() => {
  vi.resetAllMocks();
  tx.siteConfig.findMany.mockResolvedValue([{ key: 'max_daily_gen', value: '100' }]);
  tx.user.findUnique.mockResolvedValue({ dailyGenerationQuota: 20, isActive: true, canUseWorkspace: true, canUseProductSuite: true });
  tx.user.updateMany.mockResolvedValue({ count: 1 });
  tx.dailyGenerationQuota.findUnique.mockResolvedValue({ count: 1 });
  tx.userDailyGenerationQuota.findUnique.mockResolvedValue({ count: 1 });
  tx.dailyGenerationQuota.updateMany.mockResolvedValue({ count: 1 });
  tx.userDailyGenerationQuota.updateMany.mockResolvedValue({ count: 1 });
});
describe('generation quota error messages', () => {
  it('identifies the exhausted site cap and does not reserve personal quota', async () => {
    tx.dailyGenerationQuota.updateMany.mockResolvedValue({ count: 0 });
    await expect(reserve()).rejects.toMatchObject({ statusCode: 429, message: '全站今日生成额度（100 次）已用完，请明天再试或联系管理员' });
    expect(tx.userDailyGenerationQuota.updateMany).not.toHaveBeenCalled();
  });
  it('identifies the exhausted personal cap and releases the site reservation', async () => {
    tx.userDailyGenerationQuota.updateMany.mockResolvedValue({ count: 0 });
    await expect(reserve()).rejects.toMatchObject({ statusCode: 429, message: '你的今日生成额度（20 次）已用完' });
    expect(tx.dailyGenerationQuota.updateMany).toHaveBeenLastCalledWith({ where: { date: expect.any(String), count: { gt: 0 } }, data: { count: { decrement: 1 } } });
  });
});

describe('generation admission checks account permissions', () => {
  it.each([
    [{ isActive: false, canUseWorkspace: true, canUseProductSuite: true }, '账户已停用'],
    [{ isActive: true, canUseWorkspace: false, canUseProductSuite: false }, '当前账户没有此生成操作的使用权限'],
  ])('rejects an unauthorized account before reserving anything: %j', async (account, message) => {
    tx.user.findUnique.mockResolvedValue({ dailyGenerationQuota: 20, ...account });
    await expect(reserve()).rejects.toMatchObject({ statusCode: 403, message });
    expect(tx.dailyGenerationQuota.create).not.toHaveBeenCalled();
    expect(tx.dailyGenerationQuota.updateMany).not.toHaveBeenCalled();
    expect(tx.userDailyGenerationQuota.create).not.toHaveBeenCalled();
    expect(tx.userDailyGenerationQuota.updateMany).not.toHaveBeenCalled();
  });
  it.each([
    { action: 'workspace' as const, canUseWorkspace: true, canUseProductSuite: false },
    { action: 'product-suite' as const, canUseWorkspace: false, canUseProductSuite: true },
  ])('按具体动作权限受理：%j', async ({ action, ...permissions }) => {
    tx.user.findUnique.mockResolvedValue({ dailyGenerationQuota: 20, isActive: true, ...permissions });
    await expect(reserveGenerationSlot(tx as unknown as Prisma.TransactionClient, 'user-1', action)).resolves.toEqual({ allowPublic: true });
    expect(tx.user.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe('generation quota release after account deletion', () => {
  it('releases the original day global reservation without touching another user or going negative', async () => {
    let siteUsed = 1;
    tx.dailyGenerationQuota.updateMany.mockImplementation(async ({ where }: { where: { date?: string } }) => {
      expect(where.date).toBe('2026-10-25');
      if (siteUsed > 0) { siteUsed -= 1; return { count: 1 }; }
      return { count: 0 };
    });
    tx.userDailyGenerationQuota.updateMany.mockImplementation(async () => {
      throw new Error('A deleted account must not target personal quota rows');
    });
    const reservationDate = new Date(2026, 9, 25, 23, 59);
    await releaseGenerationSlot(tx as unknown as Prisma.TransactionClient, null, reservationDate);
    expect(siteUsed).toBe(0);
    await releaseGenerationSlot(tx as unknown as Prisma.TransactionClient, null, reservationDate);
    expect(siteUsed).toBe(0);
    expect(tx.userDailyGenerationQuota.updateMany).not.toHaveBeenCalled();
  });
});


afterEach(() => vi.unstubAllEnvs());
it('forces new personal images private even when the stored site setting allows public generation', async () => {
  vi.stubEnv('APP_EDITION', 'personal');
  tx.siteConfig.findMany.mockResolvedValue([{ key: 'allow_public', value: 'true' }, { key: 'max_daily_gen', value: '100' }]);
  await expect(reserve()).resolves.toEqual({ allowPublic: false });
});

describe('quota concurrency serialization and retry jitter', () => {
  it('caps and jitters retry delays when requested', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const result = await withDatabaseRetry('jitter test', async () => {
      attempts += 1;
      if (attempts < 4) {
        const err = Object.assign(new Error('write conflict'), { code: 'P2034' });
        throw err;
      }
      return 'ok';
    }, {
      maxAttempts: 5,
      initialDelayMs: 10,
      maxDelayMs: 25,
      jitter: true,
      onRetry: ({ delayMs }) => delays.push(delayMs),
    });
    expect(result).toBe('ok');
    expect(delays).toHaveLength(3);
    expect(delays.every(delay => delay >= 1 && delay <= 38)).toBe(true);
  });

  it('serializes concurrent in-process quota transactions to avoid P2034 contention', async () => {
    let active = 0;
    let maxActive = 0;
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: (client: unknown) => Promise<unknown>) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 10));
      try {
        return await fn(tx);
      } finally {
        active -= 1;
      }
    }) as unknown as typeof prisma.$transaction);
    try {
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, idx) => withGenerationQuotaTransaction(`burst-${idx}`, async () => idx)),
      );
      expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(maxActive).toBe(1);
    } finally {
      txSpy.mockRestore();
    }
  });
});
