import {
  AIProvider,
  GenerateOptions,
  GenerateResult,
  ModelCapabilities,
  ProviderCredentials,
  GeminiContentPart,
  GeminiGroundingMetadata,
  GeminiGroundingSource,
  GeminiThinkingLevel,
  GeminiUsageMetadata,
} from './types';
import { modelListEndpoint, requestAvailableModels } from './modelDiscovery';
import {
  combineAbortSignals,
  fetchThroughProxy,
  getGlobalOutboundProxyUrl,
  imageRequestTimeoutSeconds,
  ProviderFetch,
} from './proxyFetch';
import { imageStylePrefix } from './imageStyles';
import { buildProductFirstImagePrompt } from './productImagePrompt';
import { finalImagePartIndex, partInlineImage } from '../imageChatHistory';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/';
const GEMINI_MAX_SOURCE_BYTES = 20 * 1024 * 1024;

type GeminiImageModelKind = 'gemini-content' | 'imagen-predict';

interface ResolvedGeminiImageModel {
  model: string;
  kind: GeminiImageModelKind;
}

interface ImagenPrediction {
  bytesBase64Encoded?: string;
  mimeType?: string;
}

interface ImagenResponse {
  predictions?: ImagenPrediction[];
  error?: { message?: string };
}

interface GeminiContentResponse {
  candidates?: Array<{ content?: { parts?: GeminiContentPart[] } }>;
  error?: { message?: string };
}

interface GeminiSourceImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: string;
}

const GEMINI_IMAGE_CAPABILITIES: ModelCapabilities = Object.freeze({
  textToImage: true,
  imageToImage: true,
  maskEditing: false,
  strength: false,
});

const IMAGEN_CAPABILITIES: ModelCapabilities = Object.freeze({
  textToImage: true,
  imageToImage: false,
  maskEditing: false,
  strength: false,
});

function buildPrompt(opts: GenerateOptions): string {
  const stylePrefix = imageStylePrefix(opts.style);
  const positivePrompt = stylePrefix ? `${stylePrefix}, ${opts.prompt}` : opts.prompt;
  const prompt = opts.negPrompt ? `${positivePrompt}\nAvoid these elements: ${opts.negPrompt}` : positivePrompt;
  return opts.sourceImage ? buildProductFirstImagePrompt(prompt) : prompt;
}

function parseAspectRatioNumber(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{1,4}):(\d{1,4})$/.exec(value.trim());
  if (!match) return null;
  const w = Number(match[1]);
  const h = Number(match[2]);
  return w > 0 && h > 0 ? w / h : null;
}

function imagenAspectRatio(width = 1024, height = 1024, explicit?: string): '1:1' | '4:3' | '3:4' | '16:9' | '9:16' {
  const options = [['1:1', 1], ['4:3', 4 / 3], ['3:4', 3 / 4], ['16:9', 16 / 9], ['9:16', 9 / 16]] as const;
  const trimmed = explicit?.trim();
  const exact = trimmed ? options.find(([ratio]) => ratio === trimmed) : undefined;
  if (exact) return exact[0];
  const parsed = parseAspectRatioNumber(trimmed);
  const target = parsed ?? (Math.max(1, width) / Math.max(1, height));
  return options.reduce((best, item) => Math.abs(Math.log(target / item[1])) < Math.abs(Math.log(target / best[1])) ? item : best)[0];
}

export const GEMINI_STANDARD_ASPECT_RATIOS = [
  '1:1', '4:5', '5:4', '3:4', '4:3', '2:3', '3:2', '9:16', '16:9', '21:9',
] as const;

export const GEMINI_PANORAMIC_ASPECT_RATIOS = ['1:4', '4:1', '1:8', '8:1'] as const;

export const GEMINI_ALL_ASPECT_RATIOS = [
  ...GEMINI_STANDARD_ASPECT_RATIOS,
  ...GEMINI_PANORAMIC_ASPECT_RATIOS,
] as const;

