import { diagnosticsFromProviderError, type GenerationDiagnostics } from './aiProviders/types';

export const unknownImageDispatch = {
  message: '绘图请求可能已被供应商受理，请核对原任务，系统已停止自动重发。',
  diagnostics: { failure_code: 'unknown_acceptance', retryable: false } as const,
};

export type ImageFailureScope = 'request' | 'account' | 'channel' | 'upstream';

export interface ImageFailurePolicy {
  code: string;
  scope: ImageFailureScope;
  retryable: boolean;
  statusCode: number;
  errorType: string;
  publicMessage: string;
  priority: number;
}

export interface ClassifiedImageFailure {
  code: string;
  scope: ImageFailureScope;
  retryable: boolean;
  statusCode: number;
  errorType: string;
  publicMessage: string;
  rawMessage: string;
  diagnostics: GenerationDiagnostics;
}

/**
 * Canonical image generation failure taxonomy adapted from chatgpt2api's
 * `services/image_failure.py`. Separates safe, actionable user-facing messages
 * from raw upstream diagnostics and establishes deterministic retry/failover rules.
 */
export const IMAGE_FAILURE_POLICIES: Readonly<Record<string, ImageFailurePolicy>> = Object.freeze({
  unknown_acceptance: {
    code: 'unknown_acceptance',
    scope: 'upstream',
    retryable: false,
    statusCode: 502,
    errorType: 'unknown_acceptance',
    publicMessage: unknownImageDispatch.message,
    priority: 110,
  },
  content_policy_violation: {
    code: 'content_policy_violation',
    scope: 'request',
    retryable: false,
    statusCode: 400,
    errorType: 'invalid_request_error',
    publicMessage: '生图请求触发了内容安全策略，请调整提示词或参考图后重试。',
    priority: 100,
  },
  prompt_too_long: {
    code: 'prompt_too_long',
    scope: 'request',
    retryable: false,
    statusCode: 400,
    errorType: 'invalid_request_error',
    publicMessage: '提示词长度超出当前模型限制，请精简描述后重试。',
    priority: 95,
  },
  invalid_image_input: {
    code: 'invalid_image_input',
    scope: 'request',
    retryable: false,
    statusCode: 400,
    errorType: 'invalid_request_error',
    publicMessage: '上传的参考图或遮罩格式无效，请使用 PNG、JPEG 或 WebP 格式图片。',
    priority: 92,
  },
  mask_dimension_mismatch: {
    code: 'mask_dimension_mismatch',
    scope: 'request',
    retryable: false,
    statusCode: 400,
    errorType: 'invalid_request_error',
    publicMessage: '遮罩尺寸与原图不一致，请重新涂抹选区后再试。',
    priority: 90,
  },
  invalid_generation_params: {
    code: 'invalid_generation_params',
    scope: 'request',
    retryable: false,
    statusCode: 422,
    errorType: 'invalid_request_error',
    publicMessage: '当前渠道不接受所选画质、尺寸或生成参数，请调整参数或联系管理员检查模型配置。',
    priority: 87,
  },
  model_not_supported: {
    code: 'model_not_supported',
    scope: 'channel',
    retryable: false,
    statusCode: 400,
    errorType: 'invalid_request_error',
    publicMessage: '当前渠道不支持所选生图模型或操作模式，请切换模型或联系管理员检查配置。',
    priority: 85,
  },
  upstream_auth_failed: {
    code: 'upstream_auth_failed',
    scope: 'account',
    retryable: true,
    statusCode: 502,
    errorType: 'upstream_auth_error',
    publicMessage: '上游生图通道鉴权失效或凭证过期，请联系管理员检查 API 密钥。',
    priority: 80,
  },
  upstream_quota_exceeded: {
    code: 'upstream_quota_exceeded',
    scope: 'account',
    retryable: true,
    statusCode: 429,
    errorType: 'rate_limit_error',
    publicMessage: '上游生图通道额度不足或达到配额上限，请稍后重试或切换模型。',
    priority: 78,
  },
  upstream_account_unavailable: {
    code: 'upstream_account_unavailable',
    scope: 'channel',
    retryable: true,
    statusCode: 503,
    errorType: 'server_error',
    publicMessage: '当前生图通道账号池繁忙，暂无可用账号，请稍后重试。',
    priority: 76,
  },
  upstream_rate_limit: {
    code: 'upstream_rate_limit',
    scope: 'channel',
    retryable: true,
    statusCode: 429,
    errorType: 'rate_limit_error',
    publicMessage: '当前生图通道请求过于频繁（触发限流），请稍后重试。',
    priority: 75,
  },
  cloudflare_challenge: {
    code: 'cloudflare_challenge',
    scope: 'channel',
    retryable: true,
    statusCode: 502,
    errorType: 'upstream_challenge_error',
    publicMessage: '上游节点触发了安全验证拦截（Cloudflare），请稍后重试或检查代理出口。',
    priority: 72,
  },
  image_poll_timeout: {
    code: 'image_poll_timeout',
    scope: 'upstream',
    retryable: false,
    statusCode: 504,
    errorType: 'timeout_error',
    publicMessage: '生图等待超时，上游仍在处理或响应过慢，请稍后重试。',
    priority: 70,
  },
  upstream_timeout: {
    code: 'upstream_timeout',
    scope: 'upstream',
    retryable: false,
    statusCode: 504,
    errorType: 'timeout_error',
    publicMessage: '连接上游生图服务超时，请稍后重试。',
    priority: 68,
  },
  network_unreachable: {
    code: 'network_unreachable',
    scope: 'channel',
    retryable: true,
    statusCode: 502,
    errorType: 'network_error',
    publicMessage: '无法连接上游生图服务，请检查网络或出站代理设置。',
    priority: 65,
  },
  image_download_failed: {
    code: 'image_download_failed',
    scope: 'upstream',
    retryable: true,
    statusCode: 502,
    errorType: 'download_error',
    publicMessage: '生图结果已完成，但拉取生成图片文件失败，请重试。',
    priority: 62,
  },
  text_review_only: {
    code: 'text_review_only',
    scope: 'upstream',
    retryable: false,
    statusCode: 422,
    errorType: 'empty_image_error',
    publicMessage: '模型仅返回了文字说明而未生成图片，请尝试补充更明确的画面描述。',
    priority: 60,
  },
  empty_image_output: {
    code: 'empty_image_output',
    scope: 'upstream',
    retryable: false,
    statusCode: 502,
    errorType: 'empty_image_error',
    publicMessage: '上游服务未返回有效图片数据，请重试或切换其他模型。',
    priority: 55,
  },
  upstream_gateway_error: {
    code: 'upstream_gateway_error',
    scope: 'upstream',
    retryable: true,
    statusCode: 502,
    errorType: 'upstream_error',
    publicMessage: '上游生图网关暂时不可用（502/503/504），请稍后重试。',
    priority: 50,
  },
  upstream_internal_error: {
    code: 'upstream_internal_error',
    scope: 'upstream',
    retryable: false,
    statusCode: 502,
    errorType: 'upstream_error',
    publicMessage: '上游生图服务内部异常，请稍后重试。',
    priority: 40,
  },
});

