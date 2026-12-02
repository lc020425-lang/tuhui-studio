import { beforeEach, describe, expect, it, vi } from 'vitest';

type VideoRecord = Record<string, unknown>;
type VideoWhere = {
  id?: string;
  userId?: string;
  pollOwner?: string;
  pollEpoch?: number;
  pollLeaseUntil?: { gt?: Date };
  status?: string | { in?: string[] };
  OR?: unknown[];
  acceptanceState?: string | { in?: string[] };
};

const mocks = vi.hoisted(() => ({
  record: null as VideoRecord | null,
  firstRead: null as VideoRecord | null,
  createRemote: vi.fn(), statusRemote: vi.fn(), reserve: vi.fn(), release: vi.fn(),
  updateMany: vi.fn(), saveVideo: vi.fn(),
}));

vi.mock('../src/utils/prisma', () => {
  const generatedVideo = {
    findFirst: vi.fn(async ({ where }: { where: VideoWhere }) => {
      const row = mocks.record;
      if (!row || (where.id && row.id !== where.id) || (where.userId && row.userId !== where.userId) || (where.pollOwner && row.pollOwner !== where.pollOwner) || (where.pollEpoch && row.pollEpoch !== where.pollEpoch)) return null;
      if (where.pollLeaseUntil?.gt && !((row.pollLeaseUntil as Date) > where.pollLeaseUntil.gt)) return null;
      return { ...row };
    }),
    findUnique: vi.fn(async () => mocks.record ? { ...mocks.record } : null),
    create: vi.fn(async ({ data }: { data: VideoRecord }) => {
      mocks.record = {
        ...data, status: 'queued', acceptanceState: 'not_submitted', pollOwner: null, pollEpoch: 0, pollLeaseUntil: null, remoteTaskId: '', remoteVideoId: '', videoUrl: '',
        progress: 0, error: null, storageDir: '', completedAt: null,
        createdAt: new Date('2026-10-26T01:00:00Z'), updatedAt: new Date('2026-10-26T01:00:00Z'),
      };
      return { ...mocks.record };
    }),
    findUniqueOrThrow: vi.fn(async () => ({ ...mocks.record })),
    update: vi.fn(async ({ data }: { data: VideoRecord }) => { Object.assign(mocks.record!, data); return { ...mocks.record }; }),
    findMany: vi.fn(async () => []),
    delete: vi.fn(async () => ({ ...mocks.record })),
    updateMany: mocks.updateMany,
  };
  const prisma = {
    generatedVideo,
    apiConfig: { findUnique: vi.fn(async () => ({
      isActive: true, models: '["wan2.1"]', capabilities: '{}',
      apiKey: 'encrypted-test-fixture', baseUrl: 'https://video.example.invalid/v1', apiProtocol: 'agnes-video',
    })) },
    $transaction: async (action: (tx: unknown) => Promise<unknown>) => action({ generatedVideo }),
  };
  return { prisma };
});
vi.mock('../src/middleware/auth', () => ({
  userAuthMiddleware: (req: { userId?: string }, _res: unknown, next: () => void) => { req.userId = 'user-1'; next(); },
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
  GrokVideoProvider: class {}, GROK_ASPECT_RATIOS: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9', '5:2'], isGrokVideoModel: () => false, isGrokVideoEditModel: () => false,
  resolveGrokVideoAssetUrl: (url: string) => url,
}));
vi.mock('../src/services/aiConcurrency', () => ({ withAiConcurrencyLimit: (action: () => unknown) => action() }));
vi.mock('../src/services/generationQuota', () => ({
  reserveGenerationSlot: mocks.reserve, releaseGenerationSlot: mocks.release,
  withGenerationQuotaTransaction: async (_operation: string, action: (tx: unknown) => Promise<unknown>) => {
    const { prisma } = await import('../src/utils/prisma');
    return prisma.$transaction(action as never);
  },
}));
vi.mock('../src/services/videoStorage', () => ({
  getVideoUploadDirectory: () => '/test-videos', videoStorageDirectoryForRecord: (value: string) => value, resolveVideoStorageDirectory: (value: string) => value,
  getVideoStorage: () => ({ save: mocks.saveVideo, remove: vi.fn(async () => true) }),
}));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { videoRouter } from '../src/routes/video';
import { publicOriginFromRequest, resolveDefaultVideoDimensions } from '../src/modules/video/router';
import { VideoProviderError } from '../src/services/videoProviderError';
import { logger } from '../src/utils/logger';