export type GeminiAspectRatio = typeof GEMINI_ALL_ASPECT_RATIOS[number];
export type GeminiImageSize = '1K' | '2K' | '4K';

export interface GeminiImageModelProfile {
  badge: string;
  maxReferences: number;
  supportedRatios: readonly GeminiAspectRatio[];
  supportedSizes: readonly GeminiImageSize[];
  supportsThinking: boolean;
  supportsGoogleSearch: boolean;
  supportsMultiTurn: boolean;
  deprecated: boolean;
  recommendedReplacement?: string;
}

export function geminiModelProfile(model: string): GeminiImageModelProfile {
  const normalized = normalizeModel(model);
  const isLite = normalized.includes('lite');
  const isNanoBanana21 = normalized.includes('nano-banana-2.1') || normalized.includes('nano-banana-2');
  const isGemini31Flash = normalized.startsWith('gemini-3.1-flash-image');
  const isGemini3Pro = normalized.startsWith('gemini-3-pro-image') || normalized.includes('nano-banana-pro');
  const isGemini3 = /^gemini-3[.-]/.test(normalized) || normalized.includes('nano-banana');
  const isLegacyGemini20 = normalized.startsWith('gemini-2.0');

  if (isLite) {
    return {
      badge: isGemini3 ? 'Nano Banana Lite' : 'Gemini Image Lite',
      maxReferences: 6,
      supportedRatios: GEMINI_STANDARD_ASPECT_RATIOS,
      supportedSizes: ['1K'],
      supportsThinking: false,
      supportsGoogleSearch: false,
      supportsMultiTurn: true,
      deprecated: isLegacyGemini20,
      ...(isLegacyGemini20 ? { recommendedReplacement: 'gemini-nano-banana-2.1' } : {}),
    };
  }
  if (isNanoBanana21) {
    return {
      badge: 'Nano Banana 2.1',
      maxReferences: 14,
      supportedRatios: GEMINI_ALL_ASPECT_RATIOS,
      supportedSizes: ['1K', '2K', '4K'],
      supportsThinking: true,
      supportsGoogleSearch: true,
      supportsMultiTurn: true,
      deprecated: false,
    };
  }
  if (isGemini3Pro) {
    return {
      badge: 'Nano Banana Pro',
      maxReferences: 14,
      supportedRatios: GEMINI_STANDARD_ASPECT_RATIOS,
      supportedSizes: ['1K', '2K', '4K'],
      supportsThinking: true,
      supportsGoogleSearch: true,
      supportsMultiTurn: true,
      deprecated: false,
    };
  }
  if (isGemini31Flash) {
    return {
      badge: 'Gemini 3.1 Flash Image',
      maxReferences: 14,
      supportedRatios: GEMINI_ALL_ASPECT_RATIOS,
      supportedSizes: ['1K', '2K', '4K'],
      supportsThinking: true,
      supportsGoogleSearch: true,
      supportsMultiTurn: true,
      deprecated: false,
    };
  }
  return {
    badge: normalized.startsWith('gemini-2.5') ? 'Gemini 2.5 Flash Image' : 'Gemini Image',
    maxReferences: 6,
    supportedRatios: GEMINI_STANDARD_ASPECT_RATIOS,
    supportedSizes: isGemini3 ? ['1K', '2K', '4K'] : ['1K'],
    supportsThinking: isGemini3,
    supportsGoogleSearch: isGemini3,
    supportsMultiTurn: true,
    deprecated: isLegacyGemini20,
    ...(isLegacyGemini20 ? { recommendedReplacement: 'gemini-nano-banana-2.1' } : {}),
  };
}

const GEMINI_ASPECT_RATIO_VALUES: ReadonlyArray<readonly [GeminiAspectRatio, number]> = [
  ['1:1', 1],
  ['4:5', 4 / 5],
  ['5:4', 5 / 4],
  ['3:4', 3 / 4],
  ['4:3', 4 / 3],
  ['2:3', 2 / 3],
  ['3:2', 3 / 2],
  ['9:16', 9 / 16],
  ['16:9', 16 / 9],
  ['21:9', 21 / 9],
  ['1:4', 1 / 4],
  ['4:1', 4],
  ['1:8', 1 / 8],
  ['8:1', 8],
];

