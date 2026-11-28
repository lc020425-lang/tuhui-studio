import type * as ActualEnvironment from '../src/config/environment';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ images: vi.fn(), videos: vi.fn(), configs: vi.fn(), site: vi.fn(), page: vi.fn(), imageCount: vi.fn(), videoCount: vi.fn(), imageGroup: vi.fn(), videoGroup: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  generatedImage: { findMany: mocks.images, count: mocks.imageCount, groupBy: mocks.imageGroup },
  generatedVideo: { findMany: mocks.videos, count: mocks.videoCount, groupBy: mocks.videoGroup },
  apiConfig: { findMany: mocks.configs },
  siteConfig: { findMany: mocks.site },
  $queryRaw: mocks.page,
} }));
vi.mock('../src/services/imageAccess', () => ({ imageUrlForAccess: () => '/image.png', thumbnailUrlForAccess: () => '/thumbnail.png' }));
vi.mock('../src/services/videoAccess', () => ({ videoUrlForAccess: () => '/video.mp4' }));
vi.mock('../src/services/imageLifecycle', () => ({ getKeepRateStats: async () => ({}) }));
vi.mock('../src/config/environment', async original => ({ ...await original<typeof ActualEnvironment>(), environment: { isProduction: false, loginRateLimit: 100, generateRateLimit: 500 } }));
import { adminRouter } from '../src/routes/admin';
import { readableProviderName } from '../src/services/providerLabels';

const provider = 'custom-11111111-2222-3333-4444-555555666666';
beforeEach(() => {
  vi.resetAllMocks();
  mocks.imageCount.mockResolvedValue(1); mocks.videoCount.mockResolvedValue(1);
  // /dashboard 改为数据库聚合后，状态计数来自 groupBy 而非全量 findMany。
  mocks.imageGroup.mockResolvedValue([{ status: 'completed', _count: { _all: 1 } }]);
  mocks.videoGroup.mockResolvedValue([{ status: 'completed', _count: { _all: 1 } }]);
  mocks.page.mockResolvedValue([{ id: 'image-1', kind: 'image' }, { id: 'video-1', kind: 'video' }]);
  mocks.configs.mockResolvedValue([{ provider, displayName: '团队图像渠道', apiKey: 'never-expose-provider-key' }]);
  mocks.images.mockResolvedValue([{ id: 'image-1', provider, model: 'image-model', prompt: 'cup', status: 'completed', createdAt: new Date('2026-10-18T10:00:00Z'), userId: 'user-1',
    user: { id: 'user-1', username: 'designer', displayName: '设计同事', password: 'never-expose-password' }, browserToken: 'never-expose-token', jobPayload: 'never-expose-payload' }]);
  mocks.videos.mockResolvedValue([{ id: 'video-1', provider, model: 'video-model', prompt: 'turn', status: 'completed', createdAt: new Date('2026-10-18T09:00:00Z'), completedAt: new Date('2026-10-18T09:00:02Z'), userId: null, user: null }]);
});

async function logs(query: Record<string, unknown> = {}): Promise<{ items: Array<Record<string, unknown>>; total: number; page: number; totalPages: number }> {
  const route = adminRouter.stack.find(layer => layer.route?.path === '/logs')!.route;
  const handler = route.stack.at(-1)!.handle;
  return new Promise((resolve, reject) => handler({ query }, { json: resolve }, reject));
}

describe('admin generation log identities', () => {
  it('includes human-readable suppliers, models and owners for image and video logs without returning secrets', async () => {
    const response = await logs();
    expect(response.items[0]).toMatchObject({ kind: 'image', providerLabel: '团队图像渠道', model: 'image-model', userId: 'user-1', username: 'designer', userDisplayName: '设计同事' });
    expect(response.items[1]).toMatchObject({ kind: 'video', providerLabel: '团队图像渠道', model: 'video-model', userId: null, username: null, userDisplayName: null });
    expect(mocks.images).toHaveBeenCalledWith(expect.objectContaining({ include: { user: { select: { id: true, username: true, displayName: true } } } }));
    expect(JSON.stringify(response)).not.toContain('never-expose');
  });
  it('keeps old logs readable when a supplier has been removed', async () => {
    mocks.configs.mockResolvedValue([]);
    expect((await logs()).items[0].providerLabel).toBe('自定义供应商 · 666666');
  });
  it('uses supplied names first, recognizes built-ins and never invents a missing owner', () => {
    expect(readableProviderName(provider, '  团队网关  ')).toBe('团队网关');
    expect(readableProviderName('gemini')).toBe('Google Gemini');
    expect(readableProviderName('openai')).toBe('OpenAI');
  });
});

