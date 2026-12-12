import sharp from 'sharp';
import { AIProvider, GenerateOptions, GenerateResult, ModelCapabilities, ProviderCredentials, ProviderGenerationError } from './types';
import { applyImageStyle } from './imageStyles';
import { gptImageRequestSize } from './gptImageSize';
import { modelListEndpoint, requestAvailableModels } from './modelDiscovery';
import {
  combineAbortSignals,
  fetchThroughProxy,
  getGlobalOutboundProxyUrl,
  imageRequestTimeoutSeconds,
  isLoopbackUrl,
  outboundFetch,
  sleepWithSignal,
} from './proxyFetch';
import { buildGeminiGenerateContentBody, extractGeminiMetadata } from './gemini';
import { finalImagePartIndex } from '../imageChatHistory';
import { environment } from '../../config/environment';
import { isPreWorkNetworkError } from '../../utils/networkErrors';
import { fetchSafeRemoteBytes, isBlockedIpAddress } from '../../utils/safeRemoteUrl';
import type { GeminiContentPart } from './types';

export { imageRequestTimeoutSeconds };

import { LANGUAGE_GROUP_CAPABILITY_KEY, isCustomVideoApiProtocol, isCustomLanguageApiProtocol, type CustomApiProtocol } from './protocols';
// Preserve the existing public import path while sharing one lightweight protocol catalog.
export * from './protocols';

export function isCustomProviderName(value: string): boolean {
  return typeof value === 'string' && /^custom-[a-z0-9-]{8,64}$/.test(value.trim().toLowerCase());
}

export function parseCustomModelCapabilities(value: string | null | undefined): Record<string, ModelCapabilities> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    return Object.fromEntries(Object.entries(parsed).flatMap(([model, capability]) => {
      if (!capability || typeof capability !== 'object' || Array.isArray(capability)) return [];
      const entry = capability as Record<string, unknown>;
      const parsedCapability: ModelCapabilities = {
        textToImage: entry.textToImage === true,
        imageToImage: entry.imageToImage === true,
        strength: entry.strength === true,
        ...(typeof entry.maskEditing === 'boolean' ? { maskEditing: entry.maskEditing } : {}),
        ...(typeof entry.mask === 'boolean' ? { mask: entry.mask } : {}),
        textToVideo: entry.textToVideo === true,
        imageToVideo: entry.imageToVideo === true,
        keyframes: entry.keyframes === true,
        ...(entry.text === true ? { text: true } : {}),
        ...(entry.multimodal === true ? { multimodal: true } : {}),
        ...(typeof entry.streaming === 'boolean' ? { streaming: entry.streaming } : {}),
        ...(typeof entry.structuredOutput === 'boolean' ? { structuredOutput: entry.structuredOutput } : {}),
        ...(typeof entry.nativeWebSearch === 'boolean' ? { nativeWebSearch: entry.nativeWebSearch } : {}),
        ...(entry.maxToolCalls === null || (Number.isInteger(entry.maxToolCalls) && Number(entry.maxToolCalls) > 0 && Number(entry.maxToolCalls) <= 100) ? { maxToolCalls: entry.maxToolCalls as number | null } : {}),
      };
      return [[model, parsedCapability]];
    }));
  } catch {
    return {};
  }
}

function endpoint(baseUrl: string | null | undefined, path: string): URL {
  const trimmed = baseUrl?.trim();
  if (!trimmed) throw new Error('A Base URL is required for custom providers');
  return new URL(`${trimmed.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`);
}

function isGeminiNativeProtocol(protocol: CustomApiProtocol): boolean {
  return protocol === 'gemini' || protocol === 'google-gemini';
}

/**
 * Gemini generateContent lives on /v1beta, not the OpenAI-compatible /v1 prefix.
 * Sub2API and official Google both 404 `/v1/models/{model}:generateContent`.
 */
export function resolveGeminiNativeBaseUrl(baseUrl: string | null | undefined): string {
  const trimmed = baseUrl?.trim();
  if (!trimmed) throw new Error('A Base URL is required for custom providers');
  const url = new URL(trimmed);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Gemini Base URL must be an HTTP(S) URL without credentials');
  }
  const path = url.pathname.replace(/\/+$/, '') || '';
  if (!path || path === '/v1' || path === '/v1beta' || /\/v1$/i.test(path) || /\/v1beta$/i.test(path)) {
    url.pathname = path.replace(/\/v1$/i, '/v1beta') || '/v1beta';
  } else {
    url.pathname = `${path}/v1beta`;
  }
  url.search = '';
  url.hash = '';
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function promptWithStyle(options: GenerateOptions): string {
  return applyImageStyle(options.prompt, options.style, options.negPrompt);
}

function imageQuality(options: GenerateOptions): string | undefined {
  const model = normalizeOpenAIModelName(options.model);
  if (model === 'dall-e-2') return undefined;
  if (shouldRequestGrokBase64Image(model)) return options.qualityOverride ? options.quality : undefined;
  const quality = typeof options.quality === 'string' ? options.quality.trim().toLowerCase() : undefined;
  if (isGptImageModel(model)) {
    // gpt-image accepts the full enum (auto/low/medium/high, plus xhigh/max on 2.5).
    // The legacy OpenAI names survive only as aliases: standard/hd are not valid values.
    if (!quality) return undefined;
    if (quality === 'hd') return 'high';
    if (quality === 'standard') return 'medium';
    return quality;
  }
  if (model === 'dall-e-3') return quality === 'high' || quality === 'hd' ? 'hd' : 'standard';
  // Explicit administrator-approved tokens must survive custom model aliases.
  if (options.qualityPassthrough) return quality;
  // 未知兼容模型沿用原来的两档约定，避免把新枚举直接传给旧接口。
  if (quality === 'high') return 'hd';
  if (quality === 'low' || quality === 'medium') return 'standard';
  return quality;
}

