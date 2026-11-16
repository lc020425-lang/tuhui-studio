import { prisma } from '../utils/prisma';
import { BoundedAiPool } from './boundedAiPool';

const DEFAULT_MAX_CONCURRENT_AI_REQUESTS = 4;
const MAX_CONCURRENT_AI_REQUESTS = 100;

function boundedSetting(name: string, fallback: number, max: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
}
const pool = new BoundedAiPool(DEFAULT_MAX_CONCURRENT_AI_REQUESTS,
  boundedSetting('AI_MAX_WAITING', 100, 1000), boundedSetting('AI_WAIT_TIMEOUT_MS', 30_000, 120_000));
let configurationRevision = 0;
let refreshAfter = 0;
let refreshing: Promise<void> | undefined;

export interface AiConcurrencyStatus {
  active: number;
  limit: number;
  queued: number;
}

async function configuredConcurrencyLimit(allowFallback = true): Promise<number> {
  try {
    const config = await prisma.siteConfig.findUnique({
      where: { key: 'max_ai_concurrency' },
      select: { value: true },
    });
    const configured = Number(config?.value);
    if (Number.isInteger(configured) && configured >= 1 && configured <= MAX_CONCURRENT_AI_REQUESTS) {
      return configured;
    }
  } catch (error) {
    if (!allowFallback) throw error;
    // Tests and early startup can run without a complete Prisma delegate.
  }
  return DEFAULT_MAX_CONCURRENT_AI_REQUESTS;
}

function refreshConfiguration(): void {
  if (refreshing || Date.now() < refreshAfter) return;
  const revision = configurationRevision;
  // Startup already loads the limit. A periodic read must not create another
  // unbounded queue of requests waiting on the configuration database.
  refreshAfter = Date.now() + 5000;
  refreshing = configuredConcurrencyLimit(false).then(limit => {
    if (revision === configurationRevision) pool.setLimit(limit);
  }).catch(() => undefined).finally(() => { refreshing = undefined; });
}

/** Bounded FIFO admission per API process. No claims of cross-replica limits. */
export async function withAiConcurrencyLimit<T>(work: () => Promise<T>, options: { signal?: AbortSignal } = {}): Promise<T> {
  refreshConfiguration();
  return pool.run(work, options.signal);
}

/** Applies an administrator change immediately, including to requests already waiting. */
export function setAiConcurrencyLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CONCURRENT_AI_REQUESTS) return;
  configurationRevision++;
  refreshAfter = Date.now() + 5000;
  pool.setLimit(limit);
}

/** Loads the persisted limit before the server begins accepting traffic. */
export async function initializeAiConcurrencyLimit(): Promise<void> {
  setAiConcurrencyLimit(await configuredConcurrencyLimit());
}

/** Image workers also enforce this value via BullMQ's Redis-side global limit. */
export async function loadConfiguredAiConcurrencyLimit(): Promise<number> {
  return configuredConcurrencyLimit(false);
}

/** Returns an in-memory snapshot without adding database load to status polling. */
export function getAiConcurrencyStatus(): AiConcurrencyStatus {
  return pool.status();
}
