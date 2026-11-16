import { Queue, type JobsOptions } from 'bullmq';
import { redisConnectionOptions, withQueueDeadline } from './redis';
import { getLiveGenerationWorkerSchemas } from './workerHeartbeat';
import { HttpError } from '../utils/httpError';
import { logger } from '../utils/logger';

export const GENERATION_QUEUE_NAME = 'generation';
export const GENERATION_JOB_NAME = 'generate';

/** Legacy payload version: provider retries allowed, no at-most-once journal. */
export const GENERATION_JOB_SCHEMA_VERSION = 1;
/** Paid-protection payload: pinned channel + dispatch journal, never blindly retried. */
export const GENERATION_JOB_SCHEMA_VERSION_PAID = 2;
/** Version attached to a new job depends on the protection switch at submit time. */
export function generationJobSchemaVersion(): number {
  return process.env.PAID_IMAGE_PROTECTION === 'true' ? GENERATION_JOB_SCHEMA_VERSION_PAID : GENERATION_JOB_SCHEMA_VERSION;
}
export const GENERATION_JOB_ATTEMPTS = 2;
export const GENERATION_JOB_BACKOFF_MS = 5_000;

/**
 * The queue only carries a pointer to the task. The task payload itself lives in
 * Postgres (GeneratedImage.jobPayload) so a worker restart or a lost Redis entry
 * can always be reconciled back into a runnable job.
 */
export interface GenerationJobData {
  generationId: string;
  schemaVersion: number;
}

export interface GenerationQueueCounts {
  active: number;
  waiting: number;
  failed: number;
}

let generationQueue: Queue<GenerationJobData> | undefined;
const closingQueues = new WeakMap<Queue<GenerationJobData>, Promise<void>>();

function retireGenerationQueue(queue: Queue<GenerationJobData>): Promise<void> {
  let closing = closingQueues.get(queue);
  if (!closing) {
    // BullMQ disconnect() awaits this.client, which can still be initializing.
    // backend.close(true) tears down that socket immediately, including retries.
    closing = withQueueDeadline(queue.getBackend().close(true));
    closingQueues.set(queue, closing);
  }
  return closing;
}

export function getGenerationQueue(): Queue<GenerationJobData> {
  if (!generationQueue) {
    generationQueue = new Queue<GenerationJobData>(GENERATION_QUEUE_NAME, { connection: redisConnectionOptions() });
    generationQueue.on('error', () => logger.warn('Generation queue connection unavailable'));
  }
  return generationQueue;
}

export async function generationQueueOperation<T>(work: (queue: Queue<GenerationJobData>) => Promise<T>): Promise<T> {
  const queue = getGenerationQueue();
  try {
    return await withQueueDeadline(Promise.resolve().then(() => work(queue)));
  } catch {
    // Retire a timed-out/failed producer so pending initialization cannot replay
    // commands on a later reconnect after the API already returned 503.
    if (generationQueue === queue) generationQueue = undefined;
    void retireGenerationQueue(queue).catch(() => undefined);
    throw new Error('Generation queue is unavailable');
  }
}

export async function assertGenerationAvailable(): Promise<void> {
  const required = generationJobSchemaVersion();
  let workers: Array<{version:number}>;
  try {
    workers = await getLiveGenerationWorkerSchemas();
  } catch {
    throw new HttpError(503, 'Generation queue is temporarily unavailable; please retry');
  }
  if (workers.length === 0) throw new HttpError(503, 'Generation worker is unavailable; please retry later');
  // A mixed fleet is unsafe: an old worker would reject the new payload (failing a
  // paid task) and cannot honour at-most-once dispatch. Drain before enabling.
  if (workers.some(worker => worker.version !== required)) {
    throw new HttpError(503, 'Generation workers are still upgrading; please retry after the release finishes');
  }
}

/** This Redis-side limit is shared by every image worker, not multiplied per process. */
export async function setGenerationGlobalConcurrency(limit: number): Promise<void> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid generation concurrency limit');
  await generationQueueOperation(queue => queue.setGlobalConcurrency(limit));
}

export function generationJobOptions(generationId: string, attempts = GENERATION_JOB_ATTEMPTS): JobsOptions {
  return {
    jobId: generationId,
    attempts: Math.max(1, attempts),
    backoff: { type: 'exponential', delay: GENERATION_JOB_BACKOFF_MS },
    removeOnComplete: { age: 3_600, count: 5_000 },
    removeOnFail: { age: 7 * 24 * 3_600 },
  };
}

/**
 * Enqueue (or re-enqueue) the worker job for a task. BullMQ ignores an `add`
 * whose jobId already exists, which makes submission retries and reconciliation
 * idempotent by construction.
 */
export async function enqueueGenerationJob(
  generationId: string,
  schemaVersion: number,
  attempts?: number,
): Promise<void> {
  await generationQueueOperation(queue => queue.add(
    GENERATION_JOB_NAME,
    { generationId, schemaVersion },
    generationJobOptions(generationId, attempts),
  ));
}

/** Fails fast when Redis is unreachable so a misconfigured deployment is obvious at startup. */
export async function waitForGenerationQueueReady(timeoutMs = 15_000): Promise<void> {
  await withQueueDeadline(getGenerationQueue().waitUntilReady(), timeoutMs);
}

export async function getGenerationQueueCounts(): Promise<GenerationQueueCounts> {
  const counts = await generationQueueOperation(queue => queue.getJobCounts('active', 'waiting', 'delayed', 'failed'));
  return {
    active: counts.active ?? 0,
    waiting: (counts.waiting ?? 0) + (counts.delayed ?? 0),
    failed: counts.failed ?? 0,
  };
}

export async function closeGenerationQueue(): Promise<void> {
  const queue = generationQueue;
  generationQueue = undefined;
  if (queue) await retireGenerationQueue(queue);
}