/** Strips optional vendor namespace prefixes (e.g. `openai/gpt-image-2` -> `gpt-image-2`). */
function normalizeOpenAIModelName(model: string | undefined): string {
  const normalized = (model || '').trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf('/');
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

const CODEX_IMAGE_MODEL_PATTERN = /^(?:(?:plus|team|pro)-)?codex-gpt-image-2$/;

export function isCodexImageModel(model: string | undefined): boolean {
  return CODEX_IMAGE_MODEL_PATTERN.test(normalizeOpenAIModelName(model));
}

export function isGifCapableImageModel(model: string | undefined): boolean {
  return /^gpt-image-2\.6(?:-|$)/.test(normalizeOpenAIModelName(model));
}

/** gpt-image-1 / 1.5 / 2 / 2.5 / 2.6 / codex-gpt-image-2 / chatgpt-image-latest (including prefixed aliases) share the OpenAI Images contract. */
export function isGptImageModel(model: string | undefined): boolean {
  const normalized = normalizeOpenAIModelName(model);
  return /^gpt-image(?:-|$)/.test(normalized) || normalized === 'chatgpt-image-latest' || CODEX_IMAGE_MODEL_PATTERN.test(normalized);
}

/** gpt-image-2.5 and 2.6+ (including flare/sunburst variants) accept the extended quality enum. */
function supportsExtendedGptImageQuality(model: string | undefined): boolean {
  return /^gpt-image-2\.[5-9](?:-|$)/.test(normalizeOpenAIModelName(model));
}

const GPT_IMAGE_QUALITIES = ['auto', 'low', 'medium', 'high'];
const GPT_IMAGE_EXTENDED_QUALITIES = [...GPT_IMAGE_QUALITIES, 'xhigh', 'max'];
/** Legacy OpenAI names we map locally, so they never reach the upstream as-is. */
const LEGACY_QUALITY_ALIASES = ['standard', 'hd'];
const OUTPUT_FORMATS = ['png', 'jpeg', 'webp', 'gif'];
const IMAGE_BACKGROUNDS = ['auto', 'opaque', 'transparent'];
const IMAGE_INPUT_FIDELITIES = ['low', 'high'];
const IMAGE_MODERATIONS = ['auto', 'low'];

/** Size is either `auto` or `widthxheight`; anything else is rejected upstream with a 400. */
const IMAGE_SIZE_PATTERN = /^\d{1,5}x\d{1,5}$/;
const MAX_GPT_IMAGE_PROMPT_LENGTH = 32_000;

/**
 * Rejects the parameters the upstream would answer with a 400 (or silently ignore),
 * before any billable request is sent. Non-gpt-image models keep their own conventions.
 */
export async function validateGptImageOptions(options: GenerateOptions): Promise<void> {
  if (!isGptImageModel(options.model)) return;

  const prompt = typeof options.prompt === 'string' ? options.prompt.trim() : '';
  if (!prompt) throw new Error('提示词不能为空');
  if (prompt.length > MAX_GPT_IMAGE_PROMPT_LENGTH) {
    throw new Error(`提示词不能超过 ${MAX_GPT_IMAGE_PROMPT_LENGTH} 个字符`);
  }

  const size = rawImageSize(options);
  if (size !== 'auto' && !IMAGE_SIZE_PATTERN.test(size)) {
    throw new Error(`尺寸格式不合法（${size}），必须是 auto 或 宽x高`);
  }

  const quality = typeof options.quality === 'string' ? options.quality.trim().toLowerCase() : undefined;
  if (quality !== undefined) {
    const supported = supportsExtendedGptImageQuality(options.model) ? GPT_IMAGE_EXTENDED_QUALITIES : GPT_IMAGE_QUALITIES;
    const allowed = [...supported, ...LEGACY_QUALITY_ALIASES];
    if (!allowed.includes(quality)) {
      // Distinguishable from "参数本身非法": the token is valid, this model just cannot send it.
      throw new Error(`模型 ${options.model} 不支持画质 ${quality}（可用：${supported.join('、')}）`);
    }
  }

  if (options.outputFormat !== undefined && !OUTPUT_FORMATS.includes(options.outputFormat)) {
    throw new Error('outputFormat 只能是 png、jpeg、webp 或 gif');
  }
  if (options.outputFormat === 'gif' && !isGifCapableImageModel(options.model)) {
    throw new Error(`模型 ${options.model} 不支持 GIF 动图输出（仅 gpt-image-2.6 系列支持）`);
  }
  if (options.frameCount !== undefined) {
    if (options.outputFormat !== 'gif') {
      throw new Error('frameCount 仅在 outputFormat 为 gif 时可用');
    }
    if (!Number.isInteger(options.frameCount) || options.frameCount < 1 || options.frameCount > 120) {
      throw new Error('frameCount 必须是 1 到 120 之间的整数');
    }
  }
  if (options.frameDurationMs !== undefined) {
    if (options.outputFormat !== 'gif') {
      throw new Error('frameDurationMs 仅在 outputFormat 为 gif 时可用');
    }
    if (!Number.isInteger(options.frameDurationMs) || options.frameDurationMs < 10 || options.frameDurationMs > 10_000) {
      throw new Error('frameDurationMs 必须是 10 到 10000 之间的整数');
    }
  }
  if (options.background !== undefined && !IMAGE_BACKGROUNDS.includes(options.background)) {
    throw new Error('background 只能是 auto、opaque 或 transparent');
  }
  if (options.background === 'transparent' && options.outputFormat === 'jpeg') {
    throw new Error('透明背景仅支持 PNG 或 WebP 输出格式，不支持 JPEG');
  }
  if (options.inputFidelity !== undefined && !IMAGE_INPUT_FIDELITIES.includes(options.inputFidelity)) {
    throw new Error('inputFidelity 只能是 low 或 high');
  }
  if (options.moderation !== undefined && !IMAGE_MODERATIONS.includes(options.moderation)) {
    throw new Error('moderation 只能是 auto 或 low');
  }
  if (options.outputCompression !== undefined
    && (!Number.isInteger(options.outputCompression) || options.outputCompression < 0 || options.outputCompression > 100)) {
    throw new Error('outputCompression 必须是 0 到 100 之间的整数');
  }
  if (options.responseFormat !== undefined && !['b64_json', 'url'].includes(options.responseFormat)) {
    throw new Error('responseFormat 只能是 b64_json 或 url');
  }
  // seed only diversifies a batch; an out-of-range value would be rejected upstream.
  if (options.seed !== undefined && (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 2_147_483_647)) {
    throw new Error('seed 必须是 0 到 2147483647 之间的整数');
  }

  const primarySource = options.sourceImages?.[0] || options.sourceImage;
  if (options.mask && primarySource) await assertMaskMatchesSource(primarySource, options.mask);
}

/** The upstream only accepts a PNG mask that has exactly the first reference image's size. */
async function assertMaskMatchesSource(sourceImage: string, mask: string): Promise<void> {
  const [source, masked] = await Promise.all([imageDimensions(sourceImage), imageDimensions(mask)]);
  // Undecodable payloads (a compatible proxy may accept them) are left to the upstream.
  if (!source || !masked) return;
  if (source.width !== masked.width || source.height !== masked.height) {
    throw new Error(
      `蒙版尺寸（${masked.width}x${masked.height}）必须与参考图（${source.width}x${source.height}）一致`,
    );
  }
}

async function imageDimensions(dataUri: string): Promise<{ width: number; height: number } | null> {
  const match = /^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(dataUri);
  if (!match) return null;
  try {
    const buffer = Buffer.from(match[1].replace(/[\r\n]/g, ''), 'base64');
    const metadata = await sharp(buffer).metadata();
    if (!metadata.width || !metadata.height) return null;
    if (metadata.orientation && metadata.orientation > 1) {
      const oriented = await sharp(buffer).rotate().toBuffer({ resolveWithObject: true });
      return oriented.info.width && oriented.info.height
        ? { width: oriented.info.width, height: oriented.info.height }
        : null;
    }
    return { width: metadata.width, height: metadata.height };
  } catch {
    return null;
  }
}

async function normalizeOrientedSource(source: SourceImage): Promise<SourceImage> {
  if (source.mimeType === 'image/gif') return source;
  try {
    const metadata = await sharp(source.buffer).metadata();
    if (!metadata.orientation || metadata.orientation <= 1) return source;
    const pipeline = sharp(source.buffer).rotate();
    const buffer = source.mimeType === 'image/png'
      ? await pipeline.png().toBuffer()
      : source.mimeType === 'image/webp'
        ? await pipeline.webp({ quality: 95 }).toBuffer()
        : await pipeline.jpeg({ quality: 95 }).toBuffer();
    return { ...source, buffer, base64: buffer.toString('base64') };
  } catch {
    return source;
  }
}

const DRAWING_OPTION_FIELD_NAMES = {
  width: 'width',
  height: 'height',
  aspectRatio: 'aspect_ratio',
  resolution: 'resolution',
  imageSize: 'image_size',
  quality: 'quality',
  qualityOverride: 'quality_override',
  qualityPassthrough: 'quality_passthrough',
  style: 'style',
  strength: 'strength',
  steps: 'steps',
  seed: 'seed',
  background: 'background',
  outputFormat: 'output_format',
  outputCompression: 'output_compression',
  frameCount: 'frame_count',
  frameDurationMs: 'frame_duration_ms',
  inputFidelity: 'input_fidelity',
  moderation: 'moderation',
  responseFormat: 'response_format',
  maskMode: 'mask_mode',
} as const;

function allowedImageOptionsOrigins(): Set<string> {
  const configured = process.env.TUHUI_IMAGE_OPTIONS_ORIGINS?.trim();
  const rawList = configured?.split(',').map(item => item.trim()).filter(Boolean) ?? [];
  const origins = new Set<string>();
  for (const item of rawList) {
    try {
      origins.add(new URL(item).origin);
    } catch {
      origins.add(item.replace(/\/+$/, ''));
    }
  }
  return origins;
}

function drawingOptionsHeader(options: GenerateOptions, baseUrl?: string | null): Record<string, string> {
  if (!baseUrl) return {};
  let origin: string;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return {};
  }
  if (!allowedImageOptionsOrigins().has(origin)) return {};
  const values: Record<string, boolean | number | string> = {};
  const source = options as unknown as Record<string, unknown>;
  for (const [from, to] of Object.entries(DRAWING_OPTION_FIELD_NAMES)) {
    const value = source[from];
    if (
      typeof value === 'boolean'
      || (typeof value === 'number' && Number.isFinite(value))
      || (typeof value === 'string' && value.length <= 256)
    ) {
      values[to] = value;
    }
  }
  return { 'X-Tuhui-Image-Options': Buffer.from(JSON.stringify(values)).toString('base64url') };
}

