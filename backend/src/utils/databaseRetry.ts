interface DatabaseRetryDetails {
  operation: string;
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  error: unknown;
}

export interface DatabaseRetryOptions {
  maxAttempts?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  jitter?: boolean;
  isRetryable?: (error: unknown) => boolean;
  onRetry?: (details: DatabaseRetryDetails) => void;
}

const TRANSIENT_DATABASE_CODES = new Set(['P1008', 'P2024', 'P2034']);
let databaseWriteTail: Promise<void> = Promise.resolve();

function errorCode(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : '';
}

/** Whether a retry can help with a transient database lock or Prisma query timeout. */
export function isTransientDatabaseError(error: unknown): boolean {
  if (TRANSIENT_DATABASE_CODES.has(errorCode(error))) return true;

  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes('operations timed out')
    || message.includes('failed to respond to a query within the configured timeout')
    || message.includes('database is locked')
    || message.includes('database is busy')
    || message.includes('sqlite_busy')
  );
}

function wait(delayMs: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, delayMs));
}

export async function withDatabaseRetry<T>(
  operation: string,
  action: () => Promise<T>,
  options: DatabaseRetryOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 5);
  const initialDelayMs = Math.max(0, options.initialDelayMs ?? 300);
  const maxDelayMs = options.maxDelayMs !== undefined ? Math.max(0, options.maxDelayMs) : Number.POSITIVE_INFINITY;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      const retryable = options.isRetryable
        ? options.isRetryable(error)
        : isTransientDatabaseError(error);
      if (attempt === maxAttempts || !retryable) throw error;

      const baseDelayMs = Math.min(maxDelayMs, initialDelayMs * 2 ** (attempt - 1));
      const delayMs = options.jitter && baseDelayMs > 0
        ? Math.max(1, Math.round(baseDelayMs * (0.5 + Math.random())))
        : baseDelayMs;
      options.onRetry?.({ operation, attempt, maxAttempts, delayMs, error });
      await wait(delayMs);
    }
  }

  throw new Error(`${operation} did not return a result`);
}

/** Serialize short write transactions while keeping reads and external work concurrent. */
export function withSerializedDatabaseWrite<T>(
  operation: string,
  action: () => Promise<T>,
  options: DatabaseRetryOptions = {},
): Promise<T> {
  const run = databaseWriteTail.then(
    () => withDatabaseRetry(operation, action, options),
    () => withDatabaseRetry(operation, action, options),
  );
  databaseWriteTail = run.then(() => undefined, () => undefined);
  return run;
}