function geminiContentAspectRatio(
  width = 1024,
  height = 1024,
  supportedRatios: readonly GeminiAspectRatio[] = GEMINI_STANDARD_ASPECT_RATIOS,
  explicitAspectRatio?: string,
): GeminiAspectRatio {
  const trimmed = explicitAspectRatio?.trim();
  if (trimmed && (supportedRatios as readonly string[]).includes(trimmed)) {
    return trimmed as GeminiAspectRatio;
  }
  const allowed = GEMINI_ASPECT_RATIO_VALUES.filter(([ratio]) => supportedRatios.includes(ratio));
  const candidates = allowed.length > 0 ? allowed : GEMINI_ASPECT_RATIO_VALUES;
  const parsedExplicit = parseAspectRatioNumber(trimmed);
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const target = parsedExplicit ?? (safeW / safeH);
  return candidates.reduce((best, item) => (
    Math.abs(Math.log(target / item[1])) < Math.abs(Math.log(target / best[1])) ? item : best
  ))[0];
}

function inferGeminiImageSize(options: GenerateOptions): GeminiImageSize {
  if (options.imageSize === '1K' || options.imageSize === '2K' || options.imageSize === '4K') {
    return options.imageSize;
  }
  if (options.resolution === '4k') return '4K';
  if (options.resolution === '2k') return '2K';
  if (options.resolution === '1k') return '1K';
  const width = Math.max(1, options.width ?? 1024);
  const height = Math.max(1, options.height ?? 1024);
  const area = width * height;
  const longEdge = Math.max(width, height);
  if (area > 5_500_000 || longEdge >= 3840) return '4K';
  if (area > 1_900_000 || longEdge >= 2048) return '2K';
  return '1K';
}

/** Resolution is supported by Gemini 3 image models and the relay's Nano Banana aliases. */
export function geminiImageConfig(options: GenerateOptions): { aspectRatio: string; imageSize?: string } {
  const profile = geminiModelProfile(options.model);
  const sized = profile.supportedSizes.length > 1;
  return {
    aspectRatio: geminiContentAspectRatio(options.width, options.height, profile.supportedRatios, options.aspectRatio),
    ...(sized ? { imageSize: inferGeminiImageSize(options) } : {}),
  };
}

const VALID_THINKING_LEVELS = new Set<GeminiThinkingLevel>(['minimal', 'low', 'medium', 'high']);

/** Shared Gemini generateContent request payload builder for both built-in and custom Gemini channels. */
export function buildGeminiGenerateContentBody(
  options: GenerateOptions,
  defaultParts: GeminiContentPart[],
): Record<string, unknown> {
  const normalizedModel = normalizeModel(options.model);
  const isLegacyGemini20 = normalizedModel.startsWith('gemini-2.0');
  const profile = geminiModelProfile(options.model);
  const thinkingLevel = options.geminiThinkingLevel && VALID_THINKING_LEVELS.has(options.geminiThinkingLevel)
    ? options.geminiThinkingLevel
    : undefined;
  const includeThoughts = typeof options.geminiIncludeThoughts === 'boolean'
    ? options.geminiIncludeThoughts
    : undefined;
  const thinkingConfig = profile.supportsThinking && (thinkingLevel !== undefined || includeThoughts !== undefined)
    ? {
      ...(thinkingLevel ? { thinkingLevel: thinkingLevel.toUpperCase() } : {}),
      ...(includeThoughts !== undefined ? { includeThoughts } : {}),
    }
    : undefined;
  const systemText = typeof options.geminiSystemInstruction === 'string'
    ? options.geminiSystemInstruction.trim()
    : '';

  return {
    ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
    contents: options.geminiContents ?? [{ role: 'user', parts: defaultParts }],
    ...(options.geminiGoogleSearch === true && profile.supportsGoogleSearch
      ? { tools: [{ googleSearch: {} }] }
      : {}),
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      ...(!isLegacyGemini20 ? { imageConfig: geminiImageConfig(options) } : {}),
      ...(thinkingConfig ? { thinkingConfig } : {}),
      ...(options.seed !== undefined ? { seed: options.seed } : {}),
    },
  };
}