/**
 * Shared by the worker and browser transport so model tuning stays identical.
 *
 * `seed` is sent to every model that accepts it, gpt-image included, but only for
 * batch diversity: this project assigns a fresh random seed per task (see
 * `resolveGenerationSeed`) so repeated prompts do not collapse into one style.
 * The upstream does not guarantee that the same seed reproduces the same image,
 * so it must never be used as a reproducibility control.
 */
export function openAIImageRequestValues(options: GenerateOptions): Record<string, string | number> {
  const quality = imageQuality(options);
  const gptImage = isGptImageModel(options.model);
  const grok = shouldRequestGrokBase64Image(options.model);
  const grokResolution = grok && options.resolution
    ? (options.resolution === '4k' ? '2k' : options.resolution)
    : undefined;
  return {
    model: options.model,
    prompt: gptImage && !options.mask ? promptWithAspectRatioConstraint(options) : promptWithStyle(options),
    n: 1,
    size: imageSize(options),
    ...(grok ? { aspect_ratio: grokAspectRatio(options) } : {}),
    ...(grokResolution ? { resolution: grokResolution } : {}),
    ...(quality ? { quality } : {}),
    // gpt-image ignores strength, and img2img strength is not a field of this endpoint.
    ...(!gptImage && options.strength !== undefined ? { strength: options.strength } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(grok ? { response_format: 'b64_json' } : {}),
    ...(gptImage ? gptImageOutputValues(options) : {}),
  };
}

function gptImageOutputValues(options: GenerateOptions): Record<string, string | number> {
  const compressionApplies = options.outputFormat === 'jpeg' || options.outputFormat === 'webp';
  const gifApplies = options.outputFormat === 'gif';
  const isEdit = Boolean(options.sourceImage || options.sourceImages?.length);
  return {
    ...(options.outputFormat ? { output_format: options.outputFormat } : {}),
    ...(compressionApplies && options.outputCompression !== undefined ? { output_compression: options.outputCompression } : {}),
    ...(gifApplies && options.frameCount !== undefined ? { frame_count: options.frameCount } : {}),
    ...(gifApplies && options.frameDurationMs !== undefined ? { frame_duration_ms: options.frameDurationMs } : {}),
    ...(options.background ? { background: options.background } : {}),
    ...(isEdit && options.inputFidelity ? { input_fidelity: options.inputFidelity } : {}),
    ...(options.moderation ? { moderation: options.moderation } : {}),
    ...(options.responseFormat ? { response_format: options.responseFormat } : {}),
  };
}

function rawImageSize(options: GenerateOptions): string {
  return `${options.width || 1024}x${options.height || 1024}`;
}

/** Legacy three-size normalization kept for existing callers. */
export function normalizeGptImageSize(width?: number, height?: number): '1024x1024' | '1536x1024' | '1024x1536' {
  const w = width || 1024;
  const h = height || 1024;
  if (w > h) return '1536x1024';
  if (h > w) return '1024x1536';
  return '1024x1024';
}

function normalizeDallE2Size(width?: number, height?: number): '256x256' | '512x512' | '1024x1024' {
  const requested = `${width || 1024}:${height || 1024}`;
  if (requested === '256:256') return '256x256';
  if (requested === '512:512') return '512x512';
  return '1024x1024';
}

function normalizeDallE3Size(width?: number, height?: number): '1024x1024' | '1792x1024' | '1024x1792' {
  const w = width || 1024;
  const h = height || 1024;
  if (w > h) return '1792x1024';
  if (h > w) return '1024x1792';
  return '1024x1024';
}

function imageSize(options: GenerateOptions): string {
  if (isGptImageModel(options.model)) {
    return gptImageRequestSize(options);
  }
  const normalized = normalizeOpenAIModelName(options.model);
  if (normalized === 'dall-e-2') return normalizeDallE2Size(options.width, options.height);
  if (normalized === 'dall-e-3') return normalizeDallE3Size(options.width, options.height);
  return rawImageSize(options);
}

const CHAT_STANDARD_ASPECT_RATIOS = [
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
] as const;

const GROK_NATIVE_ASPECT_RATIOS = [
  ['1:1', 1],
  ['4:3', 4 / 3],
  ['3:4', 3 / 4],
  ['3:2', 3 / 2],
  ['2:3', 2 / 3],
  ['16:9', 16 / 9],
  ['9:16', 9 / 16],
] as const;

type CustomGrokAspectRatio = (typeof GROK_NATIVE_ASPECT_RATIOS)[number][0];

function greatestCommonDivisor(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x || 1;
}

function requestedAspectRatio(options: GenerateOptions): string | null {
  const explicit = options.aspectRatio?.trim();
  if (explicit && /^\d{1,4}:\d{1,4}$/.test(explicit)) return explicit;
  const { width, height } = options;
  if (
    typeof width !== 'number'
    || typeof height !== 'number'
    || !Number.isFinite(width)
    || !Number.isFinite(height)
    || width <= 0
    || height <= 0
  ) {
    return null;
  }
  const target = width / height;
  const closest = CHAT_STANDARD_ASPECT_RATIOS.reduce((best, item) => (
    Math.abs(Math.log(target / item[1])) < Math.abs(Math.log(target / best[1])) ? item : best
  ));
  if (Math.abs(target - closest[1]) / Math.max(target, closest[1]) <= 0.02) {
    return closest[0];
  }
  const roundedW = Math.max(1, Math.round(width));
  const roundedH = Math.max(1, Math.round(height));
  const divisor = greatestCommonDivisor(roundedW, roundedH);
  return `${roundedW / divisor}:${roundedH / divisor}`;
}

function isDigitChar(char: string | undefined): boolean {
  return char !== undefined && ((char >= '0' && char <= '9') || (char >= '０' && char <= '９'));
}

function containsStandaloneRatioToken(text: string, token: string): boolean {
  if (!token) return false;
  let index = text.indexOf(token);
  while (index !== -1) {
    const before = index > 0 ? text[index - 1] : undefined;
    const after = index + token.length < text.length ? text[index + token.length] : undefined;
    if (!isDigitChar(before) && !isDigitChar(after)) return true;
    index = text.indexOf(token, index + 1);
  }
  return false;
}

/**
 * Reinforces the requested aspect ratio + full-bleed framing in the prompt when
 * `/v1/chat/completions` has no top-level size field or when compatible `gpt-image-*`
 * relays ignore `size` and mirror reference-image proportions.
 */
function promptWithAspectRatioConstraint(options: GenerateOptions): string {
  const base = promptWithStyle(options);
  const ratio = requestedAspectRatio(options);
  if (!ratio) return base;
  const normalized = base.toLowerCase();
  const normalizedRatio = ratio.toLowerCase();
  if (
    containsStandaloneRatioToken(normalized, normalizedRatio)
    || containsStandaloneRatioToken(normalized, normalizedRatio.replace(':', '：'))
    || containsStandaloneRatioToken(normalized, normalizedRatio.replace(':', '比'))
  ) {
    return base;
  }
  const suffix = `\nAspect ratio: ${ratio}, full-bleed edge-to-edge composition with no borders or margins.`;
  if (isGptImageModel(options.model) && base.length + suffix.length > MAX_GPT_IMAGE_PROMPT_LENGTH) {
    return base;
  }
  return `${base}${suffix}`;
}

/** Grok 成功时默认回 xAI 外链；本机常连不上，必须要 base64 才能落盘。 */
function shouldRequestGrokBase64Image(model: string | undefined): boolean {
  const normalized = normalizeOpenAIModelName(model);
  return /^grok-(?:imagine-image|\d+(?:\.\d+)?-image)(?:-|$)/.test(normalized);
}

function grokAspectRatio(options: GenerateOptions): CustomGrokAspectRatio {
  const explicit = options.aspectRatio?.trim();
  if (explicit) {
    const exact = GROK_NATIVE_ASPECT_RATIOS.find(([ratio]) => ratio === explicit);
    if (exact) return exact[0];
    const parsed = /^(\d{1,4}):(\d{1,4})$/.exec(explicit);
    if (parsed) {
      const w = Number(parsed[1]);
      const h = Number(parsed[2]);
      if (w > 0 && h > 0) {
        const target = w / h;
        return GROK_NATIVE_ASPECT_RATIOS.reduce((best, item) => (
          Math.abs(Math.log(target / item[1])) < Math.abs(Math.log(target / best[1])) ? item : best
        ))[0];
      }
    }
  }
  const width = Math.max(1, options.width || 1024);
  const height = Math.max(1, options.height || 1024);
  const target = width / height;
  return GROK_NATIVE_ASPECT_RATIOS.reduce((best, item) => (
    Math.abs(Math.log(target / item[1])) < Math.abs(Math.log(target / best[1])) ? item : best
  ))[0];
}

interface SourceImage {
  buffer: Buffer;
  mimeType: string;
  extension: string;
  base64: string;
}

function readSourceImage(sourceImage: string): SourceImage {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(sourceImage);
  if (!match) throw new Error('sourceImage must be a PNG, JPEG, WebP, or GIF data URI');
  const base64 = match[2].replace(/[\r\n]/g, '');
  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length) throw new Error('sourceImage must not be empty');
  const mimeType = match[1].toLowerCase();
  return {
    buffer,
    mimeType,
    extension: mimeType === 'image/png'
      ? 'png'
      : mimeType === 'image/webp'
        ? 'webp'
        : mimeType === 'image/gif'
          ? 'gif'
          : 'jpg',
    base64,
  };
}

