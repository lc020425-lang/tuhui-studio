import { subscribeQueueChannel, withControlRedis } from './redis';
import { logger } from '../utils/logger';
import { setGenerationGlobalConcurrency } from './generationQueue';

export const GENERATION_CONCURRENCY_CHANNEL = 'generation:concurrency';

/**
 * The administrator-configured concurrency limit lives in Postgres. The API
 * process owns the change, the worker process owns the execution slots, so the
 * new value is broadcast over Redis to take effect without a worker restart.
 */
export async function publishGenerationConcurrency(limit: number): Promise<void> {
  await setGenerationGlobalConcurrency(limit);
  await withControlRedis(client => client.publish(GENERATION_CONCURRENCY_CHANNEL, String(limit)));
}

export async function subscribeGenerationConcurrency(
  onLimit: (limit: number) => void,
): Promise<() => Promise<void>> {
  return subscribeQueueChannel(GENERATION_CONCURRENCY_CHANNEL, message => {
    const limit = Number(message);
    if (Number.isInteger(limit) && limit >= 1 && limit <= 100) onLimit(limit);
    else logger.warn('Ignoring invalid AI concurrency limit broadcast');
  });
}
