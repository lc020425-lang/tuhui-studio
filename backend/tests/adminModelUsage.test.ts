import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ images: vi.fn(), videos: vi.fn(), users: vi.fn(), providers: vi.fn(), catalog: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: { generatedImage: { groupBy: mocks.images }, generatedVideo: { groupBy: mocks.videos }, user: { findMany: mocks.users }, apiConfig: { findMany: mocks.providers }, $queryRaw: mocks.catalog } }));
import { adminRouter } from '../src/routes/admin';

type RecordRow = { provider: string; model: string; userId: string | null; status: string; createdAt: Date };
type UsageWhere = { createdAt?: { gte: Date; lt: Date }; OR?: UsageWhere[]; provider?: string; model?: string };
type UsageRanking = { provider: string; model: string; providerLabel?: string; total: number; users: unknown[] };
type UsageResponse = { models: Array<{ provider: string; model: string }>; rankings: UsageRanking[]; filter: string | null; range: Record<string, unknown> };
let images: RecordRow[]; let videos: RecordRow[];
const row = (provider: string, model: string, userId: string | null, status: string, date = '2026-10-19T12:00:00'): RecordRow => ({ provider, model, userId, status, createdAt: new Date(date) });
function matches(item: RecordRow, where: UsageWhere): boolean {
  if (where.createdAt && !(item.createdAt >= where.createdAt.gte && item.createdAt < where.createdAt.lt)) return false;
  if (where.OR && !where.OR.some(part => matches(item, part))) return false;
  return (!where.provider || item.provider === where.provider) && (!where.model || item.model === where.model);
}
function group(items: RecordRow[], args: { by: Array<keyof RecordRow>; where?: UsageWhere }) {
  const groups = new Map<string, Record<string, unknown> & { _count: { _all: number } }>();
  for (const item of items.filter(item => matches(item, args.where || {}))) {
    const values = Object.fromEntries(args.by.map((key: keyof RecordRow) => [key, item[key]]));
    const key = JSON.stringify(values); const result = groups.get(key) || { ...values, _count: { _all: 0 } };
    result._count._all += 1; groups.set(key, result);
  }
  return [...groups.values()];
}
async function usage(query: Record<string, unknown> = {}): Promise<UsageResponse> {
  const route = adminRouter.stack.find(layer => layer.route?.path === '/usage/models')!.route;
  return new Promise((resolve, reject) => route.stack.at(-1)!.handle({ query: { start: '2026-10-18', end: '2026-10-19', ...query } }, { json: resolve }, reject));
}
beforeEach(() => {
  vi.resetAllMocks();
  images = [row('openai', 'shared', 'a', 'completed'), row('openai', 'shared', 'a', 'failed'), row('openai', 'shared', 'b', 'pending'), row('openai', 'shared', null, 'completed'), row('custom-usage-test', 'shared', 'missing', 'completed'), row('openai', 'anonymous-only', null, 'completed'), row('openai', 'outside-range', 'a', 'completed', '2026-10-01T12:00:00')];
  videos = [row('openai', 'shared', 'a', 'completed'), row('openai', 'shared', 'b', 'failed'), row('openai', 'other', 'b', 'queued')];
  mocks.images.mockImplementation(async args => group(images, args)); mocks.videos.mockImplementation(async args => group(videos, args));
  mocks.users.mockImplementation(async ({ where }) => [{ id: 'a', username: '甲' }, { id: 'b', username: '乙' }].filter(user => where.id.in.includes(user.id)));
  mocks.providers.mockResolvedValue([{ provider: 'custom-usage-test', displayName: '团队网关' }]);
  mocks.catalog.mockImplementation(async (_sql, start, end) => group([...images, ...videos], { by: ['provider', 'model'], where: { createdAt: { gte: start, lt: end } } }).map(({ provider, model }) => ({ provider, model })));
});
describe('bounded admin model usage aggregation', () => {
  it('merges media, users and statuses with the existing totals and labels', async () => {
    const response = await usage();
    expect(response.rankings.find(rank => rank.provider === 'openai' && rank.model === 'shared')).toMatchObject({ total: 5, users: [{ userId: 'a', username: '甲', count: 3, completed: 2, failed: 1 }, { userId: 'b', username: '乙', count: 2, completed: 0, failed: 1 }] });
    expect(response.rankings.find(rank => rank.model === 'anonymous-only')).toMatchObject({ total: 0, users: [] });
    expect(response.rankings.find(rank => rank.provider === 'custom-usage-test')).toMatchObject({ providerLabel: '团队网关', total: 1, users: [{ userId: 'missing', username: null, count: 1, completed: 1, failed: 0 }] });
    expect(response.models.some(model => model.model === 'outside-range')).toBe(false);
    expect(response.rankings.map(rank => rank.total)).toEqual([5, 1, 1, 0]);
    for (const mock of [mocks.images, mocks.videos]) { expect(mock).toHaveBeenCalledOnce(); expect(mock).toHaveBeenCalledWith({ by: ['provider', 'model', 'userId', 'status'], where: { createdAt: { gte: expect.any(Date), lt: expect.any(Date) } }, _count: { _all: true } }); }
    expect(mocks.users).toHaveBeenCalledOnce(); expect(mocks.providers).toHaveBeenCalledOnce();
  });
  it.each(['shared', 'openai::shared'])('filters ranking %s in the database while retaining all model choices', async model => {
    const response = await usage({ model, limit: 1 });
    expect(response.filter).toBe(model); expect(response.models).toHaveLength(4);
    expect(response.rankings).toHaveLength(model.includes('::') ? 1 : 2);
    expect(response.rankings[0]).toMatchObject({ total: 5, users: [{ userId: 'a', count: 3 }] });
    for (const mock of [mocks.images, mocks.videos]) {
      expect(mock).toHaveBeenCalledOnce();
      const args = mock.mock.calls[0][0];
      expect(matches(row('openai', 'other', 'b', 'queued'), args.where)).toBe(false);
    }
    expect(mocks.catalog).toHaveBeenCalledOnce();
    expect(mocks.users).toHaveBeenCalledOnce(); expect(mocks.providers).toHaveBeenCalledOnce();
  });
  it('keeps the 100-model cap before sorting rankings by total', async () => {
    images = Array.from({ length: 105 }, (_, index) => row('openai', 'model-' + String(index).padStart(3, '0'), 'a', 'completed')); videos = [];
    const response = await usage({ limit: 1 });
    expect(response.models).toHaveLength(105); expect(response.rankings).toHaveLength(100);
    expect(response.rankings.at(-1)?.model).toBe('model-099');
    expect(mocks.images).toHaveBeenCalledOnce(); expect(mocks.videos).toHaveBeenCalledOnce(); expect(mocks.users).toHaveBeenCalledOnce();
  });
  it('returns the same empty shape without needless identity queries', async () => {
    images = []; videos = [];
    expect(await usage()).toMatchObject({ models: [], rankings: [], filter: null, range: { start: '2026-10-18', end: '2026-10-19', days: 2 } });
    expect(mocks.users).not.toHaveBeenCalled(); expect(mocks.providers).not.toHaveBeenCalled();
  });
});