function parseUpstreamOpenAIError(payload: string): {
  code: string | null;
  type: string | null;
  message: string | null;
} {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { code: null, type: null, message: null };
    }
    const root = parsed as Record<string, unknown>;
    const detail = root.detail && typeof root.detail === 'object' && !Array.isArray(root.detail)
      ? root.detail as Record<string, unknown>
      : null;
    const err = root.error && typeof root.error === 'object' && !Array.isArray(root.error)
      ? root.error as Record<string, unknown>
      : detail?.error && typeof detail.error === 'object' && !Array.isArray(detail.error)
        ? detail.error as Record<string, unknown>
        : detail ?? root;
    const rawCode = err.code ?? root.failure_code ?? root.error_code;
    const code = typeof rawCode === 'string' && rawCode.trim() ? rawCode.trim().toLowerCase() : null;
    const rawType = err.type ?? root.error_type;
    const type = typeof rawType === 'string' && rawType.trim() ? rawType.trim().toLowerCase() : null;
    const rawMessage = err.message ?? (typeof root.error === 'string' ? root.error : undefined) ?? (typeof detail?.error === 'string' ? detail.error : undefined);
    const message = typeof rawMessage === 'string' && rawMessage.trim() ? rawMessage.trim() : null;
    return { code, type, message };
  } catch {
    return { code: null, type: null, message: null };
  }
}

