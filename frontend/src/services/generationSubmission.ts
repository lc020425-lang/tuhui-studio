import { generate, type GeneratePayload } from '../api';
import { MAX_CONCURRENT_GENERATION_SUBMISSIONS } from '../lib/generationSubmissionPolicy';
import { useUserStore } from '../store';
import { clearGenerationNoticeRequests, trackGenerationRequest } from './completionNotice';

useUserStore.subscribe((state, previous) => {
  if (state.token !== previous.token || state.userId !== previous.userId) clearGenerationNoticeRequests();
});

type GenerationSubmission = Awaited<ReturnType<typeof generate>>;

let activeRequests = 0;
const waiting: Array<() => void> = [];
const activeKeys = new Map<string, number>();

export const isGenerationSubmissionActive = (key?: string) => Boolean(key && activeKeys.has(key));

async function acquireSlot() {
  if (activeRequests < MAX_CONCURRENT_GENERATION_SUBMISSIONS) { activeRequests += 1; return; }
  await new Promise<void>(resolve => waiting.push(resolve));
}

function releaseSlot() {
  const next = waiting.shift();
  if (next) next();
  else activeRequests -= 1;
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `generation-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function isAmbiguousGenerationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return true;
  const record = error as { response?: { status?: unknown }; isAxiosError?: boolean; code?: unknown };
  const response = record.response;
  if (!response) {
    return record.isAxiosError === true || record.code === 'ECONNABORTED'
      || record.code === 'ETIMEDOUT' || record.code === 'ERR_NETWORK';
  }
  const status = typeof response.status === 'number' ? response.status : 0;
  return status === 408 || status >= 500;
}

export async function submitGenerationWithIdempotency(
  data: GeneratePayload,
  requestedKey?: string,
  assertActive?: () => void,
): Promise<GenerationSubmission> {
  const idempotencyKey = requestedKey?.trim() || createIdempotencyKey();
  const { userId: owner, token } = useUserStore.getState();
  let lastError: unknown;
  activeKeys.set(idempotencyKey, (activeKeys.get(idempotencyKey) || 0) + 1);
  await acquireSlot();
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // A queued upload must not inherit a subsequently logged-in account.
      assertActive?.();
      try {
        const current = useUserStore.getState();
        // Register at dispatch, after the upload queue and account check; draft placeholders do not qualify.
        if (owner && current.userId === owner && current.token === token) trackGenerationRequest(owner, idempotencyKey);
        return await generate({ ...data, idempotencyKey });
      } catch (error) {
        lastError = error;
        if (!isAmbiguousGenerationError(error) || attempt === 1) throw error;
        await new Promise(resolve => setTimeout(resolve, 600));
      }
    }
    throw lastError;
  } finally {
    const remaining = (activeKeys.get(idempotencyKey) || 1) - 1;
    if (remaining) activeKeys.set(idempotencyKey, remaining);
    else activeKeys.delete(idempotencyKey);
    releaseSlot();
  }
}
