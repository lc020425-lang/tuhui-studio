import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';

vi.mock('dotenv/config', () => ({}));

const mocks = vi.hoisted(() => ({
  add: vi.fn(), counts: vi.fn(), ready: vi.fn(), close: vi.fn(), disconnect: vi.fn(),
  local: vi.fn(), zcount: vi.fn(), connect: vi.fn(), publish: vi.fn(), subscribe: vi.fn(),
  findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), transaction: vi.fn(), imageCounts: vi.fn(),
  generate: vi.fn(), save: vi.fn(), remove: vi.fn(), success: vi.fn(), proxy: vi.fn(),
  forceClose: vi.fn(), globalLimit: vi.fn(), getJob: vi.fn(),
  dbConnect: vi.fn(), dbDisconnect: vi.fn(), dbQuery: vi.fn(), configFind: vi.fn(), limit: vi.fn(),
  workerPause: vi.fn(), workerClose: vi.fn(), workerReady: vi.fn(), workerRun: vi.fn(),
  workerProbe: { status: 'ready', hget: vi.fn() }, workerOptions: undefined as Record<string, unknown> | undefined,
  zadd: vi.fn(), zrem: vi.fn(), zrangebyscore: vi.fn(), removeExpired: vi.fn(),
  listeners: [] as Array<{ channel?: string; callbacks: Record<string, (...args: unknown[]) => void>; disconnect: ReturnType<typeof vi.fn> }>,
}));
vi.mock('bullmq', () => ({
  Queue: class {
    on = vi.fn(); add = mocks.add; getJobCounts = mocks.counts; waitUntilReady = mocks.ready;
    close = mocks.close; disconnect = mocks.disconnect;
    getBackend = () => ({ close: mocks.forceClose });
    setGlobalConcurrency = mocks.globalLimit; getJob = mocks.getJob;
  },
  Worker: class {
    concurrency = 1;
    constructor(_name: string, _processor: unknown, options: unknown) { mocks.workerOptions = options as Record<string, unknown>; }
    on = vi.fn(); waitUntilReady = mocks.workerReady; run = mocks.workerRun;
    pause = mocks.workerPause; close = mocks.workerClose;
    disconnect = mocks.disconnect; cancelAllJobs = vi.fn();
    isRunning = () => true; isPaused = () => false;
    toKey = (key: string) => `bull:generation:${key}`;
    getBackend = () => ({ connection: mocks.workerProbe, blockingConnection: mocks.workerProbe, client: Promise.resolve(mocks.workerProbe), blockingClient: Promise.resolve(mocks.workerProbe) });
  },
  UnrecoverableError: class extends Error {},
}));
vi.mock('ioredis', () => ({ default: class {
  status = 'ready'; callbacks: Record<string, (...args: unknown[]) => void> = {}; channel?: string;
  constructor() { mocks.listeners.push(this); }
  on = vi.fn((event: string, callback: (...args: unknown[]) => void) => { this.callbacks[event] = callback; });
  once = vi.fn(); off = vi.fn(); removeAllListeners = vi.fn();
  connect = mocks.connect; publish = mocks.publish;
  subscribe = async (channel: string) => { this.channel = channel; return mocks.subscribe(channel); };
  zcount = mocks.zcount; disconnect = vi.fn(); zadd = mocks.zadd; zrem = mocks.zrem;
  zrangebyscore = mocks.zrangebyscore; zremrangebyscore = mocks.removeExpired;
} }));
vi.mock('../src/services/aiConcurrency', () => ({ getAiConcurrencyStatus: mocks.local, loadConfiguredAiConcurrencyLimit: mocks.limit }));
vi.mock('../src/config/environment', () => ({ validateEnvironment: () => ({ warnings: [] }) }));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  generatedImage: { findUnique: mocks.findUnique, updateMany: mocks.updateMany, findMany: mocks.findMany, groupBy: mocks.imageCounts },
  apiConfig: { findUnique: mocks.findUnique }, siteConfig: { findMany: mocks.findMany, findUnique: mocks.configFind, upsert: vi.fn() },
  $transaction: mocks.transaction, $connect: mocks.dbConnect, $disconnect: mocks.dbDisconnect, $queryRaw: mocks.dbQuery,
} }));
vi.mock('../src/utils/apiKeyCrypto', () => ({ decryptApiKey: () => 'test', decryptProxyUrl: () => '' }));
vi.mock('../src/utils/siteConfigSecret', () => ({ decryptSiteConfigSecret: (x: string) => x, encryptSiteConfigSecret: (x: string) => x }));
vi.mock('../src/services/aiProviders', () => ({
  normalizeProviderName: (x: string) => x, isSupportedProvider: () => true, isCustomProviderName: () => false,
  resolveProviderApiKey: () => 'test', getProvider: () => ({ generate: mocks.generate, getModelCapabilities: () => ({ textToImage: true }) }),
}));
vi.mock('../src/services/aiProviders/proxyFetch', () => ({
  setGlobalOutboundProxyUrl: mocks.proxy, isSupportedProxyUrl: () => true,
  composeProxyUrl: (x: string) => x,
  // The save path probes the draft proxy before persisting it; answer the probe
  // so this test stays focused on what the pubsub message carries.
  outboundFetch: vi.fn(async () => new Response(JSON.stringify({ ip: '203.0.113.10' }), {
    status: 200, headers: { 'content-type': 'application/json' },
  })),
}));
vi.mock('../src/services/imageStorage', () => ({ setUploadDirectory: vi.fn(), getUploadDirectory: () => './uploads', getImageStorage: () => ({ save: mocks.save, remove: mocks.remove, ensureReady: async () => undefined }) }));
vi.mock('../src/services/usageStats', () => ({ recordGenerationSuccess: mocks.success }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { closeGenerationQueue, enqueueGenerationJob } from '../src/queue/generationQueue';
import { getHealthStatus, getRuntimeStatus } from '../src/services/runtimeStatus';
import { runGenerationAttempt } from '../src/services/generationRunner';
import { updateOutboundProxy } from '../src/services/outboundProxy';
import { bootstrapWorker, shutdownWorker, WORKER_REFRESH_INTERVAL_MS } from '../src/worker';
import { isLocalGenerationWorkerHealthy } from '../src/queue/workerHeartbeat';

describe('queue reliability through real service seams', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.listeners.length = 0;
    mocks.forceClose.mockResolvedValue(undefined);
    mocks.disconnect.mockResolvedValue(undefined);
    mocks.workerProbe.status = 'ready';
    mocks.workerProbe.hget.mockResolvedValue('4');
    mocks.local.mockReturnValue({ active: 0, limit: 4, queued: 0 });
    mocks.counts.mockResolvedValue({ active: 0, waiting: 0 });
    mocks.imageCounts.mockResolvedValue([]);
    mocks.zcount.mockResolvedValue(0);
    mocks.ready.mockResolvedValue(undefined);
    mocks.workerRun.mockImplementation(() => new Promise(() => {}));
    mocks.limit.mockResolvedValue(4);
    mocks.findMany.mockResolvedValue([]);
  });
  afterEach(async () => { await closeGenerationQueue(); vi.useRealTimers(); });

  it('marks an idle queue without workers degraded instead of healthy', async () => {
    expect(await getRuntimeStatus()).toMatchObject({ active: 0, limit: 4, queued: 0, degraded: true, redis: 'ok', worker: 'unavailable', workers: 0 });
  });
  it('reports Redis failure explicitly, retaining local counters', async () => {
    mocks.local.mockReturnValue({ active: 2, limit: 4, queued: 1 });
    mocks.counts.mockRejectedValue(new Error('connection lost'));
    expect(await getRuntimeStatus()).toMatchObject({ active: 2, limit: 4, queued: 1, degraded: true, redis: 'unavailable', worker: 'unavailable', workers: 0 });
  });
  it('counts image work across every account and execution mode without including language calls', async () => {
    mocks.local.mockReturnValue({ active: 7, limit: 10, queued: 3 });
    mocks.counts.mockResolvedValue({ active: 2, waiting: 1 });
    mocks.imageCounts.mockResolvedValue([{ status: 'running', _count: { _all: 5 } }, { status: 'pending', _count: { _all: 4 } }]);
    expect(await getRuntimeStatus()).toMatchObject({ active: 9, images: { active: 5, queued: 4 } });
    expect(mocks.imageCounts).toHaveBeenCalledWith({ by: ['status'], where: { status: { in: ['pending', 'running'] } }, _count: { _all: true } });
  });
  it('reports unavailable image counts separately from a real zero', async () => {
    mocks.imageCounts.mockRejectedValue(new Error('database disconnected'));
    expect(await getRuntimeStatus()).toMatchObject({ images: null });
  });
  it('keeps browser image counts available when the server queue is unavailable', async () => {
    mocks.counts.mockRejectedValue(new Error('redis disconnected'));
    mocks.imageCounts.mockResolvedValue([{ status: 'running', _count: { _all: 2 } }]);
    expect(await getRuntimeStatus()).toMatchObject({ images: { active: 2, queued: 0 }, degraded: true, redis: 'unavailable' });
  });
  it('requires both worker/Redis and database health, not merely an idle queue', async () => {
    expect(await getHealthStatus()).toMatchObject({ degraded: true, redis: 'ok', worker: 'unavailable', database: 'ok' });
    mocks.zcount.mockResolvedValue(2);
    expect(await getHealthStatus()).toMatchObject({ degraded: false, redis: 'ok', worker: 'ok', workers: 2, database: 'ok' });
    mocks.dbQuery.mockRejectedValue(new Error('database unavailable'));
    expect(await getHealthStatus()).toMatchObject({ degraded: true, database: 'unavailable' });
  });
  it('bounds producer and status calls even if initial BullMQ readiness never settles', async () => {
    vi.useFakeTimers();
    mocks.add.mockImplementation(() => new Promise(() => {}));
    mocks.counts.mockImplementation(() => new Promise(() => {}));
    const outcome = enqueueGenerationJob('blocked', 1).then(() => 'accepted', () => 'rejected');
    const status = getRuntimeStatus();
    await vi.advanceTimersByTimeAsync(2500);
    expect(await Promise.race([outcome, Promise.resolve('still-pending')])).toBe('rejected');
    expect(await Promise.race([status, Promise.resolve('still-pending')])).toMatchObject({ degraded: true, redis: 'unavailable' });
    // BullMQ disconnect() waits for initialization; only backend.close(true)
    // actually tears down an initializing socket rather than leaking retries.
    expect(mocks.forceClose).toHaveBeenCalledWith(true);
  });
  it('broadcasts proxy updates without sending proxy credentials over pubsub', async () => {
    mocks.findMany.mockResolvedValue([]);
    mocks.transaction.mockResolvedValue([]);
    await updateOutboundProxy({ url: 'http://proxy.invalid:8080', password: 'do-not-publish', enabled: true });
    expect(mocks.publish).toHaveBeenCalledWith('generation:outbound-proxy', 'reload');
    expect(JSON.stringify(mocks.publish.mock.calls)).not.toContain('do-not-publish');
  });
  it('isolates overlapping attempt outputs and never cleans the winning result', async () => {
    const record = { id: 'same-task', status: 'running', provider: 'test', model: 'image', jobPayload: '{}', prompt: '', storageDir: '', width: 1, height: 1 };
    mocks.findUnique.mockImplementation(async ({ where }: { where: { provider?: string } }) => where.provider
      ? { isActive: true, models: '["image"]', apiKey: 'test' } : record);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.generate.mockResolvedValue({ duration: 1 });
    mocks.save.mockImplementation(async (id: string) => ({ imageUrl: `/uploads/${id}.png`, thumbnailUrl: `/uploads/${id}-thumb.png` }));
    mocks.remove.mockResolvedValue({ failedPaths: [] });
    let completions = 0;
    mocks.transaction.mockImplementation(async (action: (tx: unknown) => Promise<unknown>) => action({ generatedImage: { updateMany: async () => ({ count: ++completions === 1 ? 1 : 0 }) } }));
    await Promise.allSettled([runGenerationAttempt({ generationId: record.id, schemaVersion: 1 }), runGenerationAttempt({ generationId: record.id, schemaVersion: 1 })]);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    const [winner, loser] = mocks.save.mock.calls.map(call => call[0]);
    expect(winner).not.toBe(loser);
    expect(JSON.stringify(mocks.remove.mock.calls)).not.toContain(`/uploads/${winner}.png`);
  });
  it('cleans worker, queue, subscriptions and DB on a post-subscription bootstrap failure', async () => {
    mocks.workerProbe.status = 'closed';
    await expect(bootstrapWorker()).rejects.toThrow();
    expect(mocks.workerClose).toHaveBeenCalledTimes(1);
    expect(mocks.forceClose).toHaveBeenCalledWith(true);
    expect(mocks.dbDisconnect).toHaveBeenCalledTimes(1);
    for (const subscription of mocks.listeners.filter(client => client.channel)) {
      expect(subscription.disconnect).toHaveBeenCalledTimes(1);
    }
  });
  it('loads proxy before consuming and periodically reconciles using a shared Redis limit', async () => {
    vi.useFakeTimers();
    try {
      await bootstrapWorker();
      expect(mocks.proxy.mock.invocationCallOrder[0]).toBeLessThan(mocks.workerRun.mock.invocationCallOrder[0]);
      expect(mocks.workerOptions).toMatchObject({ autorun: false, concurrency: 4, connection: { maxRetriesPerRequest: null } });
      expect(mocks.globalLimit).toHaveBeenCalledWith(4);
      const polls = mocks.findMany.mock.calls.length;
      await vi.advanceTimersByTimeAsync(WORKER_REFRESH_INTERVAL_MS);
      expect(mocks.findMany.mock.calls.length).toBeGreaterThan(polls);
      const updates = mocks.proxy.mock.calls.length;
      const subscription = mocks.listeners.find(client => client.channel === 'generation:outbound-proxy')!;
      subscription.callbacks.message(subscription.channel, 'reload');
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.proxy.mock.calls.length).toBeGreaterThan(updates);
    } finally { await shutdownWorker('test'); }
    expect(mocks.workerClose).toHaveBeenCalledExactlyOnceWith(false);
    expect(mocks.dbDisconnect).toHaveBeenCalledTimes(1);
  });
  it('does not let another replica satisfy the local worker health check', async () => {
    vi.stubEnv('GENERATION_WORKER_ID', 'this-worker');
    try {
      mocks.zrangebyscore.mockResolvedValue(['other-worker:12:token']);
      expect(await isLocalGenerationWorkerHealthy()).toBe(false);
      mocks.zrangebyscore.mockResolvedValue(['this-worker:12:token']);
      expect(await isLocalGenerationWorkerHealthy()).toBe(true);
    } finally { vi.unstubAllEnvs(); }
  });
  it('withdraws heartbeat when the consumer socket fails even while control Redis is healthy', async () => {
    vi.useFakeTimers();
    try {
      await bootstrapWorker();
      const heartbeatWrites = mocks.zadd.mock.calls.length;
      mocks.workerProbe.hget.mockRejectedValue(new Error('consumer connection lost'));
      await vi.advanceTimersByTimeAsync(5000);
      expect(mocks.zadd).toHaveBeenCalledTimes(heartbeatWrites);
      expect(mocks.zrem).toHaveBeenCalled();
    } finally { await shutdownWorker('test'); }
  });
  it('gates both app and worker behind one-shot migration without HTTP dependency cycles', () => {
    const compose = parseYaml(readFileSync(path.resolve(__dirname, '../../compose.yaml'), 'utf8'), { merge: true });
    expect(compose.services.migrate.command).toEqual(['./node_modules/.bin/prisma', 'migrate', 'deploy']);
    expect(compose.services.migrate.restart).toBe('no');
    for (const name of ['app', 'worker']) {
      expect(compose.services[name].depends_on.migrate.condition).toBe('service_completed_successfully');
      expect(compose.services[name].environment.SKIP_DB_MIGRATIONS).toBe('true');
    }
    expect(compose.services.worker.depends_on.app).toBeUndefined();
    expect(compose.services.worker.healthcheck.test).toEqual(['CMD', 'node', 'dist/scripts/worker-health.js']);
  });
});

it('type-checks only changed production files without emitting a build', () => {
  const files = [
    'queue/redis.ts', 'queue/generationQueue.ts', 'queue/generationReconciler.ts', 'queue/generationWorker.ts',
    'queue/concurrencyChannel.ts', 'queue/workerHeartbeat.ts', 'worker.ts', 'server.ts', 'app.ts',
    'services/generation.ts', 'services/generationRunner.ts', 'services/runtimeStatus.ts',
    'services/aiConcurrency.ts', 'services/outboundProxy.ts', 'services/maintenance.ts', 'scripts/worker-health.ts',
  ].map(file => path.resolve(__dirname, '../src', file));
  const configPath = path.resolve(__dirname, '../tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath));
  const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
  const diagnostics = files.flatMap(file => {
    const source = program.getSourceFile(file)!;
    return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
  });
  expect(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: file => file, getCurrentDirectory: () => path.dirname(configPath), getNewLine: () => '\n',
  })).toBe('');
});
