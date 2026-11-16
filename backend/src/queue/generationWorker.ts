import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { redisConnectionOptions, withQueueDeadline } from './redis';
import { GENERATION_JOB_SCHEMA_VERSION_PAID, GENERATION_QUEUE_NAME, type GenerationJobData } from './generationQueue';
import { runGenerationAttempt } from '../services/generationRunner';
import { failGeneration } from '../services/generation';
import { diagnosticsFromProviderError, type GenerationDiagnostics } from '../services/aiProviders/types';
import { HttpError } from '../utils/httpError';
import { logger } from '../utils/logger';

/** A failure that will not succeed on retry (bad configuration, protocol mismatch). */
export class UnrecoverableGenerationError extends UnrecoverableError {
  constructor(message: string, readonly diagnostics: GenerationDiagnostics = {}) {
    super(message);
  }
}

export function createGenerationWorker(
  concurrency: number,
  options: { autorun?: boolean; beforeAttempt?: () => Promise<unknown> } = {},
): Worker<GenerationJobData> {
  const worker = new Worker<GenerationJobData>(GENERATION_QUEUE_NAME, async (job: Job<GenerationJobData>, _token, signal) => {
    const data = job.data;
    if (!data?.generationId) throw new UnrecoverableGenerationError('Generation job has no task id');
    if (!Number.isInteger(data.schemaVersion) || data.schemaVersion < 1
      || data.schemaVersion > GENERATION_JOB_SCHEMA_VERSION_PAID) {
      throw new UnrecoverableGenerationError(`Unsupported generation task schema version ${data.schemaVersion}`);
    }
    // Never execute a paid-protection payload with legacy retry semantics.
    if (data.schemaVersion >= GENERATION_JOB_SCHEMA_VERSION_PAID && process.env.PAID_IMAGE_PROTECTION !== 'true') {
      throw new UnrecoverableGenerationError('Paid image protection is disabled on this worker');
    }

    try {
      await options.beforeAttempt?.();
      await runGenerationAttempt(data, signal);
    } catch (error) {
      if (error instanceof HttpError) {
        throw new UnrecoverableGenerationError(error.message);
      }
      const diagnostics = diagnosticsFromProviderError(error);
      if (diagnostics.retryable === false) {
        throw new UnrecoverableGenerationError(
          error instanceof Error && error.message ? error.message : 'Generation failed',
          diagnostics,
        );
      }
      throw error;
    }
  }, {
    connection: redisConnectionOptions('consumer'),
    autorun: options.autorun ?? true,
    concurrency: Math.max(1, concurrency),
    maxStalledCount: 2,
  });

  worker.on('completed', job => {
    logger.info(`Generation worker finished ${job.data?.generationId}`);
  });
  worker.on('failed', (job, error) => {
    void persistFinalFailure(job, error).catch(persistenceError => {
      logger.error(`Failed to persist generation failure [${job?.data?.generationId || 'unknown'}]`, persistenceError);
    });
  });
  worker.on('stalled', jobId => logger.warn(`Generation job stalled and will be retried: ${jobId}`));
  worker.on('lockRenewalFailed', ids => {
    for (const id of ids) worker.cancelJob(id, 'Generation lock lost');
  });
  worker.on('error', () => logger.error('Generation worker connection or processing error'));

  return worker;
}

/** BullMQ caches close(); a second close(true) cannot escalate close(false).
 * Pause/drain first, with lock renewals still running; close exactly once after
 * the decision. Only the CLI caller exits the process after a forced close.
 */
export async function drainGenerationWorker(worker: Worker<GenerationJobData>, timeoutMs = 20_000): Promise<boolean> {
  let drained = true;
  try { await withQueueDeadline(worker.pause(), timeoutMs); }
  catch { drained = false; worker.cancelAllJobs('Worker drain deadline exceeded'); }
  try { await withQueueDeadline(worker.close(!drained)); }
  catch {
    drained = false;
    await withQueueDeadline(worker.disconnect()).catch(() => undefined);
  }
  return drained;
}

/**
 * Marks the task failed only after the last allowed attempt (or immediately for
 * unrecoverable errors). failGeneration is idempotent, so a task that was already
 * completed or failed is never double-refunded.
 */
export async function persistFinalFailure(
  job: Job<GenerationJobData> | undefined,
  error: Error,
): Promise<boolean> {
  if (!job?.data?.generationId) return false;
  const maxAttempts = job.opts.attempts ?? 1;
  const isFinalAttempt = error instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;
  if (!isFinalAttempt) {
    logger.warn(`Generation attempt ${job.attemptsMade}/${maxAttempts} failed; retry scheduled [${job.data.generationId}]`);
    return false;
  }
  // The failed callback is asynchronous; an operator/recovery may already have
  // retried the job. Never let an old callback cancel an active attempt.
  if (await withQueueDeadline(job.getState()) !== 'failed') return false;

  const message = error instanceof Error && error.message ? error.message : 'Generation failed';
  const diagnostics = error instanceof UnrecoverableGenerationError
    ? error.diagnostics
    : diagnosticsFromProviderError(error);
  await failGeneration(job.data.generationId, message, diagnostics, {
    canFail: async () => await withQueueDeadline(job.getState()) === 'failed',
  });
  logger.error(`Generation failed permanently [${job.data.generationId}]: ${message}`);
  return true;
}