const DEFAULT_FAILURE_POLICY: ImageFailurePolicy = {
  code: 'upstream_internal_error',
  scope: 'upstream',
  retryable: false,
  statusCode: 502,
  errorType: 'upstream_error',
  publicMessage: '生图任务执行失败，请稍后重试。',
  priority: 10,
};

function sanitizeRawError(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]')
    .slice(0, 1200);
}

function isCleanChineseUserMessage(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 140) return false;
  if (/[\r\n{}]/.test(trimmed) || /https?:\/\//i.test(trimmed)) return false;
  if (/^绘图上游(?:暂时不可用|拒绝请求参数或内容|鉴权失败|计费或额度异常|触发限流)（HTTP \d+）/.test(trimmed)) return false;
  return /[\u4e00-\u9fff]/.test(trimmed);
}

function extractStructuredErrorCode(rawMessage: string, baseDiag: GenerationDiagnostics): string | null {
  if (typeof baseDiag.upstream_error_code === 'string' && baseDiag.upstream_error_code.trim()) {
    return baseDiag.upstream_error_code.trim().toLowerCase();
  }
  const jsonStart = rawMessage.indexOf('{');
  if (jsonStart < 0) return null;
  try {
    const parsed: unknown = JSON.parse(rawMessage.slice(jsonStart));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const root = parsed as Record<string, unknown>;
    const err = root.error && typeof root.error === 'object' && !Array.isArray(root.error)
      ? root.error as Record<string, unknown>
      : root;
    const code = err.code ?? root.failure_code ?? root.error_code;
    return typeof code === 'string' && code.trim() ? code.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

function policyFromStructuredCode(code: string | null): ImageFailurePolicy | null {
  switch (code) {
    case 'content_policy_violation':
    case 'moderation_blocked':
    case 'safety_blocked':
      return IMAGE_FAILURE_POLICIES.content_policy_violation;
    case 'upstream_text_reply':
      return IMAGE_FAILURE_POLICIES.text_review_only;
    case 'invalid_image_input':
      return IMAGE_FAILURE_POLICIES.invalid_image_input;
    case 'unsupported_model':
    case 'unsupported_image_model':
      return IMAGE_FAILURE_POLICIES.model_not_supported;
    case 'auth_invalid':
    case 'invalid_api_key':
    case 'invalid_access_token':
    case 'token_invalid':
    case 'token_invalidated':
    case 'token_revoked':
      return IMAGE_FAILURE_POLICIES.upstream_auth_failed;
    case 'insufficient_quota':
    case 'image_quota_exhausted':
    case 'quota_exhausted':
      return IMAGE_FAILURE_POLICIES.upstream_quota_exceeded;
    case 'no_available_account':
      return IMAGE_FAILURE_POLICIES.upstream_account_unavailable;
    case 'upstream_rate_limited':
    case 'file_upload_throttled':
    case 'rate_limit_exceeded':
      return IMAGE_FAILURE_POLICIES.upstream_rate_limit;
    case 'image_poll_timeout':
    case 'image_stream_timeout':
      return IMAGE_FAILURE_POLICIES.image_poll_timeout;
    case 'upstream_connection_timeout':
    case 'connection_timeout':
      return IMAGE_FAILURE_POLICIES.upstream_timeout;
    case 'upstream_connection_failed':
    case 'connection_failed':
      return IMAGE_FAILURE_POLICIES.network_unreachable;
    case 'image_download_failed':
      return IMAGE_FAILURE_POLICIES.image_download_failed;
    case 'no_image_generated':
      return IMAGE_FAILURE_POLICIES.empty_image_output;
    case 'image_tool_error':
    case 'image_stream_interrupted':
      return IMAGE_FAILURE_POLICIES.upstream_internal_error;
    case 'upstream_unavailable':
    case 'task_interrupted':
      return IMAGE_FAILURE_POLICIES.upstream_gateway_error;
    default:
      return null;
  }
}

const TERMINAL_QUOTA_CODES = new Set(['insufficient_quota', 'image_quota_exhausted', 'quota_exhausted']);

export function classifyImageFailure(
  error: unknown,
  existingDiagnostics?: GenerationDiagnostics,
): ClassifiedImageFailure {
  const rawMessage = error instanceof Error && error.message
    ? error.message
    : typeof error === 'string' && error.trim()
      ? error.trim()
      : 'Generation failed';
  const baseDiag: GenerationDiagnostics = {
    ...diagnosticsFromProviderError(error),
    ...(existingDiagnostics || {}),
  };
  const structuredCode = extractStructuredErrorCode(rawMessage, baseDiag);
  const structuredPolicy = policyFromStructuredCode(structuredCode);
  const lower = `${rawMessage} ${baseDiag.error_type || ''} ${baseDiag.message || ''}`.toLowerCase();
  const status = typeof baseDiag.status_code === 'number' ? baseDiag.status_code : null;

  let policy: ImageFailurePolicy = DEFAULT_FAILURE_POLICY;

  if (baseDiag.failure_code === 'unknown_acceptance') {
    policy = IMAGE_FAILURE_POLICIES.unknown_acceptance;
  } else if (structuredPolicy) {
    policy = structuredPolicy;
  } else if (status === 524) {
    policy = IMAGE_FAILURE_POLICIES.upstream_timeout;
  } else if (
    /content_policy|safety|moderation|blocked|nsfw|violat(e|ed|ion)|inappropriate|sensitive|内容安全|敏感|违规/.test(lower)
  ) {
    policy = IMAGE_FAILURE_POLICIES.content_policy_violation;
  } else if (/prompt.*(too long|max.*length|exceed)|提示词不能超过|prompts must be at most/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.prompt_too_long;
  } else if (/mask dimensions must match|遮罩尺寸/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.mask_dimension_mismatch;
  } else if (
    /sourceimage must be|mask must be|invalid image|unsupported image|empty image|无法读取这张图片|图片格式/.test(lower)
  ) {
    policy = IMAGE_FAILURE_POLICIES.invalid_image_input;
  } else if (
    /does not support|unsupported.*model|unknown ai provider|不支持.*模型|model_not_found|invalid model/.test(lower)
  ) {
    policy = IMAGE_FAILURE_POLICIES.model_not_supported;
  } else if (
    status === 422
    || /invalid.*(?:quality|size|resolution|aspect|parameter|param)|unrecognized.*parameter|unsupported.*(?:quality|size|resolution|value)|参数无效|不接受.*(?:画质|尺寸|参数)/.test(lower)
  ) {
    policy = IMAGE_FAILURE_POLICIES.invalid_generation_params;
  } else if (
    status === 401
    || status === 403
    || /unauthorized|invalid_api_key|authentication|permission_denied|token_expired|invalid token/.test(lower)
  ) {
    policy = IMAGE_FAILURE_POLICIES.upstream_auth_failed;
  } else if (
    status === 402
    || /insufficient_quota|image_quota_exhausted|billing|quota exceeded|credit|balance|计费|余额不足|配额/.test(lower)
  ) {
    policy = IMAGE_FAILURE_POLICIES.upstream_quota_exceeded;
  } else if (/no_available_account|no available compatible accounts|账号池繁忙|暂无可用兼容账号/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.upstream_account_unavailable;
  } else if (status === 429 || /rate_limit|too many requests|限流|请求过于频繁/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.upstream_rate_limit;
  } else if (/cf_chl|challenge-platform|just a moment|challenge_required|turnstile/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.cloudflare_challenge;
  } else if (/poll_timeout|image_poll_timeout|轮询超时/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.image_poll_timeout;
  } else if (status === 408 || status === 504 || /timed? out|etimedout|abort|timeout|超时/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.upstream_timeout;
  } else if (
    /econnrefused|enotfound|ehostunreach|enetunreach|econnreset|socket hang up|fetch failed|proxy/.test(lower)
  ) {
    policy = IMAGE_FAILURE_POLICIES.network_unreachable;
  } else if (/download.*fail|remote image|拉取.*失败|下载.*失败/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.image_download_failed;
  } else if (/upstream_text_reply|text_review|only returned text|仅返回了文字/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.text_review_only;
  } else if (/returned no image|no image data|empty output|未返回.*图片/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.empty_image_output;
  } else if (status === 502 || status === 503) {
    policy = IMAGE_FAILURE_POLICIES.upstream_gateway_error;
  }

  const defaultRetryable = structuredCode && TERMINAL_QUOTA_CODES.has(structuredCode)
    ? false
    : policy.retryable;
  const retryable = typeof baseDiag.retryable === 'boolean' ? baseDiag.retryable : defaultRetryable;
  const publicMessage = status !== 524 && isCleanChineseUserMessage(rawMessage) ? rawMessage : policy.publicMessage;
  const safeRaw = sanitizeRawError(rawMessage);

  return {
    code: policy.code,
    scope: policy.scope,
    retryable,
    statusCode: status ?? policy.statusCode,
    errorType: baseDiag.error_type || policy.errorType,
    publicMessage,
    rawMessage: safeRaw,
    diagnostics: {
      ...baseDiag,
      failure_code: policy.code,
      ...(structuredCode ? { upstream_error_code: structuredCode } : {}),
      failure_scope: policy.scope,
      error_type: baseDiag.error_type || policy.errorType,
      status_code: status ?? policy.statusCode,
      retryable,
      public_error: publicMessage,
      raw_error: safeRaw,
    },
  };
}