const id = '6f1b6d0e-8c1f-4a52-9c55-2f4a7a3c9e10';
const createdAt = new Date('2026-10-26T01:00:00Z');
const remoteFailure = { taskId: 'remote-task', videoId: 'remote-video', status: 'failed', progress: 37, videoUrl: '', error: 'Upstream render failed' };

function dispatch(method: string, url: string, body: Record<string, unknown> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, body, query: {}, params: {}, headers: {}, ip: '127.0.0.1', get: () => undefined };
    const res = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      set() { return this; },
      json(value: unknown) { resolve({ status: this.statusCode, body: value as Record<string, unknown> }); return this; },
    };
    (videoRouter as unknown as { handle: (r: unknown, s: unknown, next: (err?: Error & { statusCode?: number }) => void) => void }).handle(req, res, (error) => {
      if (error) res.status(error.statusCode || 500).json({ error: error.message });
      else reject(new Error(`${method} ${url} was not handled`));
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.firstRead = null;
  mocks.record = {
    id, userId: 'user-1', provider: 'custom-video', model: 'wan2.1', mode: 'text',
    status: 'in_progress', acceptanceState: 'accepted', pollOwner: null, pollLeaseUntil: null, pollEpoch: 0, remoteTaskId: 'remote-task', remoteVideoId: 'remote-video',
    videoUrl: '', keyframeUrls: '[]', progress: 0, error: null, storageDir: '',
    createdAt, updatedAt: createdAt, completedAt: null,
  };
  mocks.updateMany.mockImplementation(async ({ where, data }: { where: VideoWhere; data: VideoRecord }) => {
    if (!mocks.record || mocks.record.id !== where.id) return { count: 0 };
    const allowed = typeof where.status === 'string' ? [where.status] : where.status?.in;
    if (allowed && !allowed.includes(mocks.record.status as string)) return { count: 0 };
    if (where.userId && where.userId !== mocks.record.userId) return { count: 0 };
    if (where.pollOwner && where.pollOwner !== mocks.record.pollOwner) return { count: 0 };
    if (where.pollEpoch && where.pollEpoch !== mocks.record.pollEpoch) return { count: 0 };
    if (where.OR && mocks.record.pollLeaseUntil && (mocks.record.pollLeaseUntil as Date) > new Date()) return { count: 0 };
    if (where.acceptanceState && (typeof where.acceptanceState === 'string' ? where.acceptanceState !== mocks.record.acceptanceState : !where.acceptanceState.in?.includes(mocks.record.acceptanceState as string))) return { count: 0 };
    for (const [key, value] of Object.entries(data)) {
      mocks.record[key] = value && typeof value === 'object' && 'increment' in value
        ? Number(mocks.record[key]) + Number((value as { increment: number }).increment)
        : value;
    }
    return { count: 1 };
  });
  mocks.statusRemote.mockResolvedValue({ ...remoteFailure });
  mocks.createRemote.mockResolvedValue({ ...remoteFailure });
});

