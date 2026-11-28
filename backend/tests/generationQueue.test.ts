import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  getJob: vi.fn(),
  getJobCounts: vi.fn(),
  close: vi.fn(),
  waitUntilReady: vi.fn(),
  disconnect: vi.fn(),
  forceClose: vi.fn(),
  failGeneration: vi.fn(),
  findMany: vi.fn(),
  runGenerationAttempt: vi.fn(),
  processor: undefined as undefined | ((job: unknown) => Promise<void>),
  workerOptions: undefined as { concurrency?: number } | undefined,
}));

vi.mock('bullmq', () => {
  class Queue {
    constructor(public name: string, public options: unknown) {}
    add = mocks.add;
    getJob = mocks.getJob;
    getJobCounts = mocks.getJobCounts;
    close = mocks.close;
    disconnect = mocks.disconnect;
    on = vi.fn();
    getBackend = () => ({ close: mocks.forceClose });
    waitUntilReady = mocks.waitUntilReady;
  }
  class Worker {
    concurrency: number;
    constructor(public name: string, processor: unknown, options: { concurrency?: number } = {}) {
      mocks.processor = processor as (job: unknown) => Promise<void>;
      mocks.workerOptions = options;
      this.concurrency = options.concurrency ?? 1;
    }
    on = vi.fn();
    waitUntilReady = mocks.waitUntilReady;
    close = vi.fn().mockResolvedValue(undefined);
  }
  class UnrecoverableError extends Error {}
  return { Queue, Worker, UnrecoverableError };
});

