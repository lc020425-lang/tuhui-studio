export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';
export type ImageBackground = 'auto' | 'opaque' | 'transparent';
export type ImageInputFidelity = 'low' | 'high';
export type ImageModeration = 'auto' | 'low';

export interface GeminiGroundingSource {
  title: string;
  uri: string;
}

export interface GeminiGroundingMetadata {
  webSearchQueries: string[];
  sources: GeminiGroundingSource[];
}

export interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
}

export interface GenerateOptions {
  resolution?: '1k' | '2k' | '4k';
  qualityOverride?: boolean;
  qualityPassthrough?: boolean;
  prompt: string;
  negPrompt?: string;
  model: string;
  style?: string;
  width?: number;
  height?: number;
  quality?: string;
  /** OpenAI Images / ChatGPT2API output format (`gif` supported on gpt-image-2.6 series). */
  outputFormat?: 'png' | 'jpeg' | 'webp' | 'gif';
  /** 0–100; only meaningful for jpeg/webp output. */
  outputCompression?: number;
  /** ChatGPT2API GIF frame count (1–120, only meaningful when outputFormat is 'gif'). */
  frameCount?: number;
  /** ChatGPT2API GIF frame duration in milliseconds (10–10000, only meaningful when outputFormat is 'gif'). */
  frameDurationMs?: number;
  /** OpenAI Images background mode: transparent requires png or webp output. */
  background?: ImageBackground;
  /** OpenAI Images `/v1/images/edits` reference fidelity: `high` preserves subject/product details. */
  inputFidelity?: ImageInputFidelity;
  /** OpenAI Images moderation strictness: `low` reduces false refusals for commercial apparel/products. */
  moderation?: ImageModeration;
  /** `b64_json` is the only reliable choice because the queue has to store the bytes. */
  responseFormat?: 'b64_json' | 'url';
  steps?: number;
  /** Base64 data URI of the source image for img2img mode */
  sourceImage?: string;
  /** Multiple reference image data URIs for multi-image edits (OpenAI edits / Chat / Responses / Gemini). */
  sourceImages?: string[];
  /** PNG data URI mask for inpainting; transparent pixels are editable. */
  mask?: string;
  /** How much to transform the source image: 0.0 (keep) → 1.0 (ignore). Default 0.75 */
  strength?: number;
  /** Sampling seed. Each generation should use a unique seed so batch results do not collapse. */
  seed?: number;
  /** Server-generated identifier used to isolate provider-side temporary work. */
  jobId?: string;
  /** Worker/request cancellation signal propagated to outbound HTTP and subprocess calls. */
  signal?: AbortSignal;
  /** Called once when the outbound model request starts. Repeat calls are ignored by the runner. */
  onPhase?: (phase: 'generate') => void;
  /**
   * Gemini-native providers only (built-in `gemini`, custom `gemini` protocol): the complete
   * multi-turn `contents`, ending with the current user turn. When set, the provider sends them
   * as-is instead of building a single-turn prompt from prompt/style/sourceImage.
   * Built by services/imageChatHistory for historical continuous image-chat payloads.
   */
  geminiContents?: GeminiContent[];
  /** Gemini-native providers only: output resolution of Gemini 3 image models. */
  imageSize?: '1K' | '2K' | '4K';
  /** Gemini-native providers only: exact aspect ratio, overriding the one derived from width/height. */
  aspectRatio?: string;
  /** Gemini-native providers only: thinking depth for complex layouts, text rendering, and multi-object scenes. */
  geminiThinkingLevel?: GeminiThinkingLevel;
  /** Gemini-native providers only: whether to include thought text parts in the response. */
  geminiIncludeThoughts?: boolean;
  /** Gemini-native providers only: enable native Google Search grounding tool during image generation. */
  geminiGoogleSearch?: boolean;
  /** Gemini-native providers only: system-level visual/brand/style instructions. */
  geminiSystemInstruction?: string;
}