function safeHttpUri(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Extracts sanitized Google Search grounding & token usage metadata from Gemini generateContent responses. */
export function extractGeminiMetadata(payload: unknown): {
  grounding?: GeminiGroundingMetadata;
  usage?: GeminiUsageMetadata;
} {
  if (!payload || typeof payload !== 'object') return {};
  const record = Array.isArray(payload)
    ? (payload[payload.length - 1] as Record<string, unknown> | undefined) ?? {}
    : (payload as Record<string, unknown>);
  const candidates = Array.isArray(record.candidates) ? record.candidates : [];
  const firstCandidate = candidates[0] && typeof candidates[0] === 'object'
    ? (candidates[0] as Record<string, unknown>)
    : undefined;

  const rawGrounding = (firstCandidate?.groundingMetadata ?? firstCandidate?.grounding_metadata) as Record<string, unknown> | undefined;
  let grounding: GeminiGroundingMetadata | undefined;
  if (rawGrounding && typeof rawGrounding === 'object') {
    const rawQueries = rawGrounding.webSearchQueries ?? rawGrounding.web_search_queries;
    const webSearchQueries = Array.isArray(rawQueries)
      ? rawQueries.filter((q): q is string => typeof q === 'string' && Boolean(q.trim())).map(q => q.trim()).slice(0, 12)
      : [];
    const rawChunks = rawGrounding.groundingChunks ?? rawGrounding.grounding_chunks;
    const sources: GeminiGroundingSource[] = [];
    const seenUris = new Set<string>();
    if (Array.isArray(rawChunks)) {
      for (const chunk of rawChunks) {
        if (!chunk || typeof chunk !== 'object') continue;
        const web = (chunk as Record<string, unknown>).web;
        if (!web || typeof web !== 'object') continue;
        const uri = safeHttpUri((web as Record<string, unknown>).uri);
        if (!uri || seenUris.has(uri)) continue;
        seenUris.add(uri);
        const rawTitle = (web as Record<string, unknown>).title;
        const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim().slice(0, 160) : uri;
        sources.push({ title, uri });
        if (sources.length >= 12) break;
      }
    }
    if (webSearchQueries.length || sources.length) {
      grounding = { webSearchQueries, sources };
    }
  }

  const rawUsage = (record.usageMetadata ?? record.usage_metadata) as Record<string, unknown> | undefined;
  let usage: GeminiUsageMetadata | undefined;
  if (rawUsage && typeof rawUsage === 'object') {
    const num = (camel: string, snake: string): number | undefined => {
      const value = rawUsage[camel] ?? rawUsage[snake];
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
    };
    const promptTokenCount = num('promptTokenCount', 'prompt_token_count');
    const candidatesTokenCount = num('candidatesTokenCount', 'candidates_token_count');
    const thoughtsTokenCount = num('thoughtsTokenCount', 'thoughts_token_count');
    const totalTokenCount = num('totalTokenCount', 'total_token_count');
    if (
      promptTokenCount !== undefined
      || candidatesTokenCount !== undefined
      || thoughtsTokenCount !== undefined
      || totalTokenCount !== undefined
    ) {
      usage = {
        ...(promptTokenCount !== undefined ? { promptTokenCount } : {}),
        ...(candidatesTokenCount !== undefined ? { candidatesTokenCount } : {}),
        ...(thoughtsTokenCount !== undefined ? { thoughtsTokenCount } : {}),
        ...(totalTokenCount !== undefined ? { totalTokenCount } : {}),
      };
    }
  }

  return {
    ...(grounding ? { grounding } : {}),
    ...(usage ? { usage } : {}),
  };
}

function normalizeModel(name: string): string {
  return name.replace(/^models\//, '').trim().toLowerCase();
}

function validateModel(model: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(model)) throw new Error('Invalid Gemini model name');
}

function isImagenGenerationModel(model: string): boolean {
  return /^imagen-[a-z0-9.-]+-generate-\d+$/.test(model);
}

export function isGeminiImageGenerationModel(model: string): boolean {
  const normalized = normalizeModel(model);
  return normalized.startsWith('gemini-') && (
    normalized.includes('-image')
    || normalized.includes('image-generation')
    || normalized.includes('image-preview')
    || normalized.includes('nano-banana')
  );
}

function resolveImageModel(value?: string): ResolvedGeminiImageModel {
  const model = normalizeModel(value || 'imagen-3.0-generate-002');
  validateModel(model);
  if (isGeminiImageGenerationModel(model)) return { model, kind: 'gemini-content' };
  if (isImagenGenerationModel(model)) return { model, kind: 'imagen-predict' };
  throw new Error(`Unsupported Gemini image model: ${value || model}`);
}

function endpointUrl(model: string, suffix: string, baseUrl?: string | null): URL {
  const root = baseUrl || DEFAULT_BASE_URL;
  const normalizedRoot = root.endsWith('/') ? root : `${root}/`;
  return new URL(`models/${model}:${suffix}`, normalizedRoot);
}

function parseSourceImage(dataUri: string): GeminiSourceImage {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUri);
  if (!match) throw new Error('sourceImage must be a PNG, JPEG, or WebP data URI');

  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length === 0) throw new Error('sourceImage must not be empty');
  if (bytes.length > GEMINI_MAX_SOURCE_BYTES) {
    throw new Error('Gemini sourceImage must be smaller than 20MB');
  }

  return {
    mimeType: match[1] as GeminiSourceImage['mimeType'],
    data: match[2],
  };
}

