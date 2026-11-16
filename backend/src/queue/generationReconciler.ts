import { dispatchNeedsReview, holdImageForReview } from '../services/paidImageRuntime';
import type { Queue } from 'bullmq';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { failGeneration } from '../services/generation';
import { enqueueGenerationJob, generationJobSchemaVersion, GENERATION_JOB_ATTEMPTS, type GenerationJobData } from './generationQueue';
import { withQueueDeadline } from './redis';

export const DEFAULT_ABANDON_AGE_MS = 24 * 60 * 60 * 1_000;

export interface GenerationReconciliationResult {
  requeued: number;
  abandoned: number;
}

/**
 * Restart recovery: every task that is still pending/running in Postgres must have
 * a queue job. Missing jobs are re-enqueued with the remaining attempt budget;
 * tasks older than maxAgeMs are declared abandoned instead of retried forever.
 */
export async function reconcilePendingGenerations(
  queue: Queue<GenerationJobData>,
  options: { maxAgeMs?: number; now?: number; shouldStop?: () => boolean } = {},
): Promise<GenerationReconciliationResult> {
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_ABANDON_AGE_MS;
  const now = options.now ?? Date.now();
  const records = await prisma.generatedImage.findMany({
    where: { status: { in: ['pending', 'running'] }, execution: 'server' },
    select: { id: true, createdAt: true, attempts: true, schemaVersion: true, execution: true },
  });

  let requeued = 0;
  let abandoned = 0;
  let failures = 0;
  for (const record of records) {
    if (options.shouldStop?.()) break;
    try {
      const fail = (message: string, canFail?: () => Promise<boolean>) => options.shouldStop?.() ? false
        : failGeneration(record.id, message, {}, { expectedAttempts: record.attempts, ...(canFail ? { canFail } : {}) });
      const job = await withQueueDeadline(queue.getJob(record.id));
      if (options.shouldStop?.()) break;
      if (job) {
        const state = await withQueueDeadline(job.getState());
        // Never fail active/waiting/delayed work based on DB age or attempt count.
        // Retained terminal Redis jobs, however, must converge the DB and refund
        // quota even if the failed-event transaction could not reach Postgres.
        if (state === 'failed' || state === 'completed') {
          if (await fail(state === 'failed'
            ? 'Generation queue job failed before its result could be persisted'
            : 'Generation queue job ended without a persisted result',
          async () => await withQueueDeadline(job.getState()) === state)) abandoned += 1;
        }
        if (state !== 'unknown') continue;
      }

      if (record.schemaVersion !== generationJobSchemaVersion() || await dispatchNeedsReview(record.id,record.attempts)) {
        await holdImageForReview(record.id,record.attempts);
        continue;
      }
      if (now - record.createdAt.getTime() > maxAgeMs) {
        if (await fail('Generation was abandoned before the queue could recover it')) abandoned += 1;
        continue;
      }

      const remainingAttempts = GENERATION_JOB_ATTEMPTS - record.attempts;
      if (remainingAttempts <= 0) {
        if (await fail('Generation exhausted its retry budget before the queue could recover it')) abandoned += 1;
        continue;
      }

      if (options.shouldStop?.()) break;
      await enqueueGenerationJob(record.id, record.schemaVersion, remainingAttempts);
      requeued += 1;
    } catch {
      // One malformed row/failed compensation must not starve all later tasks.
      failures += 1;
    }
  }

  if (requeued > 0 || abandoned > 0) {
    logger.warn(`Generation reconciliation: ${requeued} re-queued, ${abandoned} abandoned`);
  }
  if (failures) throw new Error(`Generation reconciliation will retry ${failures} unresolved task(s)`);
  return { requeued, abandoned };
}