async function requestJson(
  url: URL,
  init: RequestInit,
  proxyUrl?: string | null,
  onPhase?: GenerateOptions['onPhase'],
  externalSignal?: AbortSignal,
): Promise<unknown> {
  // Only rejections issued before the upstream starts work are retried. A timeout or a
  // gateway error may already have produced (and billed) an image, so it is never resent.
  const rejectedBeforeWork = new Set([429, 503]);
  const timeoutSeconds = imageRequestTimeoutSeconds();
  let lastError: Error | undefined;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    if (externalSignal?.aborted) {
      throw new ProviderGenerationError('生图任务已取消或失去执行锁', { error_type: 'aborted', retryable: false });
    }
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutSeconds * 1_000);
    try {
      onPhase?.('generate');
      const response = await outboundFetch(url, { ...init, signal: controller.signal }, proxyUrl);
      const contentType = response.headers.get('content-type')?.toLowerCase() || '';
      const responseBytes = Buffer.from(await response.arrayBuffer());
      const payload = /^image\/(?:png|jpeg|webp|gif)/i.test(contentType)
        ? ''
        : responseBytes.toString('utf8');
      if (!response.ok) {
        const structured = parseUpstreamOpenAIError(payload);
        const compact = payload.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
        const noAccounts = structured.code === 'no_available_account'
          || /no_available_account|no available compatible accounts/i.test(compact);
        const billingFailure = response.status === 402
          || structured.code === 'insufficient_quota'
          || structured.code === 'image_quota_exhausted'
          || structured.code === 'quota_exhausted'
          || structured.type === 'insufficient_quota'
          || /insufficient_quota|image_quota_exhausted|billing|quota exceeded|credit|balance|计费|余额不足|配额/i.test(compact);
        const message = noAccounts
          ? '绘图上游账号池繁忙，暂无可用兼容账号'
          : response.status === 504 || response.status === 524
            ? '绘图上游响应超时'
            : response.status === 401 || response.status === 403
              ? `绘图上游鉴权失败（HTTP ${response.status}）${compact ? `：${compact}` : ''}`
              : billingFailure
                ? `绘图上游计费或额度异常（HTTP ${response.status}）${compact ? `：${compact}` : ''}`
                : response.status === 400 || response.status === 422
                  ? `绘图上游拒绝请求参数或内容（HTTP ${response.status}）${compact ? `：${compact}` : ''}`
                  : response.status === 429
                    ? `绘图上游触发限流（HTTP 429）${compact ? `：${compact}` : ''}`
                    : `绘图上游暂时不可用（HTTP ${response.status}）${compact ? `：${compact}` : ''}`;
        const retryable = !billingFailure && (noAccounts || rejectedBeforeWork.has(response.status));
        const maxAttempts = noAccounts ? 4 : 3;
        lastError = new ProviderGenerationError(message, {
          status_code: response.status,
          retryable,
          ...(structured.code ? { upstream_error_code: structured.code } : {}),
          ...(structured.type ? { error_type: structured.type } : {}),
          ...(structured.message ? { message: structured.message.slice(0, 500) } : {}),
        });
        if (retryable && attempt < maxAttempts) {
          const retryAfterHeader = Number(response.headers.get('retry-after'));
          const retryAfterMs = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
            ? Math.min(30_000, Math.round(retryAfterHeader * 1_000))
            : null;
          const backoffMs = retryAfterMs ?? (noAccounts
            ? (attempt === 1 ? 6_000 : attempt === 2 ? 15_000 : 25_000)
            : (attempt === 1 ? 5_000 : 12_000));
          await sleepWithSignal(backoffMs, externalSignal);
          continue;
        }
        throw lastError;
      }
      if (/^image\/(?:png|jpeg|webp|gif)/i.test(contentType) && responseBytes.length > 0) {
        return {
          data: [{
            b64_json: responseBytes.toString('base64'),
            mime_type: contentType.split(';')[0],
          }],
        };
      }
      try {
        return JSON.parse(payload) as unknown;
      } catch {
        const events = payload.split(/\r?\n/)
          .map(line => line.trim())
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trim())
          .filter(line => line && line !== '[DONE]');
        const parsedEvents: unknown[] = [];
        for (const event of events) {
          try { parsedEvents.push(JSON.parse(event) as unknown); } catch { /* ignore malformed event */ }
        }
        if (parsedEvents.length > 0) return parsedEvents.length === 1 ? parsedEvents[0] : parsedEvents;
        throw new Error(`绘图上游返回了无法识别的响应格式（${contentType || 'unknown'}）`);
      }
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new ProviderGenerationError('生图任务已取消或失去执行锁', { error_type: 'aborted', retryable: false });
      }
      if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
        throw new ProviderGenerationError(`绘图上游请求超过 ${timeoutSeconds} 秒`, { error_type: 'timeout', retryable: false });
      }
      if (isPreWorkNetworkError(error)) {
        // The request never reached the upstream, so the queue may safely try again.
        throw new ProviderGenerationError('绘图上游连接超时', { error_type: 'connect_timeout', retryable: true });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }
  throw lastError || new Error('绘图上游请求失败');
}

function resultFromImageUrl(value: unknown, startedAt: number): GenerateResult | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const imageUrl = value.trim();
  const dataUri = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(imageUrl);
  if (dataUri) {
    return {
      imageUrl: `data:${dataUri[1].toLowerCase()};base64,${dataUri[2].replace(/[\r\n]/g, '')}`,
      mimeType: dataUri[1].toLowerCase(),
      duration: Date.now() - startedAt,
    };
  }
  try {
    const url = new URL(imageUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return { imageUrl: url.toString(), duration: Date.now() - startedAt };
  } catch {
    return null;
  }
}

/** The requested output format is the only mime hint when the upstream omits one. */
function mimeTypeForOutputFormat(format: GenerateOptions['outputFormat']): string {
  if (format === 'gif') return 'image/gif';
  if (format === 'jpeg') return 'image/jpeg';
  if (format === 'webp') return 'image/webp';
  return 'image/png';
}

function sniffMagicMimeType(decoded: Buffer): string | null {
  if (decoded.length >= 6) {
    const header = decoded.subarray(0, 6).toString('ascii');
    if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif';
  }
  return null;
}

function resultFromBase64(value: unknown, mimeType: unknown, startedAt: number, fallbackMimeType = 'image/png'): GenerateResult | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const compact = value.replace(/[\r\n]/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) return null;
  const decoded = Buffer.from(compact, 'base64');
  if (!decoded.length || decoded.toString('base64').replace(/=+$/, '') !== compact.replace(/=+$/, '')) return null;
  const resolvedMimeType = typeof mimeType === 'string' && /^image\/(?:png|jpeg|webp|gif)$/i.test(mimeType)
    ? mimeType.toLowerCase()
    : (sniffMagicMimeType(decoded) || fallbackMimeType);
  return {
    imageUrl: `data:${resolvedMimeType};base64,${value.replace(/[\r\n]/g, '')}`,
    mimeType: resolvedMimeType,
    duration: Date.now() - startedAt,
  };
}

function isConnectTimeout(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; errors?: unknown; cause?: unknown };
  const code = typeof record.code === 'string' ? record.code : '';
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ENETUNREACH') return true;
  if (Array.isArray(record.errors) && record.errors.some(isConnectTimeout)) return true;
  return Boolean(record.cause && record.cause !== error && isConnectTimeout(record.cause));
}

