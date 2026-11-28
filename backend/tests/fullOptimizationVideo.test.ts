import { beforeEach, describe, expect, it, vi } from 'vitest';

type LooseRow = Record<string, unknown>;
type WhereCond = { in?: unknown[]; gt?: unknown; lte?: unknown };

const state = vi.hoisted(() => ({ records: [] as LooseRow[], reserve: vi.fn(), release: vi.fn(), createRemote: vi.fn(), statusRemote: vi.fn(), loseAcceptance: false }));
function matches(row: LooseRow, where?: LooseRow): boolean {
  return Object.entries(where || {}).every(([key, value]) => {
    if (key === 'OR') return (value as LooseRow[]).some(item => matches(row, item));
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const cond = value as WhereCond;
      if ('in' in cond) return Boolean(cond.in?.includes(row[key]));
      if ('gt' in cond) return row[key] !== null && (row[key] as number | Date) > (cond.gt as number | Date);
      if ('lte' in cond) return row[key] !== null && (row[key] as number | Date) <= (cond.lte as number | Date);
    }
    return row[key] === value;
  });
}
vi.mock('../src/utils/prisma', () => {
  const generatedVideo = {
    findFirst: vi.fn(async ({ where }: { where?: LooseRow }) => { const row = state.records.find(row => matches(row, where)); return row ? { ...row } : null; }),
    findUnique: vi.fn(async ({ where }: { where?: LooseRow }) => { const row = state.records.find(row => matches(row, where)); return row ? { ...row } : null; }),
    findUniqueOrThrow: vi.fn(async ({ where }: { where?: LooseRow }) => ({ ...state.records.find(row => matches(row, where)) })),
    findMany: vi.fn(async ({ where }: { where?: LooseRow }) => state.records.filter(row => matches(row, where)).map(row => ({ ...row }))),
    create: vi.fn(async ({ data }: { data: LooseRow }) => {
      const row: LooseRow = { ...data, status: 'queued', acceptanceState: 'not_submitted', pollOwner: null, pollLeaseUntil: null, pollEpoch: 0,
        remoteTaskId: '', remoteVideoId: '', providerRequestId: null, videoUrl: '', progress: 0, error: null, storageDir: '', completedAt: null, updatedAt: data.createdAt };
      state.records.push(row); return { ...row };
    }),
    updateMany: vi.fn(async ({ where, data }: { where?: LooseRow; data: LooseRow }) => {
      if (state.loseAcceptance && data.acceptanceState === 'accepted') throw new Error('fixture：受理ID落库不可用');
      let count = 0;
      for (const row of state.records.filter(row => matches(row, where))) {
        for (const [key, value] of Object.entries(data)) {
          row[key] = value && typeof value === 'object' && 'increment' in value
            ? Number(row[key]) + Number((value as { increment: number }).increment)
            : value;
        }
        count += 1;
      }
      return { count };
    }),
  };
  const prisma = { generatedVideo,
    apiConfig: { findUnique: vi.fn(async () => ({ isActive: true, models: '["fixture-video"]', capabilities: '{}', apiKey: 'fixture-encrypted', baseUrl: 'https://fixture.invalid', apiProtocol: 'agnes-video' })) },
    $transaction: async <T>(action: (tx: { generatedVideo: typeof generatedVideo }) => Promise<T>) => action({ generatedVideo }),
  };
  return { prisma };
});
vi.mock('../src/services/generationQuota', () => ({
  reserveGenerationSlot: state.reserve, releaseGenerationSlot: state.release,
  withGenerationQuotaTransaction: async <T>(_operation: string, action: (tx: unknown) => Promise<T>) => {
    const { prisma } = await import('../src/utils/prisma'); return prisma.$transaction(action as never);
  },
}));
vi.mock('../src/utils/databaseRetry', () => ({ withDatabaseRetry: <T>(_name: string, action: () => T) => action(), withSerializedDatabaseWrite: <T>(_name: string, action: () => T) => action() }));
vi.mock('../src/middleware/auth', () => ({ userAuthMiddleware: (req: { userId?: string }, _res: unknown, next: () => void) => { req.userId = 'owner'; next(); }, requireUserPermission: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../src/middleware/rateLimits', () => ({ generateRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(), videoImageUploadRateLimit: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../src/services/aiProviders', () => ({ isCustomProviderName: () => true, isSupportedProvider: () => false, normalizeProviderName: (value: string) => value,
  normalizeCustomApiProtocol: (value: string) => value, isCustomVideoApiProtocol: () => true, parseCustomModelCapabilities: () => ({ 'fixture-video': { textToVideo: true } }) }));
vi.mock('../src/services/agnesVideo', () => ({ AgnesVideoProvider: class { create = state.createRemote; status = state.statusRemote; } }));
vi.mock('../src/services/grokVideo', () => ({ GrokVideoProvider: class {}, GROK_ASPECT_RATIOS: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9', '5:2'], isGrokVideoModel: () => false, isGrokVideoEditModel: () => false, resolveGrokVideoAssetUrl: (url: string) => url }));
vi.mock('../src/utils/apiKeyCrypto', () => ({ decryptApiKey: () => 'fixture-only' }));
vi.mock('../src/services/aiConcurrency', () => ({ withAiConcurrencyLimit: <T>(action: () => T) => action() }));
vi.mock('../src/services/videoStorage', () => ({ getVideoStorage: () => ({ save: vi.fn(), remove: vi.fn() }), getVideoUploadDirectory: () => '/fixture', videoStorageDirectoryForRecord: (value: string) => value, resolveVideoStorageDirectory: (value: string) => value }));
vi.mock('../src/services/videoAccess', () => ({ videoUrlForAccess: (row: { videoUrl?: string }) => row.videoUrl, videoSourceUrlForAccess: (name: string) => `/videos/sources/${name}` }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../src/services/imageHosting', () => ({ uploadImageToImgBB: vi.fn() }));
vi.mock('../src/utils/siteConfigSecret', () => ({ decryptSiteConfigSecret: vi.fn(), IMAGE_HOSTING_KEYS: {} }));

import { recoverInterruptedVideoGenerations, videoRouter } from '../src/routes/video';
import { VideoProviderError } from '../src/services/videoProviderError';
function dispatch(method: string, url: string, body: LooseRow = {}): Promise<{ status: number; body: LooseRow }> {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, body, query: {}, params: {}, headers: {}, ip: '127.0.0.1', get: () => undefined };
    const res = { statusCode: 200, status(code: number) { this.statusCode = code; return this; }, set() { return this; }, json(value: unknown) { resolve({ status: this.statusCode, body: value as LooseRow }); return this; } };
    (videoRouter as unknown as { handle: (r: unknown, s: unknown, next: (err?: Error & { statusCode?: number }) => void) => void }).handle(req, res, (error) => error ? res.status(error.statusCode || 500).json({ error: error.message }) : reject(new Error('未处理请求')));
  });
}
const payload = () => ({ provider: 'custom-fixture', model: 'fixture-video', prompt: '商品展示', mode: 'text', width: 1152, height: 648, numFrames: 121, frameRate: 24, requestKey: 'request-one' });
beforeEach(() => { vi.clearAllMocks(); state.records = []; state.loseAcceptance = false; state.createRemote.mockResolvedValue({ taskId: 'remote-one', videoId: '', status: 'in_progress', progress: 1, videoUrl: '', error: '' }); });

describe('视频提交故障注入', () => {
  it('does not steal a committed but not yet dispatched submission during rolling startup', async () => {
    const { prisma } = await import('../src/utils/prisma');
    const writes = vi.mocked(prisma.generatedVideo.updateMany);
    const original = writes.getMockImplementation()!;
    writes.mockImplementationOnce(async (arg) => {
      await recoverInterruptedVideoGenerations();
      return original(arg);
    });
    const result = await dispatch('POST', '/', payload());
    expect(result.body.acceptanceState).toBe('accepted');
    expect(state.createRemote).toHaveBeenCalledTimes(1);
    expect(state.reserve).toHaveBeenCalledTimes(1);
  });
  it('相同键相同全参仅一次远端提交，异参409', async () => {
    const first = await dispatch('POST', '/', payload());
    expect(first.status).toBe(202); expect(first.body.acceptanceState).toBe('accepted');
    expect((await dispatch('POST', '/', payload())).body.id).toBe(first.body.id);
    expect((await dispatch('POST', '/', { ...payload(), prompt: '另一需求' })).status).toBe(409);
    expect(state.createRemote).toHaveBeenCalledTimes(1); expect(state.reserve).toHaveBeenCalledTimes(1);
  });
  it('远端接受但ID保存失败，重启与同键重提不会重复付费或退款', async () => {
    state.loseAcceptance = true;
    const first = await dispatch('POST', '/', payload());
    expect(first.body.acceptanceState).toBe('unknown_acceptance');
    await recoverInterruptedVideoGenerations();
    expect((await dispatch('POST', '/', payload())).body.id).toBe(first.body.id);
    expect(state.createRemote).toHaveBeenCalledTimes(1); expect(state.release).not.toHaveBeenCalled();
    expect((await dispatch('GET', `/${first.body.id}`)).body.acceptanceState).toBe('unknown_acceptance');
  });
  it('网络超时不证明拒绝，保留unknown而不退款', async () => {
    state.createRemote.mockRejectedValue(new VideoProviderError('fixture超时', { retryable: true }));
    const response = await dispatch('POST', '/', payload());
    expect(response.status).toBe(202); expect(response.body.acceptanceState).toBe('unknown_acceptance');
    expect(state.release).not.toHaveBeenCalled();
  });
  it('明确拒绝退款一次，同键重放不会再次调用上游', async () => {
    state.createRemote.mockRejectedValue(new VideoProviderError('fixture包含敏感body', { statusCode: 422 }));
    const first = await dispatch('POST', '/', payload());
    expect(first.status).toBe(422); expect(first.body.error).not.toContain('敏感body');
    const replay = await dispatch('POST', '/', payload());
    expect(replay.body.status).toBe('failed'); expect(state.release).toHaveBeenCalledTimes(1); expect(state.createRemote).toHaveBeenCalledTimes(1);
  });
  it('旧客户端不传键是不同提交，不能伪称幂等', async () => {
    const { requestKey: _key, ...old } = payload();
    await dispatch('POST', '/', old); await dispatch('POST', '/', old);
    expect(state.createRemote).toHaveBeenCalledTimes(2); expect(state.records).toHaveLength(2);
  });
});

it('finishes an accepted remote video without a browser and never dispatches unknown work',async()=>{
  const {advanceStoredVideo}=await import('../src/modules/video/videoExecution.service');
  const res=await dispatch('POST','/',payload());expect(res.body.acceptanceState).toBe('accepted');
  state.statusRemote.mockResolvedValue({taskId:'remote-one',videoId:'',status:'failed',progress:0,videoUrl:'',error:'fixture'});
  const done=await advanceStoredVideo(state.records[0]);expect(done.status).toBe('failed');expect(state.release).toHaveBeenCalledTimes(1);
  await advanceStoredVideo({...state.records[0],status:'queued',acceptanceState:'unknown_acceptance',remoteTaskId:'',remoteVideoId:''});
  expect(state.createRemote).toHaveBeenCalledTimes(1);
});
