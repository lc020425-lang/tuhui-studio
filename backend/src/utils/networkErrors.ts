const PRE_WORK_NETWORK_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
]);

/** The connection never reached the upstream, so no billable work can have started. */
export function isPreWorkNetworkError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; errors?: unknown; cause?: unknown };
  if (typeof record.code === 'string' && PRE_WORK_NETWORK_CODES.has(record.code)) return true;
  if (Array.isArray(record.errors) && record.errors.some(isPreWorkNetworkError)) return true;
  return Boolean(record.cause && record.cause !== error && isPreWorkNetworkError(record.cause));
}