describe('acceptance dashboard and effective settings', () => {
  async function routeResult<T = Record<string, unknown>>(routePath: string): Promise<T> {
    const route = adminRouter.stack.find(layer => layer.route?.path === routePath)!.route;
    return new Promise((resolve, reject) => route.stack.at(-1)!.handle({ query: { start: '2026-10-18', end: '2026-10-19' } }, { json: resolve }, reject));
  }
  it.each([['团队图像渠道', '团队图像渠道'], [undefined, '自定义供应商 · 666666']])('labels recent activity for supplier %s with one config query', async (displayName, label) => {
    mocks.configs.mockResolvedValue(displayName ? [{ provider, displayName, isActive: true }] : []);
    expect((await routeResult<{ recentImages: Array<{ providerLabel: string }> }>('/dashboard')).recentImages[0].providerLabel).toBe(label);
    expect(mocks.configs).toHaveBeenCalledOnce();
    expect(mocks.configs).toHaveBeenCalledWith({ select: { provider: true, isActive: true, displayName: true } });
  });
  it('hides retired keys even when a legacy secret is still stored', async () => {
    mocks.site.mockResolvedValue([
      { key: 'site_name', value: 'Keep site' },
      { key: 'jev_api_key', value: 'retired-secret' },
      { key: 'clear_jev_api_key', value: 'true' },
      { key: 'agent_review_default', value: 'true' },
    ]);
    const response = await routeResult('/site-config');
    expect(response.site_name).toBe('Keep site');
    expect(JSON.stringify(response)).not.toMatch(/jev|agent_review_default|retired-secret/);
  });
  it('reports environment limits when no database overrides exist', async () => {
    mocks.site.mockResolvedValue([]);
    expect(await routeResult('/site-config')).toMatchObject({ effective_login_rate_limit: '100', effective_generate_rate_limit: '500' });
  });
  it('reports database overrides ahead of environment limits', async () => {
    mocks.site.mockResolvedValue([{ key: 'login_rate_limit', value: '9' }, { key: 'generate_rate_limit', value: '40' }]);
    expect(await routeResult('/site-config')).toMatchObject({ effective_login_rate_limit: '9', effective_generate_rate_limit: '40' });
  });
  it('redacts outbound proxy password and sub2api secrets from GET /site-config', async () => {
    mocks.site.mockResolvedValue([
      { key: 'outbound_proxy_password', value: 'enc:v1:secret-proxy' },
      { key: 'sub2api_admin_key', value: 'enc:v1:secret-admin' },
      { key: 'sub2api_model_bindings', value: 'enc:v1:secret-bindings' },
      { key: 'sub2api_model_catalog', value: 'enc:v1:secret-catalog' },
    ]);
    const setHeader = vi.fn();
    const route = adminRouter.stack.find(layer => layer.route?.path === '/site-config')!.route;
    const response = await new Promise<Record<string, unknown>>((resolve, reject) => route.stack.at(-1)!.handle({ query: {} }, { json: resolve, setHeader }, reject));
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    for (const key of ['outbound_proxy_password', 'sub2api_admin_key', 'sub2api_model_bindings', 'sub2api_model_catalog']) {
      expect(response[key]).toBe('');
      expect(response[`${key}_configured`]).toBe('true');
    }
    expect(JSON.stringify(response)).not.toContain('enc:v1:secret');
  });
});