vi.mock('../src/services/generation', () => ({ failGeneration: mocks.failGeneration }));
vi.mock('../src/services/generationRunner', () => ({ runGenerationAttempt: mocks.runGenerationAttempt }));
vi.mock('../src/utils/prisma', () => ({ prisma: { generatedImage: { findMany: mocks.findMany } } }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { UnrecoverableError } from 'bullmq';
import {
  enqueueGenerationJob,
  getGenerationQueue,
  GENERATION_JOB_ATTEMPTS,
} from '../src/queue/generationQueue';
import { createGenerationWorker, drainGenerationWorker, persistFinalFailure } from '../src/queue/generationWorker';
import { reconcilePendingGenerations } from '../src/queue/generationReconciler';
import { redisConnectionOptions } from '../src/queue/redis';
import { HttpError } from '../src/utils/httpError';

describe('generation queue and worker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getJob.mockResolvedValue(undefined);
    mocks.failGeneration.mockResolvedValue(true);
    mocks.runGenerationAttempt.mockResolvedValue(undefined);
  });

  it('only reconciles server-executed tasks', async () => {
    mocks.findMany.mockResolvedValue([]);
    await reconcilePendingGenerations({ getJob: mocks.getJob } as unknown as Parameters<typeof reconcilePendingGenerations>[0]);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: { in: ['pending', 'running'] }, execution: 'server' } }));
  });

  it('enqueues one idempotent job per task with bounded exponential retries', async () => {
    await enqueueGenerationJob('task-1', 1);
    expect(mocks.add).toHaveBeenCalledWith('generate', { generationId: 'task-1', schemaVersion: 1 }, expect.objectContaining({
      jobId: 'task-1',
      attempts: GENERATION_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: 5_000 },
    }));
  });

  it('re-queues pending tasks that lost their queue job and abandons stale ones', async () => {
    mocks.findMany.mockResolvedValue([
      { id: 'fresh', createdAt: new Date(), attempts: 1, schemaVersion: 1 },
      { id: 'stale', createdAt: new Date(Date.now() - 25 * 3_600_000), attempts: 0, schemaVersion: 1 },
    ]);

    const result = await reconcilePendingGenerations(getGenerationQueue());

    expect(result).toEqual({ requeued: 1, abandoned: 1 });
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.add.mock.calls[0][2]).toMatchObject({ jobId: 'fresh', attempts: GENERATION_JOB_ATTEMPTS - 1 });
    expect(mocks.failGeneration).toHaveBeenCalledWith('stale', expect.stringContaining('abandoned'), {}, { expectedAttempts: 0 });
  });

  it('leaves tasks alone while their queue job still exists', async () => {
    mocks.findMany.mockResolvedValue([{ id: 'queued', createdAt: new Date(), attempts: 0, schemaVersion: 1 }]);
    mocks.getJob.mockResolvedValue({ id: 'queued', getState: async () => 'waiting' });

    const result = await reconcilePendingGenerations(getGenerationQueue());

    expect(result).toEqual({ requeued: 0, abandoned: 0 });
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.failGeneration).not.toHaveBeenCalled();
  });

  it('fails a recovered task that already exhausted its retry budget', async () => {
    mocks.findMany.mockResolvedValue([
      { id: 'exhausted', createdAt: new Date(), attempts: GENERATION_JOB_ATTEMPTS, schemaVersion: 1 },
    ]);

    const result = await reconcilePendingGenerations(getGenerationQueue());

    expect(result).toEqual({ requeued: 0, abandoned: 1 });
    expect(mocks.failGeneration).toHaveBeenCalledWith('exhausted', expect.stringContaining('retry budget'), {}, { expectedAttempts: GENERATION_JOB_ATTEMPTS });
  });

  it('persists a terminal failure only after the last attempt', async () => {
    const job = { data: { generationId: 'task-9' }, opts: { attempts: 3 }, attemptsMade: 2, getState: async () => 'failed' };
    expect(await persistFinalFailure(job as never, new Error('upstream busy'))).toBe(false);
    expect(mocks.failGeneration).not.toHaveBeenCalled();

    expect(await persistFinalFailure({ ...job, attemptsMade: 3 } as never, new Error('upstream busy'))).toBe(true);
    expect(mocks.failGeneration).toHaveBeenCalledWith('task-9', 'upstream busy', {}, { canFail: expect.any(Function) });
  });

  it('stops retrying an unrecoverable provider error immediately', async () => {
    const job = { data: { generationId: 'task-10' }, opts: { attempts: 3 }, attemptsMade: 1, getState: async () => 'failed' };
    expect(await persistFinalFailure(job as never, new UnrecoverableError('model disabled'))).toBe(true);
    expect(mocks.failGeneration).toHaveBeenCalledWith('task-10', 'model disabled', {}, { canFail: expect.any(Function) });
  });

  it('rejects newer task schema versions instead of guessing', async () => {
    createGenerationWorker(2);
    expect(mocks.workerOptions?.concurrency).toBe(2);
    await expect(mocks.processor!({ data: { generationId: 'task-11', schemaVersion: 99 } }))
      .rejects.toBeInstanceOf(UnrecoverableError);
    expect(mocks.runGenerationAttempt).not.toHaveBeenCalled();
  });

  it('keeps transient provider failures retryable and configuration failures terminal', async () => {
    createGenerationWorker(1);
    mocks.runGenerationAttempt.mockRejectedValueOnce(new Error('connection reset'));
    await expect(mocks.processor!({ data: { generationId: 'task-12', schemaVersion: 1 } }))
      .rejects.toThrow('connection reset');

    mocks.runGenerationAttempt.mockRejectedValueOnce(new HttpError(400, 'Provider is not configured or enabled'));
    await expect(mocks.processor!({ data: { generationId: 'task-12', schemaVersion: 1 } }))
      .rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('parses REDIS_URL into BullMQ connection options', () => {
    const previous = process.env.REDIS_URL;
    process.env.REDIS_URL = 'redis://worker:secret@redis.internal:6380/2';
    expect(redisConnectionOptions()).toMatchObject({
      host: 'redis.internal',
      port: 6380,
      username: 'worker',
      password: 'secret',
      db: 2,
      maxRetriesPerRequest: 1,
    });
    process.env.REDIS_URL = 'http://not-redis:6379';
    expect(() => redisConnectionOptions()).toThrow(/redis:\/\//);
    if (previous === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previous;
  });

  it('reconciles retained failed jobs after failure persistence was temporarily unavailable', async () => {
    mocks.findMany.mockResolvedValue([{ id: 'failed-db-pending', createdAt: new Date(), attempts: 3, schemaVersion: 1 }]);
    mocks.getJob.mockResolvedValue({ getState: async () => 'failed', failedReason: 'upstream failed' });
    mocks.failGeneration.mockRejectedValueOnce(new Error('database offline'));
    await expect(reconcilePendingGenerations(getGenerationQueue())).rejects.toThrow();
    expect(await reconcilePendingGenerations(getGenerationQueue())).toEqual({ requeued: 0, abandoned: 1 });
    expect(mocks.failGeneration).toHaveBeenCalledTimes(2);
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it('never abandons an active job solely because its record is old or retry budget exhausted', async () => {
    mocks.findMany.mockResolvedValue([{ id: 'active', createdAt: new Date(0), attempts: 99, schemaVersion: 1 }]);
    mocks.getJob.mockResolvedValue({ getState: async () => 'active' });
    expect(await reconcilePendingGenerations(getGenerationQueue())).toEqual({ requeued: 0, abandoned: 0 });
    expect(mocks.failGeneration).not.toHaveBeenCalled();
  });

  it('does not let a delayed failed event cancel an already retried active job', async () => {
    const job = { data: { generationId: 'retried' }, opts: { attempts: 3 }, attemptsMade: 3, getState: async () => 'active' };
    expect(await persistFinalFailure(job as never, new Error('old failure'))).toBe(false);
    expect(mocks.failGeneration).not.toHaveBeenCalled();
  });

  it('continues reconciliation past a poison failure row instead of starving later rows', async () => {
    mocks.findMany.mockResolvedValue(['broken', 'recoverable'].map(id => ({ id, createdAt: new Date(), attempts: 3, schemaVersion: 1 })));
    mocks.getJob.mockResolvedValue({ getState: async () => 'failed' });
    mocks.failGeneration.mockRejectedValueOnce(new Error('first transaction failed'));
    await expect(reconcilePendingGenerations(getGenerationQueue())).rejects.toThrow();
    expect(mocks.failGeneration).toHaveBeenCalledTimes(2);
  });

  it('keeps consumer reconnects unbounded but bounds producer commands and never echoes Redis secrets', () => {
    expect(redisConnectionOptions('consumer')).toMatchObject({ maxRetriesPerRequest: null });
    expect(redisConnectionOptions()).toMatchObject({ maxRetriesPerRequest: 1, enableOfflineQueue: false, commandTimeout: 2000 });
    vi.stubEnv('REDIS_URL', 'redis://worker:never-log-me@[broken');
    expect(() => redisConnectionOptions()).toThrow('REDIS_URL is not a valid Redis URL');
    try { redisConnectionOptions(); } catch (error) { expect(String(error)).not.toContain('never-log-me'); }
    vi.unstubAllEnvs();
  });

  it('bounds drain with a single force close, rather than escalating a cached graceful close', async () => {
    vi.useFakeTimers();
    const current = {
      pause: vi.fn(() => new Promise(() => {})),
      close: vi.fn().mockResolvedValue(undefined),
      cancelAllJobs: vi.fn(), disconnect: vi.fn().mockResolvedValue(undefined),
    };
    const stopping = drainGenerationWorker(current as never, 20);
    await vi.advanceTimersByTimeAsync(25);
    expect(await stopping).toBe(false);
    expect(current.pause).toHaveBeenCalledWith();
    expect(current.close).toHaveBeenCalledExactlyOnceWith(true);
    expect(current.cancelAllJobs).toHaveBeenCalled();
    vi.useRealTimers();
  });
});