function resultFromImageObject(
  value: unknown,
  startedAt: number,
  preferBase64 = false,
  fallbackMimeType = 'image/png',
): GenerateResult | null {
  if (typeof value === 'string') return resultFromImageUrl(value, startedAt);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const isResponsesImageCall = record.type === 'image_generation_call' || /^response\.image_generation_call\./.test(String(record.type || ''));
  const fromBase64 = resultFromBase64(
    record.b64_json ?? record.b64 ?? record.base64 ?? (isResponsesImageCall ? record.result : undefined),
    record.mime_type ?? record.mimeType ?? (typeof record.output_format === 'string' ? `image/${record.output_format === 'jpg' ? 'jpeg' : record.output_format}` : undefined),
    startedAt,
    fallbackMimeType,
  );
  const fromUrl = resultFromImageUrl(record.url, startedAt);
  const direct = preferBase64 ? (fromBase64 || fromUrl) : (fromUrl || fromBase64);
  if (direct) return direct;

  for (const field of ['image_url', 'inlineData', 'inline_data']) {
    const nested = record[field];
    if (typeof nested === 'string') {
      const result = resultFromImageUrl(nested, startedAt);
      if (result) return result;
      continue;
    }
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const nestedRecord = nested as Record<string, unknown>;
      const nestedBase64 = resultFromBase64(
        nestedRecord.data ?? nestedRecord.b64_json ?? nestedRecord.b64 ?? nestedRecord.base64,
        nestedRecord.mimeType ?? nestedRecord.mime_type,
        startedAt,
        fallbackMimeType,
      );
      const nestedUrl = resultFromImageUrl(nestedRecord.url, startedAt);
      const result = preferBase64 ? (nestedBase64 || nestedUrl) : (nestedUrl || nestedBase64);
      if (result) return result;
    }
  }
  return null;
}

function resultFromText(value: unknown, startedAt: number): GenerateResult | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const dataUri = value.match(/data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+/i)?.[0];
  if (dataUri) return resultFromImageUrl(dataUri, startedAt);

  const markupUrl = value.match(/!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/i)?.[1]
    || value.match(/<img\s+[^>]*src=["'](https?:\/\/[^"']+)["']/i)?.[1];
  if (markupUrl) return resultFromImageUrl(markupUrl, startedAt);

  const trimmed = value.trim();
  const exactUrl = /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : null;
  if (exactUrl) return resultFromImageUrl(exactUrl, startedAt);

  const likelyImageUrl = value.match(/https?:\/\/[^\s<>"')\]]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s<>"')\]]*)?/i)?.[0];
  return resultFromImageUrl(likelyImageUrl, startedAt);
}

function openAIImageResult(
  payload: unknown,
  startedAt: number,
  preferBase64 = false,
  fallbackMimeType = 'image/png',
): GenerateResult {
  if (Array.isArray(payload)) {
    for (const event of payload) {
      try { return openAIImageResult(event, startedAt, preferBase64, fallbackMimeType); } catch { /* inspect remaining events */ }
    }
    throw new Error('Custom provider returned no image data');
  }
  if (!payload || typeof payload !== 'object') throw new Error('Custom provider returned no image data');
  const body = payload as Record<string, unknown>;
  const candidates: unknown[] = [
    ...(Array.isArray(body.data) ? body.data : []),
    ...(Array.isArray(body.images) ? body.images : []),
    ...(Array.isArray(body.output) ? body.output : []),
  ];
  // A single object under `data` is as common as an array.
  if (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) candidates.push(body.data);
  // Streaming events carry the image on the event itself: {type:'image_edit.completed', b64_json}.
  const eventType = typeof body.type === 'string' ? body.type : '';
  const isImageEvent = /^(?:response\.)?image_(?:generation|edit)(?:_call)?\.completed$/.test(eventType);
  const isImageStreamEvent = /^(?:response\.)?image_(?:generation|edit)/.test(eventType);
  // A `*.partial_image` event is a low-quality preview, never the final result.
  const carriesImage = !isImageStreamEvent && ['b64_json', 'b64', 'base64', 'url', 'image_url'].some(field => body[field] !== undefined);
  if (isImageEvent || carriesImage) candidates.push(body);
  for (const candidate of candidates) {
    const result = resultFromImageObject(candidate, startedAt, preferBase64, fallbackMimeType);
    if (result) return result;
  }
  throw new Error('Custom provider returned no image data');
}

function rewriteProviderLoopbackUrl(imageUrl: string, baseUrl: string): string {
  try {
    const remote = new URL(imageUrl);
    const provider = new URL(baseUrl);
    // Only normalize same-host loopback providers (e.g. localhost -> 127.0.0.1);
    // never redirect a remote provider hostname onto the local machine's 127.0.0.1.
    if (!isLoopbackUrl(provider)) return imageUrl;
    if (remote.hostname !== provider.hostname) return imageUrl;
    remote.protocol = provider.protocol;
    remote.hostname = '127.0.0.1';
    remote.port = provider.port;
    return remote.toString();
  } catch {
    return imageUrl;
  }
}

function mimeTypeFromImageBytes(bytes: Buffer, contentType: string): string {
  const declared = contentType.split(';')[0].trim().toLowerCase();
  if (declared === 'image/jpg') return 'image/jpeg';
  if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(declared)) return declared;
  if (bytes.length >= 6) {
    const header = bytes.subarray(0, 6).toString('ascii');
    if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif';
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') {
    return 'image/webp';
  }
  return 'image/jpeg';
}

function isNonPublicHttpUrl(rawUrl?: string | null): boolean {
  if (!rawUrl?.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (isLoopbackUrl(parsed)) return true;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) return true;
    return isBlockedIpAddress(host);
  } catch {
    return false;
  }
}

function shouldHydrateTrustedProviderUrl(imageUrl: string, baseUrl?: string | null): boolean {
  if (!baseUrl?.trim() || imageUrl.startsWith('data:')) return false;
  if (!isNonPublicHttpUrl(baseUrl) && !isNonPublicHttpUrl(imageUrl)) return false;
  try {
    const remote = new URL(rewriteProviderLoopbackUrl(imageUrl, baseUrl));
    const provider = new URL(rewriteProviderLoopbackUrl(baseUrl, baseUrl));
    return remote.origin === provider.origin;
  } catch {
    return false;
  }
}

