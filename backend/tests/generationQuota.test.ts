import type { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reserveGenerationSlot } from '../src/services/generationQuota';

const tx = {
  siteConfig: { findMany: vi.fn() }, user: { findUnique: vi.fn() },
  dailyGenerationQuota: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  userDailyGenerationQuota: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  generatedImage: { count: vi.fn() }, generatedVideo: { count: vi.fn() },
};
const reserve = () => reserveGenerationSlot(tx as unknown as Prisma.TransactionClient, 'user-1');
beforeEach(() => {
  vi.resetAllMocks();
  tx.siteConfig.findMany.mockResolvedValue([{ key: 'max_daily_gen', value: '100' }]);
  tx.user.findUnique.mockResolvedValue({ dailyGenerationQuota: 20, isActive: true, canUseWorkspace: true, canUseProductSuite: true });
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
    [{ isActive: true, canUseWorkspace: false, canUseProductSuite: false }, '当前账户没有图像生成模块使用权限'],
  ])('rejects an unauthorized account before reserving anything: %j', async (account, message) => {
    tx.user.findUnique.mockResolvedValue({ dailyGenerationQuota: 20, ...account });
    await expect(reserve()).rejects.toMatchObject({ statusCode: 403, message });
    expect(tx.dailyGenerationQuota.create).not.toHaveBeenCalled();
    expect(tx.dailyGenerationQuota.updateMany).not.toHaveBeenCalled();
    expect(tx.userDailyGenerationQuota.create).not.toHaveBeenCalled();
    expect(tx.userDailyGenerationQuota.updateMany).not.toHaveBeenCalled();
  });
  it.each([{ canUseWorkspace: true, canUseProductSuite: false }, { canUseWorkspace: false, canUseProductSuite: true }])('accepts either image generation module: %j', async permissions => {
    tx.user.findUnique.mockResolvedValue({ dailyGenerationQuota: 20, isActive: true, ...permissions });
    await expect(reserve()).resolves.toEqual({ allowPublic: true });
  });
});
