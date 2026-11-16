import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as VideoChannelPin from '../src/services/videoChannelPin';

const mocks = vi.hoisted(() => ({
  record: null as Record<string, any> | null,
  firstRead: null as Record<string, any> | null,
  createRemote: vi.fn(), statusRemote: vi.fn(), reserve: vi.fn(), release: vi.fn(),
  updateMany: vi.fn(), saveVideo: vi.fn(), protocol: 'agnes-video', admission: vi.fn(), pin: vi.fn(), pinning: false,
}));

vi.mock('../src/services/videoChannelPin',async original=>({
  ...await original<typeof VideoChannelPin>(),
  resolveVideoChannelPin:mocks.pin,captureVideoChannel:async()=>undefined,attachVideoChannelPin:async()=>{},videoPinningEnabled:()=>mocks.pinning,
}));
vi.mock('../src/utils/prisma', () => {
  const generatedVideo = {
    findFirst: vi.fn(async ({ where }: { where: Record<string, any> }) => {
      const row = mocks.record;
      if (!row || (where.id && row.id !== where.id) || (where.userId && row.userId !== where.userId) || (where.pollOwner && row.pollOwner !== where.pollOwner) || (where.pollEpoch && row.pollEpoch !== where.pollEpoch)) return null;
      if (where.pollLeaseUntil?.gt && !(row.pollLeaseUntil > where.pollLeaseUntil.gt)) return null;
      return { ...row };
    }),
    findUnique: vi.fn(async () => mocks.record ? { ...mocks.record } : null),
    create: vi.fn(async ({ data }: { data: Record<string, any> }) => {
      mocks.record = {
        ...data, status: 'queued', acceptanceState: 'not_submitted', pollOwner: null, pollEpoch: 0, pollLeaseUntil: null, remoteTaskId: '', remoteVideoId: '', videoUrl: '',
        progress: 0, error: null, storageDir: '', completedAt: null,
        createdAt: new Date('2026-10-26T01:00:00Z'), updatedAt: new Date('2026-10-26T01:00:00Z'),
      };
      return { ...mocks.record };
    }),
    findUniqueOrThrow: vi.fn(async () => ({ ...mocks.record })),
    update: vi.fn(async ({ data }: { data: Record<string, any> }) => { Object.assign(mocks.record!, data); return { ...mocks.record }; }),
    findMany: vi.fn(async ({ where }:any) => mocks.record && (!where.userId || where.userId === mocks.record.userId) ? [{ ...mocks.record }] : []),
    updateMany: mocks.updateMany,
  };
  const prisma = {
    generatedVideo,
    apiConfig: { findUnique: vi.fn(async () => ({
      isActive: true, models: '["wan2.1"]', capabilities: '{}',
      apiKey: 'encrypted-test-fixture', baseUrl: 'https://video.example.invalid/v1', apiProtocol: mocks.protocol,
    })) },
    $transaction: async (action: (tx: unknown) => Promise<unknown>) => action({ generatedVideo }),
  };
  return { prisma };
});
vi.mock('../src/middleware/auth', () => ({
  userAuthMiddleware: (req: any, _res: unknown, next: () => void) => { req.userId = 'user-1'; next(); },
  requireUserPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../src/middleware/rateLimits', () => ({
  generateRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
  videoImageUploadRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../src/utils/apiKeyCrypto', () => ({ decryptApiKey: () => 'test-fixture-key' }));
vi.mock('../src/utils/databaseRetry', () => ({
  withDatabaseRetry: async (_name: string, action: () => Promise<unknown>) => action(),
  withSerializedDatabaseWrite: async (_name: string, action: () => Promise<unknown>) => action(),
}));
vi.mock('../src/services/aiProviders', () => ({
  isCustomProviderName: () => true, isSupportedProvider: () => false,
  normalizeCustomApiProtocol: (value: string) => value,
  isCustomVideoApiProtocol: () => true, normalizeProviderName: (value: string) => value,
  parseCustomModelCapabilities: () => ({ 'wan2.1': { textToVideo: true } }),
}));
vi.mock('../src/services/agnesVideo', () => ({
  AgnesVideoProvider: class { create = mocks.createRemote; status = mocks.statusRemote; },
}));
vi.mock('../src/services/grokVideo', () => ({
  GrokVideoProvider: class { create = mocks.createRemote; status = mocks.statusRemote; }, isGrokVideoModel: () => false,
  resolveGrokVideoAssetUrl: (url: string) => url,
}));
vi.mock('../src/services/aiConcurrency', () => ({ withAiConcurrencyLimit: (action: () => unknown) => mocks.admission(action) }));
vi.mock('../src/services/generationQuota', () => ({
  reserveGenerationSlot: mocks.reserve, releaseGenerationSlot: mocks.release,
  withGenerationQuotaTransaction: async (_operation: string, action: (tx: unknown) => Promise<unknown>) => {
    const { prisma } = await import('../src/utils/prisma');
    return prisma.$transaction(action as never);
  },
}));
vi.mock('../src/services/videoStorage', () => ({
  getVideoUploadDirectory: () => '/test-videos', videoStorageDirectoryForRecord: (value: string) => value,
  getVideoStorage: () => ({ save: mocks.saveVideo, remove: vi.fn() }),
}));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { videoRouter, reconcileExistingVideo } from '../src/routes/video';
import { VideoProviderError } from '../src/services/videoProviderError';
import { VideoDownloadHttpError } from '../src/services/videoArchivePolicy';
import { AiAdmissionError } from '../src/services/boundedAiPool';

const id = '6f1b6d0e-8c1f-4a52-9c55-2f4a7a3c9e10';
const createdAt = new Date('2026-10-26T01:00:00Z');
const remoteFailure = { taskId: 'remote-task', videoId: 'remote-video', status: 'failed', progress: 37, videoUrl: '', error: 'Upstream render failed' };

function dispatch(method: string, url: string, body: Record<string, unknown> = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req: any = { method, url, originalUrl: url, body, query: {}, params: {}, headers: {}, ip: '127.0.0.1', get: () => undefined };
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      set() { return this; },
      json(value: unknown) { resolve({ status: this.statusCode, body: value }); return this; },
    };
    (videoRouter as any).handle(req, res, (error: any) => {
      if (error) res.status(error.statusCode || 500).json({ error: error.message });
      else reject(new Error(`${method} ${url} was not handled`));
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.firstRead = null;
  mocks.pinning = false;
  mocks.protocol = 'agnes-video';
  mocks.pin.mockResolvedValue(null);
  mocks.admission.mockImplementation((action: () => unknown) => action());
  mocks.record = {
    id, userId: 'user-1', provider: 'custom-video', model: 'wan2.1', mode: 'text',
    status: 'in_progress', acceptanceState: 'accepted', pollOwner: null, pollLeaseUntil: null, pollEpoch: 0, remoteTaskId: 'remote-task', remoteVideoId: 'remote-video',
    videoUrl: '', keyframeUrls: '[]', progress: 0, error: null, storageDir: '',
    archiveReviewRequired: false, archiveAttempts: 0, archiveErrorCode: null, archiveSourceUrl: null, archiveNextAttemptAt: null,
    createdAt, updatedAt: createdAt, completedAt: null,
  };
  mocks.updateMany.mockImplementation(async ({ where, data }: { where: any; data: any }) => {
    if (!mocks.record || mocks.record.id !== where.id) return { count: 0 };
    const allowed = typeof where.status === 'string' ? [where.status] : where.status?.in;
    if (allowed && !allowed.includes(mocks.record.status)) return { count: 0 };
    if (where.userId && where.userId !== mocks.record.userId) return { count: 0 };
    if (where.pollOwner && where.pollOwner !== mocks.record.pollOwner) return { count: 0 };
    if (where.pollEpoch && where.pollEpoch !== mocks.record.pollEpoch) return { count: 0 };
    if (where.OR && mocks.record.pollLeaseUntil && mocks.record.pollLeaseUntil > new Date()) return { count: 0 };
    if (where.acceptanceState && (typeof where.acceptanceState === 'string' ? where.acceptanceState !== mocks.record.acceptanceState : !where.acceptanceState.in.includes(mocks.record.acceptanceState))) return { count: 0 };
    for (const [key, value] of Object.entries(data) as Array<[string, any]>) mocks.record[key] = value && typeof value === 'object' && 'increment' in value ? mocks.record[key] + value.increment : value;
    return { count: 1 };
  });
  mocks.statusRemote.mockResolvedValue({ ...remoteFailure });
  mocks.createRemote.mockResolvedValue({ ...remoteFailure });
});

describe('video route terminal result lifecycle', () => {
  it('polls and archives through pinned credentials rather than live ApiConfig',async()=>{
    mocks.pin.mockResolvedValue({protocol:'grok-video',provider:'custom-video',model:'wan2.1',baseUrl:'https://original.invalid/v1',apiKey:'original-fixture'});
    mocks.statusRemote.mockResolvedValue({...remoteFailure,status:'completed',error:'',videoUrl:'https://original.invalid/content.mp4'});
    mocks.saveVideo.mockResolvedValueOnce({videoUrl:'/videos/pinned.mp4'});
    const response=await dispatch('GET',`/${id}`);
    expect(response.status).toBe(200);
    expect(mocks.statusRemote).toHaveBeenCalledWith(expect.anything(),{baseUrl:'https://original.invalid/v1',apiKey:'original-fixture'});
    expect(response.body).toMatchObject({status:'completed',mediaState:'pending_archive',videoUrl:''});
    expect(mocks.saveVideo).not.toHaveBeenCalled();
    await reconcileExistingVideo(mocks.record as any);
    expect(mocks.saveVideo).toHaveBeenCalledWith(expect.anything(),'https://original.invalid/content.mp4',expect.objectContaining({trustedOrigin:'https://original.invalid/v1',headers:{Authorization:'Bearer original-fixture'}}));
    expect(mocks.createRemote).not.toHaveBeenCalled();
  });
  it('missing or revoked pinned config preserves task and quota without calling another channel',async()=>{
    mocks.pin.mockRejectedValue(Object.assign(Error('pin revoked'),{statusCode:409}));
    const response=await dispatch('GET',`/${id}`);
    expect(response.body.status).toBe('in_progress');expect(response.body.error).toBeTruthy();
    expect(mocks.statusRemote).not.toHaveBeenCalled();expect(mocks.createRemote).not.toHaveBeenCalled();expect(mocks.release).not.toHaveBeenCalled();
  });
  it.each(['full','timeout'] as const)('refunds a local %s admission failure without calling provider', async reason => {
    mocks.admission.mockRejectedValue(new AiAdmissionError(reason));
    const response=await dispatch('POST','/',{provider:'custom-video',model:'wan2.1',prompt:'fixture',mode:'text',width:1152,height:648,numFrames:121,frameRate:24});
    expect(response.status).toBe(503);
    expect(mocks.createRemote).not.toHaveBeenCalled();
    expect(mocks.reserve).toHaveBeenCalledTimes(1);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.record).toMatchObject({status:'failed',acceptanceState:'rejected'});
  });
  it('404 query becomes visible review warning without resubmission or refund', async () => {
    mocks.statusRemote.mockRejectedValue(new VideoProviderError('not found', { statusCode:404,retryable:false }));
    const result=await reconcileExistingVideo(mocks.record as any);
    expect(result.status).toBe('in_progress');
    expect(result.error).toContain('待核对');
    expect(result.remoteTaskId).toBe('remote-task');
    expect(mocks.createRemote).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
  });
  it('opening or refreshing history never invokes the provider, takes a lease, or leaks its URL', async()=>{
    Object.assign(mocks.record!,{status:'completed',completedAt:createdAt,videoUrl:'https://origin.invalid/file?signature=PRIVATE',archiveSourceUrl:'https://origin.invalid/file?signature=PRIVATE'});
    const before=structuredClone(mocks.record);
    for(const path of ['/',`/${id}`,'/',`/${id}`]) {
      const response=await dispatch('GET',path);expect(response.status).toBe(200);
      const item=path==='/'?response.body.items[0]:response.body;
      expect(item).toMatchObject({status:'completed',videoUrl:'',mediaState:'pending_archive'});
      expect(JSON.stringify(item)).not.toMatch(/PRIVATE|origin\.invalid|archiveSourceUrl/);
    }
    expect(mocks.updateMany).not.toHaveBeenCalled();expect(mocks.pin).not.toHaveBeenCalled();expect(mocks.saveVideo).not.toHaveBeenCalled();
    expect(mocks.statusRemote).not.toHaveBeenCalled();expect(mocks.createRemote).not.toHaveBeenCalled();expect(mocks.release).not.toHaveBeenCalled();expect(mocks.record).toEqual(before);
  });
  it('pinned rollout does not borrow current credentials to download historical unpinned assets', async()=>{
    Object.assign(mocks.record!,{status:'completed',videoUrl:'https://old.invalid/asset'});mocks.pinning=true;
    await reconcileExistingVideo(mocks.record as any);
    expect(mocks.saveVideo).not.toHaveBeenCalled();expect(mocks.statusRemote).not.toHaveBeenCalled();expect(mocks.release).not.toHaveBeenCalled();
    expect(mocks.record).toMatchObject({status:'completed',videoUrl:'https://old.invalid/asset',archiveReviewRequired:true,archiveErrorCode:'CHANNEL_UNAVAILABLE'});
  });
  it('failed background archive shows review without losing original identity or exposing a remote link',async()=>{
    Object.assign(mocks.record!,{status:'completed',completedAt:createdAt,videoUrl:'https://video.example.invalid/content.mp4'});
    mocks.saveVideo.mockRejectedValueOnce(new VideoDownloadHttpError(404));await reconcileExistingVideo(mocks.record as any);
    for (const path of [`/${id}`,'/']){const r=await dispatch('GET',path);const item=r.body.items?.[0]||r.body;
      expect(item).toMatchObject({status:'completed',mediaState:'needs_review',reviewRequired:true,videoUrl:''});expect(item.error).toContain('已停止自动下载');}
    expect(mocks.record).toMatchObject({status:'completed',completedAt:createdAt,remoteTaskId:'remote-task',archiveErrorCode:'HTTP_404',archiveAttempts:1,videoUrl:'https://video.example.invalid/content.mp4'});
    await reconcileExistingVideo(mocks.record as any);expect(mocks.saveVideo).toHaveBeenCalledTimes(1);expect(mocks.release).not.toHaveBeenCalled();expect(mocks.createRemote).not.toHaveBeenCalled();
  });
  it('a provider-relative URL is normalized to upstream, not exposed as a local asset',async()=>{
    mocks.statusRemote.mockResolvedValue({...remoteFailure,status:'completed',error:'',videoUrl:'/videos/remote-file.mp4'});
    const result=await dispatch('GET',`/${id}`);
    expect(result.body).toMatchObject({status:'completed',videoUrl:'',mediaState:'pending_archive'});
    expect(mocks.record).toMatchObject({videoUrl:'https://video.example.invalid/videos/remote-file.mp4',archiveSourceUrl:'/videos/remote-file.mp4'});expect(mocks.saveVideo).not.toHaveBeenCalled();
  });
  it('background archives completed remote results with no browser request', async()=>{
    Object.assign(mocks.record!,{status:'completed',videoUrl:'https://video.example.invalid/content.mp4'});
    mocks.saveVideo.mockResolvedValueOnce({videoUrl:'/videos/recovered.mp4'});
    const result=await reconcileExistingVideo(mocks.record as any);
    expect(result.videoUrl).toBe('/videos/recovered.mp4');
    expect(result.error).toBeNull();
    expect(mocks.createRemote).not.toHaveBeenCalled();
  });
  it.each([[1152,768], [1024,768], [768,1024], [1152,648], [999,999]])('rejects unsupported Grok size %sx%s before quota or upstream work', async (width,height) => {
    mocks.protocol = 'grok-video';
    const before = { ...mocks.record };
    const response = await dispatch('POST', '/', {
      provider: 'custom-video', model: 'wan2.1', prompt: 'test', mode: 'text',
      width, height, numFrames: 121, frameRate: 24,
    });
    expect(response.status).toBe(400);
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.createRemote).not.toHaveBeenCalled();
    expect(mocks.record).toEqual(before);
  });
  it.each([[1280,720],[720,1280],[720,720],[854,480],[480,854],[480,480],[640,480],[480,640],[960,720],[720,960]])('accepts published Grok size %sx%s without rewriting', async (width,height) => {
    mocks.protocol = 'grok-video';
    const response = await dispatch('POST', '/', {
      provider: 'custom-video', model: 'wan2.1', prompt: 'test', mode: 'text',
      width, height, numFrames: 121, frameRate: 24,
    });
    expect(response.status).toBe(202);
    expect(mocks.reserve).toHaveBeenCalledTimes(1);
    expect(mocks.createRemote).toHaveBeenCalledWith(expect.objectContaining({width,height}),expect.anything());
  });
  it('does not apply Grok presets to an Agnes route', async () => {
    const response = await dispatch('POST', '/', {
      provider: 'custom-video', model: 'wan2.1', prompt: 'test', mode: 'text',
      width: 1280, height: 720, numFrames: 121, frameRate: 24,
    });
    expect(response.status).toBe(400);
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.createRemote).not.toHaveBeenCalled();
  });
  it('still polls an old Grok task with historical dimensions without resubmitting', async () => {
    mocks.protocol = 'grok-video';
    Object.assign(mocks.record!,{width:1152,height:768});
    await dispatch('GET', `/${id}`);
    expect(mocks.statusRemote).toHaveBeenCalledTimes(1);
    expect(mocks.createRemote).not.toHaveBeenCalled();
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.record).toMatchObject({width:1152,height:768});
  });
  it('accepts the 16:9 frontend default and forwards its exact dimensions to the provider', async () => {
    const response = await dispatch('POST', '/', {
      provider: 'custom-video', model: 'wan2.1', prompt: 'wide product display', mode: 'text',
      width: 1152, height: 648, numFrames: 121, frameRate: 24,
    });
    expect(response.status).toBe(202);
    expect(mocks.record).toMatchObject({ width: 1152, height: 648 });
    expect(mocks.createRemote).toHaveBeenCalledWith(expect.objectContaining({ width: 1152, height: 648 }), expect.any(Object));
  });

  it('binds completed-video download credentials to the administrator configured origin', async () => {
    mocks.statusRemote.mockResolvedValue({ ...remoteFailure, status: 'completed', videoUrl: 'https://video.example.invalid/v1/content/video.mp4', error: '' });
    mocks.saveVideo.mockResolvedValueOnce({ videoUrl: '/videos/saved.mp4' });
    const response = await dispatch('GET', `/${id}`);
    expect(response.status).toBe(200);
    expect(mocks.saveVideo).not.toHaveBeenCalled();
    await reconcileExistingVideo(mocks.record as any);
    expect(mocks.saveVideo).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(new RegExp('^' + id + '-[0-9]+-[0-9a-f-]+$')), 'https://video.example.invalid/v1/content/video.mp4', {
      headers: { Authorization: 'Bearer test-fixture-key' }, trustedOrigin: 'https://video.example.invalid/v1', allowPrivateHosts: true,
    });
    expect(response.body.status).toBe('completed');
  });

  it('refunds a provider-reported failure returned by a successful create response', async () => {
    const response = await dispatch('POST', '/', {
      provider: 'custom-video', model: 'wan2.1', prompt: 'product display', mode: 'text',
      width: 1152, height: 768, numFrames: 121, frameRate: 24,
    });
    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ status: 'failed', error: '视频供应商报告生成失败，请检查任务参数或联系管理员', remoteTaskId: 'remote-task', remoteVideoId: 'remote-video', progress: 37 });
    expect(mocks.reserve).toHaveBeenCalledTimes(1);
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'user-1', createdAt);
  });

  it('refunds a polled terminal failure exactly once, including repeated stale polls', async () => {
    mocks.firstRead = { ...mocks.record };
    const first = await dispatch('GET', `/${id}`);
    expect(first.body).toMatchObject({ status: 'failed', error: '视频供应商报告生成失败，请检查任务参数或联系管理员', progress: 37 });
    const repeated = await dispatch('GET', `/${id}`);
    expect(repeated.body.status).toBe('failed');
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'user-1', createdAt);
  });

  it('uses a useful fallback when the provider failure has no message', async () => {
    mocks.statusRemote.mockResolvedValue({ ...remoteFailure, error: '' });
    const response = await dispatch('GET', `/${id}`);
    expect(response.body).toMatchObject({ status: 'failed', error: '视频供应商报告生成失败，请检查任务参数或联系管理员' });
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'in_progress', 'completed'])('does not replace a completed record with a late %s response', async status => {
    mocks.firstRead = { ...mocks.record };
    mocks.record!.status = 'completed';
    mocks.record!.videoUrl = '/videos/completed.mp4';
    mocks.record!.completedAt = createdAt;
    mocks.statusRemote.mockResolvedValue({ ...remoteFailure, status, videoUrl: 'https://video.example.invalid/late.mp4' });
    const response = await dispatch('GET', `/${id}`);
    expect(response.body.status).toBe('completed');
    expect(response.body.videoUrl).toContain('/videos/completed.mp4');
    expect(mocks.record!.error).toBeNull();
    expect(mocks.release).not.toHaveBeenCalled();
    expect(mocks.saveVideo).not.toHaveBeenCalled();
  });

  it('does not revive a failed task when another process returns an older running result', async () => {
    mocks.firstRead = { ...mocks.record };
    mocks.record!.status = 'failed';
    mocks.record!.error = 'Already failed';
    mocks.statusRemote.mockResolvedValue({ ...remoteFailure, status: 'in_progress', error: '' });
    const response = await dispatch('GET', `/${id}`);
    expect(response.body).toMatchObject({ status: 'failed', error: 'Already failed' });
    expect(mocks.release).not.toHaveBeenCalled();
  });
});
