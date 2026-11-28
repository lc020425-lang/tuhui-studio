import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeneratedVideo, Prisma } from '@prisma/client';

type LooseRecord = Record<string, unknown>;
type WhereCondition = { in?: unknown[]; gt?: unknown; lte?: unknown };

const state = vi.hoisted(() => ({ row: null as LooseRecord | null, refunds: 0, query: null as unknown, site: 0 }));
function matches(row: LooseRecord | null, where?: LooseRecord): boolean {
  if (!row) return false;
  return Object.entries(where || {}).every(([key, value]) => {
    if (key === 'OR') return (value as LooseRecord[]).some(item => matches(row, item));
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const cond = value as WhereCondition;
      if ('in' in cond) return Boolean(cond.in?.includes(row[key]));
      if ('gt' in cond) return row[key] !== null && (row[key] as number | Date) > (cond.gt as number | Date);
      if ('lte' in cond) return row[key] !== null && (row[key] as number | Date) <= (cond.lte as number | Date);
    }
    return row[key] === value;
  });
}
const video = vi.hoisted(() => ({
  updateMany: vi.fn(async ({ where, data }: { where?: LooseRecord; data: LooseRecord }) => {
    if (!matches(state.row, where)) return { count: 0 };
    for (const [key, value] of Object.entries(data)) {
      state.row![key] = value && typeof value === 'object' && 'increment' in value
        ? Number(state.row![key]) + Number((value as { increment: number }).increment)
        : value;
    }
    return { count: 1 };
  }),
  findFirst: vi.fn(async ({ where }: { where?: LooseRecord }) => matches(state.row, where) ? { ...state.row } : null),
  findUnique: vi.fn(async () => state.row ? { ...state.row } : null),
  findMany: vi.fn(async () => []),
}));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  generatedVideo: video,
  generatedImage: { findMany: vi.fn(async (query: unknown) => { state.query = query; return []; }) },
  agentChatMessage: { findMany: vi.fn(async () => []) },
  $transaction: <T>(action: (tx: unknown) => T) => action({ generatedVideo: video,
    dailyGenerationQuota: { updateMany: async () => { state.refunds += 1; return { count: 1 }; } },
    userDailyGenerationQuota: { updateMany: async () => ({ count: 1 }) },
  }),
} }));
vi.mock('../src/utils/databaseRetry', () => ({ withDatabaseRetry: <T>(_operation: string, action: () => T) => action(), isTransientDatabaseError: () => false }));

import { requestFingerprint } from '../src/services/requestFingerprint';
import { acquireVideoPollLease, failVideoGeneration, markVideoAcceptanceUnknown, releaseVideoPollLease } from '../src/services/videoGenerationLifecycle';
import { reserveGenerationSlot } from '../src/services/generationQuota';
import { decodeTaskCursor, getTask, listTasks } from '../src/modules/tasks/task.service';
import { taskCursorWhere } from '../src/modules/tasks/task.repository';
import { galleryFilters, galleryFilterValidation, encodeGalleryCursor, galleryCursorWhere, validGalleryCursor } from '../src/services/galleryQuery';
import { validationResult } from 'express-validator';

const id = '11111111-1111-4111-8111-111111111111';
beforeEach(() => {
  vi.clearAllMocks(); state.refunds = 0; state.query = null; state.site = 0;
  state.row = { id, userId: 'owner', status: 'in_progress', acceptanceState: 'accepted', createdAt: new Date(2026, 9, 28), pollOwner: null, pollLeaseUntil: null, pollEpoch: 0 };
});