describe('video route terminal result lifecycle', () => {
  it('accepts the 16:9 frontend default and forwards its exact dimensions to the provider', async () => {
    const response = await dispatch('POST', '/', {
      provider: 'custom-video', model: 'wan2.1', prompt: 'wide product display', mode: 'text',
      width: 1152, height: 648, numFrames: 121, frameRate: 24,
    });
    expect(response.status).toBe(202);
    expect(mocks.record).toMatchObject({ width: 1152, height: 648 });
    expect(mocks.createRemote).toHaveBeenCalledWith(expect.objectContaining({ width: 1152, height: 648 }), expect.any(Object));
  });

  it('accepts 480p presets and forwards their exact dimensions to the provider', async () => {
    const response = await dispatch('POST', '/', {
      provider: 'custom-video', model: 'wan2.1', prompt: 'compact wide display', mode: 'text',
      width: 640, height: 360, numFrames: 121, frameRate: 24,
    });
    expect(response.status).toBe(202);
    expect(mocks.record).toMatchObject({ width: 640, height: 360 });
    expect(mocks.createRemote).toHaveBeenCalledWith(expect.objectContaining({ width: 640, height: 360 }), expect.any(Object));
  });

  it('derives accurate width and height from aspectRatio and resolution when omitted on POST /', async () => {
    expect(resolveDefaultVideoDimensions(undefined, undefined)).toEqual({ width: 1280, height: 720 });
    expect(resolveDefaultVideoDimensions('9:16', '1080p')).toEqual({ width: 1080, height: 1920 });
    expect(resolveDefaultVideoDimensions('21:9', '480p')).toEqual({ width: 840, height: 360 });
    expect(resolveDefaultVideoDimensions('9:16', '4k')).toEqual({ width: 2160, height: 3840 });

    const response = await dispatch('POST', '/', {
      provider: 'custom-video', model: 'wan2.1', prompt: 'vertical 1080p showcase', mode: 'text',
      aspectRatio: '9:16', resolution: '1080p', numFrames: 121, frameRate: 24,
    });
    expect(response.status).toBe(202);
    expect(mocks.record).toMatchObject({ width: 1080, height: 1920 });
    expect(mocks.createRemote).toHaveBeenCalledWith(expect.objectContaining({ width: 1080, height: 1920 }), expect.any(Object));
  });

  it('binds completed-video download credentials to the administrator configured origin', async () => {
    mocks.statusRemote.mockResolvedValue({ ...remoteFailure, status: 'completed', videoUrl: 'https://video.example.invalid/v1/content/video.mp4', error: '' });
    mocks.saveVideo.mockResolvedValueOnce({ videoUrl: '/videos/saved.mp4' });
    const response = await dispatch('GET', `/${id}`);
    expect(response.status).toBe(200);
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

  it('logs polling deferrals and user video deletions', async () => {
    mocks.statusRemote.mockRejectedValueOnce(new VideoProviderError('Upstream 503', { statusCode: 503, retryable: true }));
    const pollRes = await dispatch('GET', `/${id}`);
    expect(pollRes.status).toBe(503);
    expect(pollRes.body.pollWarning).toContain('HTTP 503');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Video generation poll deferred'));

    mocks.record!.status = 'completed';
    mocks.record!.videoUrl = '/videos/completed.mp4';
    const delRes = await dispatch('DELETE', `/${id}`);
    expect(delRes.status).toBe(200);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('Video generation deleted by user'));
  });

  it('falls back to PUBLIC_APP_URL for localhost and private IPs while preserving public hosts', () => {
    const prev = process.env.PUBLIC_APP_URL;
    process.env.PUBLIC_APP_URL = 'https://draw.example.com/';
    try {
      const makeReq = (host: string, proto = 'https') => ({
        protocol: proto,
        get: (header: string) => (header.toLowerCase() === 'host' ? host : undefined),
      }) as unknown as Parameters<typeof publicOriginFromRequest>[0];
      expect(publicOriginFromRequest(makeReq('localhost:3001', 'http'))).toBe('https://draw.example.com');
      expect(publicOriginFromRequest(makeReq('192.168.1.20:3001', 'http'))).toBe('https://draw.example.com');
      expect(publicOriginFromRequest(makeReq('198-44-5-119.sslip.io', 'https'))).toBe('https://198-44-5-119.sslip.io');
    } finally {
      if (prev === undefined) delete process.env.PUBLIC_APP_URL;
      else process.env.PUBLIC_APP_URL = prev;
    }
  });
});