function geminiRequest(credentials: ProviderCredentials): ProviderFetch {
  const proxyUrl = credentials.proxyUrl?.trim() || getGlobalOutboundProxyUrl();
  if (!proxyUrl) throw new Error('Gemini requires an HTTP proxy configuration');
  return (input, init) => fetchThroughProxy(proxyUrl, input, init);
}

async function fetchGemini(
  endpoint: URL,
  credentials: ProviderCredentials,
  body: unknown,
  signal?: AbortSignal,
  onPhase?: GenerateOptions['onPhase'],
): Promise<globalThis.Response> {
  const timeoutSeconds = imageRequestTimeoutSeconds();
  try {
    onPhase?.('generate');
    return await geminiRequest(credentials)(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': credentials.apiKey,
      },
      body: JSON.stringify(body),
      signal: combineAbortSignals(timeoutSeconds * 1_000, signal),
    });
  } catch (error) {
    if (signal?.aborted) {
      throw new Error('Gemini request was aborted');
    }
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new Error('Gemini request timed out');
    }
    throw error;
  }
}

async function generateWithContent(
  opts: GenerateOptions,
  credentials: ProviderCredentials,
  model: string,
  startedAt: number,
): Promise<GenerateResult> {
  const endpoint = endpointUrl(model, 'generateContent', credentials.baseUrl);
  const references = opts.sourceImages?.length
    ? opts.sourceImages.slice(0, 14)
    : opts.sourceImage
      ? [opts.sourceImage]
      : [];
  const sources = references.map(parseSourceImage);
  const parts: GeminiContentPart[] = [
    { text: buildPrompt(opts) },
    ...sources.map(source => ({ inlineData: source })),
  ];

  const response = await fetchGemini(
    endpoint,
    credentials,
    buildGeminiGenerateContentBody(opts, parts),
    opts.signal,
    opts.onPhase,
  );

  const payload = await response.json().catch(() => ({})) as GeminiContentResponse;
  if (!response.ok) {
    throw new Error(payload.error?.message || `Gemini request failed with HTTP ${response.status}`);
  }

  const responseParts = payload.candidates?.[0]?.content?.parts ?? [];
  const finalIndex = finalImagePartIndex(responseParts);
  const image = finalIndex < 0 ? null : partInlineImage(responseParts[finalIndex]);
  if (!image) throw new Error('Gemini returned no image data');

  const { mimeType, data } = image;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) {
    throw new Error(`Gemini returned an unsupported image type: ${mimeType}`);
  }
  const metadata = extractGeminiMetadata(payload);

  return {
    imageUrl: `data:${mimeType};base64,${data}`,
    mimeType,
    duration: Date.now() - startedAt,
    modelParts: responseParts,
    ...metadata,
  };
}