/** One entry of a Gemini generateContent `contents` array. Parts keep every field verbatim. */
export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiContentPart[];
}

/** A Gemini part as sent or received: text, inlineData, thought, thoughtSignature, … */
export type GeminiContentPart = Record<string, unknown>;

export interface GenerationDiagnostics {
  job_id?: string;
  error_type?: string | null;
  message?: string | null;
  status_code?: number | null;
  retryable?: boolean;
  request_id?: string | null;
  cf_ray?: string | null;
  child_process_id?: number | null;
  child_python_executable?: string | null;
  elapsed_seconds?: number | null;
  module_version?: string | null;
  protocol?: string | null;
  reference_count?: number | null;
  process_isolated?: boolean;
  isolation_bootstrap?: string | null;
  isolation_result_source?: string | null;
  failure_code?: string | null;
  upstream_error_code?: string | null;
  failure_scope?: 'request' | 'account' | 'channel' | 'upstream' | null;
  public_error?: string | null;
  raw_error?: string | null;
  upscaled?: boolean;
  original_width?: number | null;
  original_height?: number | null;
  output_width?: number | null;
  output_height?: number | null;
  output_format?: string | null;
}

export interface GenerateResult {
  imageUrl: string;    // remote URL or base64 data URL
  mimeType?: string;
  duration: number;
  diagnostics?: GenerationDiagnostics;
  /**
   * Gemini-native providers: the first candidate's `content.parts` exactly as received
   * (inline image data and thoughtSignature included), so the next turn can replay them.
   */
  modelParts?: GeminiContentPart[];
  /** Gemini-native providers: sanitized Google Search grounding queries & sources when triggered. */
  grounding?: GeminiGroundingMetadata;
  /** Gemini-native providers: token usage breakdown including thoughtsTokenCount. */
  usage?: GeminiUsageMetadata;
}

export class ProviderGenerationError extends Error {
  constructor(
    message: string,
    public readonly diagnostics: GenerationDiagnostics = {},
  ) {
    super(message);
    this.name = 'ProviderGenerationError';
  }
}

export function diagnosticsFromProviderError(error: unknown): GenerationDiagnostics {
  return error instanceof ProviderGenerationError ? error.diagnostics : {};
}

export interface ProviderCredentials {
  apiKey: string;
  baseUrl?: string | null;
  proxyUrl?: string | null;
}

/**
 * Capabilities exposed by one concrete image model. Providers use this both to
 * reject impossible requests and to let callers choose an appropriate model.
 */
export interface ModelCapabilities {
  textToImage: boolean;
  imageToImage: boolean;
  strength: boolean;
  maskEditing?: boolean;
  mask?: boolean;
  textToVideo?: boolean;
  imageToVideo?: boolean;
  keyframes?: boolean;
  text?: boolean;
  multimodal?: boolean;
  streaming?: boolean;
  structuredOutput?: boolean;
  nativeWebSearch?: boolean;
  maxToolCalls?: number | null;
}

export interface CapabilityVerification {
  status: 'verified' | 'unsupported' | 'unverified';
  verifiedAt: string | null;
  checkedActions: string[];
  protocol: string;
  errorCode: string | null;
  source?: 'manual';
}

export function maskEditingSupported(
  capability: Pick<ModelCapabilities, 'imageToImage' | 'maskEditing'> | null | undefined,
  { protocol, builtIn }: { protocol?: string | null; builtIn: boolean },
): boolean {
  if (builtIn) return capability?.maskEditing === true;
  return protocol === 'openai-images' && capability?.imageToImage === true && capability.maskEditing !== false;
}

export interface AIProvider {
  generate(options: GenerateOptions, credentials: ProviderCredentials): Promise<GenerateResult>;
  listModels(credentials: ProviderCredentials): Promise<string[]>;
  availableModels(): string[];
  getModelCapabilities(model: string): ModelCapabilities | null;
}