/** Grok 常回 xAI 外链，本地/容器部署的 ChatGPT2API 也可能回同源内网/回环 URL；必须在自定义渠道内转成 data URI。 */
async function hydrateGrokImageResult(
  result: GenerateResult,
  credentials: ProviderCredentials,
  startedAt: number,
  signal?: AbortSignal,
): Promise<GenerateResult> {
  if (result.imageUrl.startsWith('data:')) return result;

  let remote: URL;
  try {
    remote = new URL(result.imageUrl);
  } catch {
    throw new Error('Grok 上游返回了无法识别的图片地址');
  }
  if (!['http:', 'https:'].includes(remote.protocol) || remote.username || remote.password) {
    throw new Error('Grok 上游返回了不允许的图片地址');
  }

  const fetchUrl = credentials.baseUrl
    ? rewriteProviderLoopbackUrl(result.imageUrl, credentials.baseUrl)
    : result.imageUrl;

  let trustedOrigin: string | undefined;
  if (credentials.baseUrl) {
    try {
      const providerUrl = new URL(credentials.baseUrl);
      trustedOrigin = fetchUrl !== result.imageUrl
        ? new URL(fetchUrl).origin
        : providerUrl.origin;
    } catch {
      trustedOrigin = undefined;
    }
  }

  const proxyUrl = credentials.proxyUrl?.trim();
  const hasOutboundProxy = Boolean(proxyUrl || getGlobalOutboundProxyUrl());
  try {
    const { response, bytes } = await fetchSafeRemoteBytes(fetchUrl, {
      headers: {
        Accept: 'image/png,image/jpeg,image/webp,image/gif,application/octet-stream',
      },
      signal: combineAbortSignals(20_000, signal),
      maxRedirects: 3,
      maxBytes: environment.maxImageBytes,
      tooLargeMessage: 'Grok 上游返回的图片体积超过限制',
      unsafeUrlMessage: 'Grok 上游返回了不允许的图片地址',
      allowTrustedOrigin: trustedOrigin,
      authHeaderForTrustedOrigin: credentials.apiKey ? `Bearer ${credentials.apiKey}` : undefined,
      skipDnsLookup: hasOutboundProxy,
      fetcher: (url, init) => (proxyUrl ? fetchThroughProxy(proxyUrl, url, init) : outboundFetch(url, init)),
    });
    if (!response.ok) {
      throw new Error(`Grok 图片下载失败（HTTP ${response.status}）`);
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() || '';
    if (contentType.includes('application/json')) {
      const payload = JSON.parse(bytes.toString('utf8')) as unknown;
      const nested = openAIImageResult(payload, startedAt, true);
      if (nested.imageUrl.startsWith('data:')) return nested;
      throw new Error('Grok 上游外链未返回图片数据');
    }
    const mimeType = mimeTypeFromImageBytes(bytes, contentType);
    const materialized = resultFromBase64(bytes.toString('base64'), mimeType, startedAt);
    if (!materialized) throw new Error('Grok 上游外链未返回可识别的图片数据');
    return materialized;
  } catch (error) {
    if ((error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) || isConnectTimeout(error)) {
      throw new Error(
        `Grok 图片外链无法下载（${remote.hostname}）。上游已出图，但服务器访问不了 xAI CDN。请在该渠道配置 HTTP/SOCKS5 代理后重试`,
      );
    }
    throw error;
  }
}

function openAIChatImageResult(payload: unknown, startedAt: number): GenerateResult {
  if (Array.isArray(payload)) {
    for (const event of payload) {
      try { return openAIChatImageResult(event, startedAt); } catch { /* inspect remaining events */ }
    }
    throw new Error('Custom provider returned no image data in chat completions');
  }
  const choices = (payload as { choices?: unknown })?.choices;
  if (!Array.isArray(choices)) throw new Error('Custom provider returned an invalid chat completions response');

  for (const choice of choices) {
    if (!choice || typeof choice !== 'object' || Array.isArray(choice)) continue;
    const message = (choice as { message?: unknown }).message;
    if (!message || typeof message !== 'object' || Array.isArray(message)) continue;
    const record = message as Record<string, unknown>;

    if (Array.isArray(record.images)) {
      for (const image of record.images) {
        const result = resultFromImageObject(image, startedAt);
        if (result) return result;
      }
    }

    if (Array.isArray(record.content)) {
      for (const part of record.content) {
        const result = resultFromImageObject(part, startedAt)
          || resultFromText(
            part && typeof part === 'object' && !Array.isArray(part)
              ? (part as Record<string, unknown>).text
              : part,
            startedAt,
          );
        if (result) return result;
      }
    } else {
      const result = resultFromText(record.content, startedAt);
      if (result) return result;
    }
  }
  throw new Error('Custom provider returned no image data in chat completions');
}

function geminiImageResult(payload: unknown, startedAt: number): GenerateResult {
  if (Array.isArray(payload)) {
    const parts = payload.flatMap(event => {
      const value = (event as { candidates?: Array<{ content?: { parts?: unknown } }> })?.candidates?.[0]?.content?.parts;
      return Array.isArray(value) ? value : [];
    });
    const metadata = extractGeminiMetadata(payload);
    const result = geminiImageResult({ candidates: [{ content: { parts } }] }, startedAt);
    return { ...result, ...metadata };
  }
  const candidates = (payload as { candidates?: unknown })?.candidates;
  if (!Array.isArray(candidates)) throw new Error('Custom Gemini provider returned an invalid generateContent response');
  const metadata = extractGeminiMetadata(payload);
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const content = (candidate as { content?: unknown }).content;
    if (!content || typeof content !== 'object' || Array.isArray(content)) continue;
    const parts = (content as { parts?: unknown }).parts;
    if (!Array.isArray(parts)) continue;
    const index = finalImagePartIndex(parts as GeminiContentPart[]);
    const result = index >= 0 ? resultFromImageObject(parts[index], startedAt) : null;
    if (result) return { ...result, modelParts: parts as GeminiContentPart[], ...metadata };
  }
  throw new Error('Custom Gemini provider returned no image data');
}

/** An administrator-configured image provider using a selected HTTP API protocol. */
export class CustomOpenAICompatibleProvider implements AIProvider {
  constructor(
    private readonly capabilities: Record<string, ModelCapabilities>,
    private readonly apiProtocol: CustomApiProtocol = 'openai-images',
  ) {}

  availableModels(): string[] {
    return Object.keys(this.capabilities).filter(model => model !== LANGUAGE_GROUP_CAPABILITY_KEY);
  }

  getModelCapabilities(model: string): ModelCapabilities | null {
    return this.capabilities[model] || null;
  }

  async listModels(credentials: ProviderCredentials): Promise<string[]> {
    const geminiNative = isGeminiNativeProtocol(this.apiProtocol);
    const skipImageFilter = isCustomVideoApiProtocol(this.apiProtocol)
      || isCustomLanguageApiProtocol(this.apiProtocol);
    const headers: Record<string, string> = this.apiProtocol === 'anthropic-messages'
      ? { 'x-api-key': credentials.apiKey, 'anthropic-version': '2023-06-01' }
      : geminiNative
        ? { 'x-goog-api-key': credentials.apiKey }
        : { Authorization: `Bearer ${credentials.apiKey}` };
    const listBaseUrl = geminiNative
      ? resolveGeminiNativeBaseUrl(credentials.baseUrl)
      : credentials.baseUrl;
    return requestAvailableModels(
      'Custom provider',
      modelListEndpoint('', listBaseUrl),
      headers,
      model => skipImageFilter
        ? true
        : !geminiNative
          || model.supportedGenerationMethods.length === 0
          || model.supportedGenerationMethods.some(method => method.toLowerCase() === 'generatecontent'),
      (input, init) => outboundFetch(input, init, credentials.proxyUrl),
    );
  }

  async generate(options: GenerateOptions, credentials: ProviderCredentials): Promise<GenerateResult> {
    if (isCustomLanguageApiProtocol(this.apiProtocol)) {
      throw new Error(`The ${this.apiProtocol} protocol supports language models only`);
    }
    if (isCustomVideoApiProtocol(this.apiProtocol)) {
      throw new Error(`The ${this.apiProtocol} protocol supports video generation only`);
    }
    if (this.apiProtocol === 'openai-chat') return this.generateWithOpenAIChat(options, credentials);
    if (this.apiProtocol === 'gemini') return this.generateWithGemini(options, credentials);
    return this.generateWithOpenAIImages(options, credentials);
  }