describe('bounded combined image and video log pages', () => {
  function fixture() {
    const rows = [
      { id: 'same-id', kind: 'image', createdAt: new Date('2026-10-19T12:00:00Z') },
      { id: 'image-b', kind: 'image', createdAt: new Date('2026-10-19T10:00:00Z') },
      { id: 'image-a', kind: 'image', createdAt: new Date('2026-10-19T09:00:00Z') },
      { id: 'same-id', kind: 'video', createdAt: new Date('2026-10-19T11:00:00Z') },
      { id: 'video-z', kind: 'video', createdAt: new Date('2026-10-19T10:00:00Z') },
    ];
    mocks.imageCount.mockResolvedValue(3); mocks.videoCount.mockResolvedValue(2);
    mocks.page.mockImplementation(async (_sql, limit, skip) => [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id)).slice(skip, skip + limit));
    const details = (kind: string) => async (args: { where?: { id?: { in: string[] } } }) => rows.filter(row => row.kind === kind && (!args.where?.id || args.where.id.in.includes(row.id))).reverse().map(row => ({ ...row, provider, model: 'mock', prompt: row.id, status: 'completed', userId: null, user: null }));
    mocks.images.mockImplementation(details('image')); mocks.videos.mockImplementation(details('video'));
  }
  it.each([[1, ['image:same-id', 'video:same-id']], [2, ['video:video-z', 'image:image-b']], [3, ['image:image-a']], [4, []]])('returns page %s in stable cross-table order', async (page, expected) => {
    fixture();
    const response = await logs({ page, limit: 2 });
    expect(response.items.map(row => row.kind + ':' + row.id)).toEqual(expected);
    expect(response).toMatchObject({ total: 5, page, totalPages: 3 });
    expect(mocks.page).toHaveBeenCalledOnce();
    const [sql, pageLimit, offset] = mocks.page.mock.calls[0];
    expect(sql.join(' ')).toMatch(/UNION ALL/);
    expect(sql.join(' ')).toMatch(/ORDER BY "createdAt" DESC, "id" DESC/);
    expect([pageLimit, offset]).toEqual([2, (Number(page) - 1) * 2]);
    for (const mock of [mocks.images, mocks.videos]) for (const [args] of mock.mock.calls) {
      expect(args.where.id.in.length).toBeLessThanOrEqual(2);
      expect(args).not.toHaveProperty('take');
    }
    if (Number(page) === 4) { expect(mocks.images).not.toHaveBeenCalled(); expect(mocks.videos).not.toHaveBeenCalled(); }
  });
  it('does not fetch prior rows on a very deep empty page', async () => {
    fixture(); await logs({ page: 100000, limit: 100 });
    expect(mocks.page.mock.calls[0].slice(1)).toEqual([100, 9999900]);
    expect(mocks.images).not.toHaveBeenCalled(); expect(mocks.videos).not.toHaveBeenCalled();
  });
  it('queries GeneratedVideo directly when kind=video so videos are not buried behind newer images', async () => {
    mocks.videoCount.mockResolvedValue(4);
    mocks.videos.mockResolvedValue([
      {
        id: 'vid-latest',
        provider,
        model: 'grok-imagine-video-1.5',
        prompt: '展示服装',
        status: 'completed',
        createdAt: new Date('2026-11-26T09:25:16Z'),
        completedAt: new Date('2026-11-26T09:25:42Z'),
        videoUrl: '/videos/vid-latest.mp4',
        error: null,
        userId: 'user-1',
        user: { id: 'user-1', username: 'designer', displayName: '设计同事' },
      },
    ]);
    const response = await logs({ page: 1, limit: 20, kind: 'video', status: 'completed', q: '服装' });
    expect(mocks.page).not.toHaveBeenCalled();
    expect(mocks.images).not.toHaveBeenCalled();
    expect(mocks.videos).toHaveBeenCalledWith(expect.objectContaining({
      skip: 0,
      take: 20,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(response).toMatchObject({ total: 4, page: 1, totalPages: 1 });
    expect(response.items).toHaveLength(1);
    expect(response.items[0]).toMatchObject({
      id: 'vid-latest',
      kind: 'video',
      model: 'grok-imagine-video-1.5',
      duration: 26000,
    });
  });

  it('matches supplier display names in server-side log search for video and combined views', async () => {
    mocks.videoCount.mockResolvedValue(1);
    mocks.videos.mockResolvedValue([
      {
        id: 'vid-display',
        provider,
        model: 'grok-imagine-video-1.5',
        prompt: '走秀',
        status: 'completed',
        createdAt: new Date('2026-11-26T09:25:16Z'),
        completedAt: new Date('2026-11-26T09:25:42Z'),
        videoUrl: '/videos/vid-display.mp4',
        error: null,
        userId: null,
        user: null,
      },
    ]);
    await logs({ page: 1, limit: 20, kind: 'video', q: '团队图像渠道' });
    expect(mocks.configs).toHaveBeenCalledOnce();
    const videoWhere = mocks.videos.mock.calls[0][0].where;
    expect(JSON.stringify(videoWhere)).toContain(provider);
  });

  it('includes completed video metrics in /dashboard and /usage/model-trends', async () => {
    const dashboardRoute = adminRouter.stack.find(layer => layer.route?.path === '/dashboard')!.route;
    const dashboard = await new Promise<Record<string, unknown>>((resolve, reject) =>
      dashboardRoute.stack.at(-1)!.handle({ query: { start: '2026-10-18', end: '2026-10-19' } }, { json: resolve }, reject),
    );
    expect(dashboard).toMatchObject({
      totalImages: 1,
      totalVideos: 1,
      todayImages: 1,
      todayVideos: 1,
      rangeSummary: { total: 2, totalImages: 1, totalVideos: 1, imageSuccess: 1, videoSuccess: 1 },
    });

    mocks.images.mockResolvedValueOnce([{ provider, model: 'image-model', createdAt: new Date('2026-10-18T10:00:00Z') }])
      .mockResolvedValueOnce([]);
    mocks.videos.mockResolvedValueOnce([{ provider, model: 'video-model', createdAt: new Date('2026-10-18T11:00:00Z') }]);
    const trendsRoute = adminRouter.stack.find(layer => layer.route?.path === '/usage/model-trends')!.route;
    const trends = await new Promise<{ models: Array<{ model: string }>; points: Array<{ model: string; generated: number }> }>((resolve, reject) =>
      trendsRoute.stack.at(-1)!.handle({ query: { start: '2026-10-18', end: '2026-10-19' } }, { json: resolve }, reject),
    );
    expect(trends.models.map(item => item.model).sort()).toEqual(['image-model', 'video-model']);
    expect(trends.points.some(point => point.model === 'video-model' && point.generated === 1)).toBe(true);
  });
});