describe('请求指纹与安全游标', () => {
  it('对象顺序不影响摘要，嵌套参数与附件数组次序影响摘要', () => {
    expect(requestFingerprint({ b: 2, a: { c: 1, d: undefined } })).toBe(requestFingerprint({ a: { c: 1 }, b: 2 }));
    expect(requestFingerprint({ images: ['a', 'b'] })).not.toBe(requestFingerprint({ images: ['b', 'a'] }));
    expect(requestFingerprint({ prompt: 'a', mask: 'x' })).not.toBe(requestFingerprint({ prompt: 'a', mask: 'y' }));
  });
  it('任务游标按kind与id在同一时间正确续页', () => {
    const cursor = { createdAt: '2026-10-29T00:00:00.000Z', kind: 'image' as const, id };
    expect(taskCursorWhere('video', cursor).OR).toHaveLength(2);
    expect(taskCursorWhere('agent_text', cursor).OR).toHaveLength(1);
    expect(taskCursorWhere('image', cursor).OR?.[1]).toMatchObject({ id: { lt: id } });
    expect(decodeTaskCursor(Buffer.from(JSON.stringify(cursor)).toString('base64url'))).toEqual(cursor);
    expect(() => decodeTaskCursor('bad')).toThrow('无效任务游标');
  });
  it('拒绝无效日历日期，画廊新游标不依赖存活锚点', async () => {
    expect(() => galleryFilters({ from: '2026-02-30' })).toThrow('日期格式无效');
    const encoded = encodeGalleryCursor({ id, createdAt: new Date('2026-10-29T00:00:00.000Z') });
    expect(validGalleryCursor(encoded)).toBe(true);
    const anchor = vi.fn();
    expect(await galleryCursorWhere(encoded, anchor)).toMatchObject({ OR: expect.any(Array) });
    expect(anchor).not.toHaveBeenCalled();
  });
  it('新筛选名称映射完整参数且date-only结束日为次日排他边界', () => {
    const filter = galleryFilters({ prompt: '商品', model: 'fixture-model', tag: '展示', lifecycle: 'kept', createdFrom: '2026-10-01', createdTo: '2026-10-29' });
    expect(filter).toEqual({ prompt: { contains: '商品' }, model: 'fixture-model', lifecycle: 'kept',
      createdAt: { gte: new Date(2026, 9, 1), lt: new Date(2026, 9, 30) } });
    expect(galleryFilters({ search: '旧词', from: '2026-10-01', to: '2026-10-29' })).toEqual(galleryFilters({ prompt: '旧词', createdFrom: '2026-10-01', createdTo: '2026-10-29' }));
    expect(galleryFilters({ search: '旧词', prompt: '新词' }).prompt).toEqual({ contains: '新词' });
  });
  it('新日期名称与lifecycle通过真实校验链，非法日期及逆序被拒绝', async () => {
    const validReq = { query: { prompt: '商品', tag: '展示', model: 'fixture', createdFrom: '2026-10-01', createdTo: '2026-10-29', lifecycle: 'kept' } };
    for (const validator of galleryFilterValidation) await validator.run(validReq);
    expect(validationResult(validReq).isEmpty()).toBe(true);
    for (const badQuery of [{ createdFrom: '2026-02-30' }, { createdFrom: '2026-10-30', createdTo: '2026-10-29' }, { lifecycle: 'unknown' }]) {
      const req = { query: badQuery };
      for (const validator of galleryFilterValidation) await validator.run(req);
      expect(validationResult(req).isEmpty()).toBe(false);
    }
    expect(() => galleryFilters({ createdTo: '2026-02-30' })).toThrow('日期格式无效');
  });
  it('旧UUID游标必须在本人可见集合定位', async () => {
    await expect(galleryCursorWhere(id, async () => null)).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('视频共享租约与单次退款', () => {
  it('同一任务只有一方持有租约，过期接管递增epoch，旧owner不能退款', async () => {
    const first = await acquireVideoPollLease(state.row as GeneratedVideo);
    expect(first).not.toBeNull();
    expect(await acquireVideoPollLease(state.row as GeneratedVideo)).toBeNull();
    state.row.pollLeaseUntil = new Date(0);
    const second = await acquireVideoPollLease(state.row as GeneratedVideo);
    expect(second?.pollEpoch).toBe(2);
    await expect(failVideoGeneration(id, '失败', {}, { lease: first!, definitive: true })).resolves.toBeNull();
    expect(state.refunds).toBe(0);
    await releaseVideoPollLease(id, first!);
    expect(state.row.pollOwner).toBe(second?.pollOwner);
  });
  it('失败仅退款一次并且不能覆写completed', async () => {
    const lease = await acquireVideoPollLease(state.row as GeneratedVideo);
    expect(await failVideoGeneration(id, '失败', {}, { lease: lease!, definitive: true })).toMatchObject({ status: 'failed' });
    expect(await failVideoGeneration(id, '失败', {}, { lease: lease!, definitive: true })).toBeNull();
    expect(state.refunds).toBe(1);
    state.row.status = 'completed';
    expect(await failVideoGeneration(id, '晚到失败')).toBeNull();
  });
  it('未知受理不退款，未提交的旧无ID任务只标待核对', async () => {
    state.row.status = 'queued'; state.row.acceptanceState = 'submitting';
    expect(await markVideoAcceptanceUnknown(id, 'owner')).toMatchObject({ acceptanceState: 'unknown_acceptance' });
    expect(await failVideoGeneration(id, '中断')).toBeNull();
    expect(state.refunds).toBe(0);
  });
  it('unknown CAS写失败仍返回submitting恢复行且不触发退款', async () => {
    state.row.status = 'in_progress'; state.row.acceptanceState = 'submitting';
    video.updateMany.mockRejectedValueOnce(new Error('fixture DB unavailable'));
    expect(await markVideoAcceptanceUnknown(id, 'owner')).toMatchObject({ acceptanceState: 'submitting' });
    expect(await failVideoGeneration(id, '中断')).toBeNull();
    expect(state.refunds).toBe(0);
  });
});

describe('动作权限和本人任务边界', () => {
  it.each(['workspace', 'agent', 'mask', 'video'] as const)('只有suite权限不能受理%s', async action => {
    const tx = { siteConfig: { findMany: async () => [] }, user: { findUnique: async () => ({ isActive: true, dailyGenerationQuota: 2, canUseWorkspace: false, canUseProductSuite: true }) } };
    await expect(reserveGenerationSlot(tx as unknown as Prisma.TransactionClient, 'owner', action)).rejects.toMatchObject({ statusCode: 403 });
  });
  it('product-suite按具体权限校验，并在事务内锁住权限行', async () => {
    const lock = vi.fn(async () => ({ count: 1 }));
    const tx = { siteConfig: { findMany: async () => [] }, user: { findUnique: async () => ({ isActive: true, dailyGenerationQuota: 2, canUseWorkspace: false, canUseProductSuite: true }), updateMany: lock },
      dailyGenerationQuota: { findUnique: async () => ({ count: 0 }), updateMany: async () => ({ count: 1 }) },
      userDailyGenerationQuota: { findUnique: async () => ({ count: 0 }), updateMany: async () => ({ count: 1 }) } };
    await expect(reserveGenerationSlot(tx as unknown as Prisma.TransactionClient, 'owner', 'product-suite')).resolves.toMatchObject({ allowPublic: true });
    expect(lock).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'owner', isActive: true, canUseProductSuite: true } }));
  });
  it('任务查询始终限定本人且不以gallery权限作为模块权限', async () => {
    await listTasks('owner', { workspace: true, suite: false, limit: 3, kind: 'mask' });
    expect(state.query.where.userId).toBe('owner');
    expect(state.query.where.AND).toEqual(expect.arrayContaining([{ action: 'mask' }, { NOT: { action: 'product-suite' } }]));
    await expect(getTask('other', 'image', id, { workspace: true, suite: false, limit: 1 })).rejects.toMatchObject({ statusCode: 404 });
    await expect(getTask('owner', 'unknown', id, { workspace: true, suite: false, limit: 1 })).rejects.toMatchObject({ statusCode: 404 });
  });
});