  private async generateWithOpenAIImages(
    options: GenerateOptions,
    credentials: ProviderCredentials,
  ): Promise<GenerateResult> {
    // Reject impossible parameters locally: the upstream answers them with a 400 after
    // the request has already been queued and possibly billed.
    await validateGptImageOptions(options);
    const startedAt = Date.now();
    const common = openAIImageRequestValues(options);
    if (common.response_format === 'url' && isNonPublicHttpUrl(credentials.baseUrl)) {
      common.response_format = 'b64_json';
    }
    const headers = {
      ...drawingOptionsHeader(options, credentials.baseUrl),
      Authorization: `Bearer ${credentials.apiKey}`,
      Accept: 'application/json',
      ...(options.jobId ? { 'Idempotency-Key': options.jobId } : {}),
    };
    const referenceList = options.sourceImages?.length
      ? options.sourceImages
      : options.sourceImage
        ? [options.sourceImage]
        : [];
    const payload = referenceList.length > 0
      ? await this.generateOpenAIEdit(credentials, common, referenceList, options.mask, headers, options.onPhase, options.signal)
      : await requestJson(endpoint(credentials.baseUrl, 'images/generations'), {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(common),
      }, credentials.proxyUrl, options.onPhase, options.signal);
    const grok = shouldRequestGrokBase64Image(options.model);
    const result = openAIImageResult(payload, startedAt, grok, mimeTypeForOutputFormat(options.outputFormat));
    if (grok || shouldHydrateTrustedProviderUrl(result.imageUrl, credentials.baseUrl)) {
      return hydrateGrokImageResult(result, credentials, startedAt, options.signal);
    }
    return result;
  }

  private async generateOpenAIEdit(
    credentials: ProviderCredentials,
    values: Record<string, string | number>,
    sourceImages: string | string[],
    maskDataUri: string | undefined,
    headers: Record<string, string>,
    onPhase?: GenerateOptions['onPhase'],
    signal?: AbortSignal,
  ): Promise<unknown> {
    const list = (Array.isArray(sourceImages) ? sourceImages : [sourceImages]).slice(0, 16);
    const sources = list.map(readSourceImage);
    let mask = maskDataUri ? readSourceImage(maskDataUri) : null;
    if (mask && mask.mimeType !== 'image/png') throw new Error('mask must be a PNG data URI');
    if (mask && sources.length > 0) {
      sources[0] = await normalizeOrientedSource(sources[0]);
      mask = await normalizeOrientedSource(mask);
    }
    const form = new FormData();
    Object.entries(values).forEach(([key, value]) => form.set(key, String(value)));
    if (sources.length === 1) {
      const source = sources[0];
      form.set('image', new Blob([source.buffer], { type: source.mimeType }), `source.${source.extension}`);
    } else {
      sources.forEach((source, index) => {
        form.append('image', new Blob([source.buffer], { type: source.mimeType }), `source-${index + 1}.${source.extension}`);
      });
    }
    if (mask) form.set('mask', new Blob([mask.buffer], { type: 'image/png' }), 'mask.png');
    try {
      return await requestJson(endpoint(credentials.baseUrl, 'images/edits'), {
        method: 'POST',
        headers,
        body: form,
      }, credentials.proxyUrl, onPhase, signal);
    } catch (error) {
      const message = error instanceof Error ? error.message : '图生图请求失败';
      if (/404|not supported|not_found|images api/i.test(message)) {
        throw new Error('当前上游不支持真实图生图接口 /v1/images/edits；系统已拒绝降级为文生图');
      }
      throw error;
    }
  }

  private async generateWithOpenAIChat(
    options: GenerateOptions,
    credentials: ProviderCredentials,
  ): Promise<GenerateResult> {
    if (options.outputFormat !== undefined || options.frameCount !== undefined || options.frameDurationMs !== undefined) {
      await validateGptImageOptions(options);
    }
    const startedAt = Date.now();
    const prompt = promptWithAspectRatioConstraint(options);
    const references = options.sourceImages?.length
      ? options.sourceImages.slice(0, 16)
      : options.sourceImage
        ? [options.sourceImage]
        : [];
    const content = references.length > 0
      ? [
        { type: 'text', text: prompt },
        ...references.map(url => ({ type: 'image_url', image_url: { url } })),
      ]
      : prompt;
    const payload = await requestJson(endpoint(credentials.baseUrl, 'chat/completions'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(options.jobId ? { 'Idempotency-Key': options.jobId } : {}),
      },
      body: JSON.stringify({
        model: options.model,
        messages: [{ role: 'user', content }],
        modalities: ['text', 'image'],
        n: 1,
        stream: false,
        ...(options.seed !== undefined ? { seed: options.seed } : {}),
        ...(options.outputFormat ? { output_format: options.outputFormat } : {}),
        ...(options.outputFormat === 'gif' && options.frameCount !== undefined ? { frame_count: options.frameCount } : {}),
        ...(options.outputFormat === 'gif' && options.frameDurationMs !== undefined ? { frame_duration_ms: options.frameDurationMs } : {}),
      }),
    }, credentials.proxyUrl, options.onPhase, options.signal);
    try {
      const result = openAIChatImageResult(payload, startedAt);
      if (shouldHydrateTrustedProviderUrl(result.imageUrl, credentials.baseUrl)) {
        return hydrateGrokImageResult(result, credentials, startedAt, options.signal);
      }
      return result;
    } catch (error) {
      if (references.length > 0) {
        throw new Error('OpenAI Chat 上游未返回图生图结果；系统已拒绝降级为文生图');
      }
      throw error;
    }
  }

  private async generateWithGemini(
    options: GenerateOptions,
    credentials: ProviderCredentials,
  ): Promise<GenerateResult> {
    const startedAt = Date.now();
    const model = options.model.replace(/^models\//, '').trim();
    if (!/^[A-Za-z0-9._-]+$/.test(model)) throw new Error('Invalid Gemini model name');
    const references = options.sourceImages?.length
      ? options.sourceImages.slice(0, 14)
      : options.sourceImage
        ? [options.sourceImage]
        : [];
    const sources = references.map(readSourceImage);
    const parts = [
      ...sources.map(source => ({ inlineData: { mimeType: source.mimeType, data: source.base64 } })),
      { text: promptWithStyle(options) },
    ];
    const payload = await requestJson(
      endpoint(resolveGeminiNativeBaseUrl(credentials.baseUrl), `models/${model}:generateContent`),
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-goog-api-key': credentials.apiKey,
          Authorization: `Bearer ${credentials.apiKey}`,
        },
        body: JSON.stringify(buildGeminiGenerateContentBody(options, parts)),
      },
      credentials.proxyUrl,
      options.onPhase,
      options.signal,
    );
    try {
      return geminiImageResult(payload, startedAt);
    } catch (geminiError) {
      if (options.geminiContents) throw geminiError;
      try {
        return openAIImageResult(payload, startedAt);
      } catch {
        if (options.sourceImage) {
          throw new Error('Gemini 上游未返回包含参考图输入的图生图结果；系统已拒绝降级为文生图');
        }
        throw geminiError;
      }
    }
  }
}