async function generateWithPredict(
  opts: GenerateOptions,
  credentials: ProviderCredentials,
  model: string,
  startedAt: number,
): Promise<GenerateResult> {
  if (opts.sourceImage) {
    throw new Error('Imagen generate models do not support image editing. Use a Gemini image model for img2img.');
  }

  const endpoint = endpointUrl(model, 'predict', credentials.baseUrl);
  const response = await fetchGemini(endpoint, credentials, {
    instances: [{ prompt: buildPrompt(opts) }],
    parameters: {
      sampleCount: 1,
      aspectRatio: imagenAspectRatio(opts.width, opts.height, opts.aspectRatio),
      outputOptions: { mimeType: 'image/png' },
      ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
    },
  }, opts.signal, opts.onPhase);

  const payload = await response.json().catch(() => ({})) as ImagenResponse;
  if (!response.ok) {
    throw new Error(payload.error?.message || `Gemini request failed with HTTP ${response.status}`);
  }

  const prediction = payload.predictions?.[0];
  if (!prediction?.bytesBase64Encoded) throw new Error('Gemini returned no image data');

  const mimeType = prediction.mimeType || 'image/png';
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) {
    throw new Error(`Gemini returned an unsupported image type: ${mimeType}`);
  }

  return {
    imageUrl: `data:${mimeType};base64,${prediction.bytesBase64Encoded}`,
    mimeType,
    duration: Date.now() - startedAt,
  };
}

export class GeminiProvider implements AIProvider {
  availableModels(): string[] {
    return [
      'gemini-3.1-flash-image-preview',
      'gemini-3-pro-image-preview',
      'gemini-2.5-flash-image',
      'gemini-2.0-flash-preview-image-generation',
      'gemini-2.0-flash-exp-image-generation',
      'imagen-4.0-ultra-generate-001',
      'imagen-4.0-generate-001',
      'imagen-4.0-fast-generate-001',
      'imagen-3.0-generate-002',
      'imagen-3.0-generate-001',
      'imagen-3.0-fast-generate-001',
    ];
  }

  getModelCapabilities(model: string): ModelCapabilities | null {
    try {
      return resolveImageModel(model).kind === 'gemini-content'
        ? GEMINI_IMAGE_CAPABILITIES
        : IMAGEN_CAPABILITIES;
    } catch {
      return null;
    }
  }

  async listModels(credentials: ProviderCredentials): Promise<string[]> {
    const discovered = await requestAvailableModels(
      'Gemini',
      modelListEndpoint(DEFAULT_BASE_URL, credentials.baseUrl),
      { 'x-goog-api-key': credentials.apiKey },
      model => {
        const id = normalizeModel(model.id);
        const methods = model.supportedGenerationMethods.map(method => method.toLowerCase());
        return (isImagenGenerationModel(id) && (methods.includes('predict') || methods.length === 0))
          || (isGeminiImageGenerationModel(id) && (methods.includes('generatecontent') || methods.length === 0));
      },
      geminiRequest(credentials),
    );
    return [...new Set([...discovered, ...this.availableModels()])].sort((left, right) => left.localeCompare(right));
  }

  async generate(opts: GenerateOptions, credentials: ProviderCredentials): Promise<GenerateResult> {
    const startedAt = Date.now();
    const resolved = resolveImageModel(opts.model);
    return resolved.kind === 'gemini-content'
      ? generateWithContent(opts, credentials, resolved.model, startedAt)
      : generateWithPredict(opts, credentials, resolved.model, startedAt);
  }
}
