export interface VideoProviderErrorOptions {
  statusCode?: number;
  retryAfter?: string;
  retryable?: boolean;
  cause?: unknown;
  code?: string;
}

function retryableStatus(statusCode: number | undefined): boolean {
  return statusCode === undefined
    || statusCode === 408
    || statusCode === 425
    || statusCode === 429
    || (statusCode >= 500 && statusCode <= 599);
}

export class VideoProviderError extends Error {
  readonly statusCode?: number;
  readonly retryAfter?: string;
  readonly retryable: boolean;
  readonly code?: string;
  readonly cause?: unknown;

  constructor(message: string, options: VideoProviderErrorOptions = {}) {
    super(message);
    this.name = 'VideoProviderError';
    this.statusCode = options.statusCode;
    this.retryAfter = options.retryAfter;
    this.retryable = options.retryable ?? retryableStatus(options.statusCode);
    if (options.cause !== undefined) this.cause = options.cause;
    const causeCode = options.cause && typeof options.cause === 'object' && 'code' in options.cause
      && typeof (options.cause as { code?: unknown }).code === 'string'
      ? (options.cause as { code: string }).code
      : undefined;
    this.code = options.code ?? causeCode;
  }
}

export function videoProviderResponseError(
  providerLabel: string,
  response: Response,
  responseBody: string,
): VideoProviderError {
  const detail = responseBody.replace(/\s+/g, ' ').trim().slice(0, 500);
  return new VideoProviderError(
    `${providerLabel} returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
    {
      statusCode: response.status,
      retryAfter: response.headers.get('retry-after')?.trim() || undefined,
    },
  );
}

export function videoProviderClientStatus(error: unknown): number {
  if (!(error instanceof VideoProviderError)) return 503;
  if (error.statusCode === 429) return 429;
  if (error.retryable) return 503;
  if ([400, 404, 405, 422].includes(error.statusCode || 0)) return error.statusCode!;
  return 502;
}
