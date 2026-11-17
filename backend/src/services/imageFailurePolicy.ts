import { diagnosticsFromProviderError, type GenerationDiagnostics } from './aiProviders/types';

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
  return /[\u4e00-\u9fff]/.test(trimmed);
}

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
  const lower = `${rawMessage} ${baseDiag.error_type || ''} ${baseDiag.message || ''}`.toLowerCase();
  const status = typeof baseDiag.status_code === 'number' ? baseDiag.status_code : null;

  let policy: ImageFailurePolicy = DEFAULT_FAILURE_POLICY;

  if (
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
    status === 401
    || status === 403
    || /unauthorized|invalid_api_key|authentication|permission_denied|token_expired|invalid token/.test(lower)
  ) {
    policy = IMAGE_FAILURE_POLICIES.upstream_auth_failed;
  } else if (
    /insufficient_quota|billing|quota exceeded|credit|balance|余额不足|配额/.test(lower)
  ) {
    policy = IMAGE_FAILURE_POLICIES.upstream_quota_exceeded;
  } else if (status === 429 || /rate_limit|too many requests|限流|请求过于频繁/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.upstream_rate_limit;
  } else if (/cloudflare|cf_chl|just a moment|challenge_required|turnstile/.test(lower)) {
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
  } else if (/text_review|only returned text|仅返回了文字/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.text_review_only;
  } else if (/returned no image|no image data|empty output|未返回.*图片/.test(lower)) {
    policy = IMAGE_FAILURE_POLICIES.empty_image_output;
  } else if (status === 502 || status === 503) {
    policy = IMAGE_FAILURE_POLICIES.upstream_gateway_error;
  }

  const retryable = typeof baseDiag.retryable === 'boolean' ? baseDiag.retryable : policy.retryable;
  const publicMessage = isCleanChineseUserMessage(rawMessage) ? rawMessage : policy.publicMessage;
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
      failure_scope: policy.scope,
      error_type: baseDiag.error_type || policy.errorType,
      status_code: status ?? policy.statusCode,
      retryable,
      public_error: publicMessage,
      raw_error: safeRaw,
    },
  };
}
