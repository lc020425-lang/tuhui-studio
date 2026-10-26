import { generate, type GeneratePayload } from '../api';

type GenerationSubmission = Awaited<ReturnType<typeof generate>>;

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
  let lastError: unknown;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    assertActive?.();
    try {
      return await generate({ ...data, idempotencyKey });
    } catch (error) {
      lastError = error;
      if (!isAmbiguousGenerationError(error) || attempt === 1) throw error;
      await new Promise(resolve => setTimeout(resolve, 600));
    }
  }

  throw lastError;
}
