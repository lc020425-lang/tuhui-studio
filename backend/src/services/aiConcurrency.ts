import { prisma } from '../utils/prisma';

const DEFAULT_MAX_CONCURRENT_AI_REQUESTS = 4;
const MAX_CONCURRENT_AI_REQUESTS = 100;

let activeRequests = 0;
let currentConcurrencyLimit = DEFAULT_MAX_CONCURRENT_AI_REQUESTS;
const waitingRequests: Array<() => void> = [];

export interface AiConcurrencyStatus {
  active: number;
  limit: number;
  queued: number;
}

function releaseNextRequests(): void {
  while (waitingRequests.length > 0 && activeRequests < currentConcurrencyLimit) {
    const next = waitingRequests.shift();
    if (!next) return;
    activeRequests += 1;
    next();
  }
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

async function acquireAiRequestSlot(): Promise<void> {
  currentConcurrencyLimit = await configuredConcurrencyLimit();
  await new Promise<void>(resolve => {
    waitingRequests.push(resolve);
    releaseNextRequests();
  });
}

function releaseAiRequestSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
  releaseNextRequests();
}

/**
 * Applies the administrator-defined process-wide concurrent AI request limit.
 * Excess work waits in memory and begins automatically as a slot is released.
 */
export async function withAiConcurrencyLimit<T>(work: () => Promise<T>): Promise<T> {
  await acquireAiRequestSlot();
  try {
    return await work();
  } finally {
    releaseAiRequestSlot();
  }
}

/** Applies an administrator change immediately, including to requests already waiting. */
export function setAiConcurrencyLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CONCURRENT_AI_REQUESTS) return;
  currentConcurrencyLimit = limit;
  releaseNextRequests();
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
  return {
    active: activeRequests,
    limit: currentConcurrencyLimit,
    queued: waitingRequests.length,
  };
}
