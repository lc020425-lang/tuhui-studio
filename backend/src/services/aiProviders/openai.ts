import OpenAI, { toFile } from 'openai';
import sharp, { Metadata } from 'sharp';
import {
  AIProvider,
  GenerateOptions,
  GenerateResult,
  ModelCapabilities,
  ProviderCredentials,
  ProviderGenerationError,
} from './types';
import { applyImageStyle } from './imageStyles';
import { gptImageRequestSize } from './gptImageSize';
import { modelListEndpoint, requestAvailableModels } from './modelDiscovery';
import { imageRequestTimeoutSeconds, outboundFetch, sleepWithSignal } from './proxyFetch';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1/';
const DALL_E_2_MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const GPT_IMAGE_MAX_SOURCE_BYTES = 25 * 1024 * 1024;

type OpenAIImageModelKind = 'dall-e-2' | 'dall-e-3' | 'gpt-image';

interface ResolvedOpenAIImageModel {
  model: string;
  kind: OpenAIImageModelKind;
}

interface SourceImage {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
}

interface OpenAIImageResponseItem {
  b64_json?: string | null;
  url?: string | null;
}

const DALL_E_2_CAPABILITIES: ModelCapabilities = Object.freeze({
  textToImage: true,
  imageToImage: true,
  maskEditing: true,
  strength: false,
});

const DALL_E_3_CAPABILITIES: ModelCapabilities = Object.freeze({
  textToImage: true,
  imageToImage: false,
  maskEditing: false,
  strength: false,
});

const GPT_IMAGE_CAPABILITIES: ModelCapabilities = Object.freeze({
  textToImage: true,
  imageToImage: true,
  maskEditing: true,
  strength: false,
});

function isCodexImageModel(model: string): boolean {
  return /^(?:(?:plus|team|pro)-)?codex-gpt-image-2$/.test(model);
}

function isGifCapableImageModel(model: string): boolean {
  return /^gpt-image-2\.6(?:-|$)/.test(model);
}

function isGptImageModel(model: string): boolean {
  return /^gpt-image(?:-|$)/.test(model) || model === 'chatgpt-image-latest' || isCodexImageModel(model);
}

function resolveImageModel(value?: string): ResolvedOpenAIImageModel {
  const model = (value || 'dall-e-3').trim().toLowerCase();
  if (model === 'dall-e-2' || model === 'dall-e-3') return { model, kind: model };
  if (isGptImageModel(model)) return { model, kind: 'gpt-image' };
  throw new Error(`Unsupported OpenAI image model: ${value || model}`);
}

function normalizeDallE2Size(width?: number, height?: number): '256x256' | '512x512' | '1024x1024' {
  const requested = `${width || 1024}:${height || 1024}`;
  const sizes: Record<string, '256x256' | '512x512' | '1024x1024'> = {
    '256:256': '256x256',
    '512:512': '512x512',
    '1024:1024': '1024x1024',
  };
  return sizes[requested] || '1024x1024';
}

function normalizeDallE3Size(width?: number, height?: number): '1024x1024' | '1792x1024' | '1024x1792' {
  if ((width || 1024) > (height || 1024)) return '1792x1024';
  if ((height || 1024) > (width || 1024)) return '1024x1792';
  return '1024x1024';
}

export function gptImageQuality(
  quality?: string,
  model?: string,
): 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' {
  const normalized = (quality || '').trim().toLowerCase();
  if (normalized === 'auto') return 'auto';
  if (normalized === 'hd' || normalized === 'high') return 'high';
  if (normalized === 'low') return 'low';
  if ((normalized === 'xhigh' || normalized === 'max') && /^gpt-image-2\.[5-9](?:-|$)/.test((model || '').trim().toLowerCase())) {
    return normalized;
  }
  return 'medium';
}

function decodeSourceImage(dataUri: string): SourceImage {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(dataUri);
  if (!match) throw new Error('sourceImage must be a PNG, JPEG, WebP, or GIF data URI');

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0) throw new Error('sourceImage must not be empty');

  return {
    buffer,
    mimeType: match[1].toLowerCase() as SourceImage['mimeType'],
  };
}

function sourceExtension(mimeType: SourceImage['mimeType']): 'png' | 'jpg' | 'webp' | 'gif' {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'image/gif') return 'gif';
  return 'jpg';
}

async function normalizeOrientedSource(
  source: SourceImage,
): Promise<{ source: SourceImage; width: number; height: number }> {
  const metadata: Metadata = await sharp(source.buffer).metadata();
  if (!metadata.width || !metadata.height) {
    throw new Error('Image dimensions are missing');
  }
  if (source.mimeType !== 'image/gif' && metadata.orientation && metadata.orientation > 1) {
    const pipeline = sharp(source.buffer).rotate();
    const { data, info } = source.mimeType === 'image/png'
      ? await pipeline.png().toBuffer({ resolveWithObject: true })
      : source.mimeType === 'image/webp'
        ? await pipeline.webp({ quality: 95 }).toBuffer({ resolveWithObject: true })
        : await pipeline.jpeg({ quality: 95 }).toBuffer({ resolveWithObject: true });
    return {
      source: { buffer: data, mimeType: source.mimeType },
      width: info.width,
      height: info.height,
    };
  }
  return { source, width: metadata.width, height: metadata.height };
}

async function validateAndOrientMask(
  source: SourceImage,
  mask: SourceImage,
): Promise<{ source: SourceImage; mask: SourceImage }> {
  if (mask.mimeType !== 'image/png') throw new Error('mask must be a PNG image');
  let orientedSource: { source: SourceImage; width: number; height: number };
  let orientedMask: { source: SourceImage; width: number; height: number };
  try {
    [orientedSource, orientedMask] = await Promise.all([
      normalizeOrientedSource(source),
      normalizeOrientedSource(mask),
    ]);
  } catch {
    throw new Error('sourceImage and mask must be valid images');
  }
  if (!orientedSource.width || !orientedSource.height || orientedSource.width !== orientedMask.width || orientedSource.height !== orientedMask.height) {
    throw new Error('mask dimensions must match sourceImage dimensions');
  }
  return { source: orientedSource.source, mask: orientedMask.source };
}

async function validateEditSource(source: SourceImage, kind: OpenAIImageModelKind): Promise<void> {
  const maxBytes = kind === 'dall-e-2' ? DALL_E_2_MAX_SOURCE_BYTES : GPT_IMAGE_MAX_SOURCE_BYTES;
  if (source.buffer.length > maxBytes) {
    throw new Error(`${kind} sourceImage must be smaller than ${maxBytes / (1024 * 1024)}MB`);
  }

  if (kind !== 'dall-e-2') return;
  if (source.mimeType !== 'image/png') {
    throw new Error('dall-e-2 image editing requires a square PNG sourceImage');
  }

  let oriented: { source: SourceImage; width: number; height: number };
  try {
    oriented = await normalizeOrientedSource(source);
  } catch {
    throw new Error('dall-e-2 sourceImage must be a valid PNG image');
  }
  if (!oriented.width || !oriented.height || oriented.width !== oriented.height) {
    throw new Error('dall-e-2 image editing requires a square PNG sourceImage');
  }
}

function validatePrompt(prompt: string, kind: OpenAIImageModelKind): void {
  const maxLength = kind === 'dall-e-2' ? 1000 : kind === 'dall-e-3' ? 4000 : 32_000;
  if (prompt.length > maxLength) {
    throw new Error(`${kind} prompts must be at most ${maxLength} characters`);
  }
}

function mimeTypeForFormat(format?: GenerateOptions['outputFormat']): string {
  if (format === 'gif') return 'image/gif';
  if (format === 'jpeg') return 'image/jpeg';
  if (format === 'webp') return 'image/webp';
  return 'image/png';
}

function detectMagicMimeType(base64: string, fallback: string): string {
  try {
    const header = Buffer.from(base64.slice(0, 16), 'base64');
    if (header.length >= 6) {
      const magic = header.subarray(0, 6).toString('ascii');
      if (magic === 'GIF87a' || magic === 'GIF89a') return 'image/gif';
    }
  } catch {
    // Ignore malformed base64 preview and fall back to requested mime type.
  }
  return fallback;
}

function resultFromImage(
  image: OpenAIImageResponseItem | undefined,
  startedAt: number,
  fallbackMimeType = 'image/png',
): GenerateResult {
  if (image?.b64_json) {
    const resolvedMime = detectMagicMimeType(image.b64_json, fallbackMimeType);
    return {
      imageUrl: `data:${resolvedMime};base64,${image.b64_json}`,
      mimeType: resolvedMime,
      duration: Date.now() - startedAt,
    };
  }
  if (image?.url) return { imageUrl: image.url, duration: Date.now() - startedAt };
  throw new Error('OpenAI returned no image data');
}

function promptWithStyle(opts: GenerateOptions): string {
  return applyImageStyle(opts.prompt, opts.style, opts.negPrompt);
}

export class OpenAIProvider implements AIProvider {
  availableModels(): string[] {
    return ['gpt-image-1', 'dall-e-3', 'dall-e-2'];
  }

  getModelCapabilities(model: string): ModelCapabilities | null {
    try {
      switch (resolveImageModel(model).kind) {
        case 'dall-e-2': return DALL_E_2_CAPABILITIES;
        case 'dall-e-3': return DALL_E_3_CAPABILITIES;
        case 'gpt-image': return GPT_IMAGE_CAPABILITIES;
      }
    } catch {
      return null;
    }
  }

  async listModels(credentials: ProviderCredentials): Promise<string[]> {
    return requestAvailableModels(
      'OpenAI',
      modelListEndpoint(DEFAULT_BASE_URL, credentials.baseUrl),
      { Authorization: `Bearer ${credentials.apiKey}` },
      model => {
        const id = model.id.toLowerCase();
        return /^dall-e-[23]$/.test(id) || isGptImageModel(id);
      },
      outboundFetch,
    );
  }

  async generate(opts: GenerateOptions, credentials: ProviderCredentials): Promise<GenerateResult> {
    const startedAt = Date.now();
    const client = new OpenAI({
      apiKey: credentials.apiKey,
      baseURL: credentials.baseUrl || undefined,
      timeout: imageRequestTimeoutSeconds() * 1_000,
      maxRetries: 0,
      fetch: ((input: Parameters<typeof outboundFetch>[0], init?: RequestInit) => (
        outboundFetch(input, init, credentials.proxyUrl)
      )) as typeof fetch,
    });
    const requestOptions = {
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.jobId ? { headers: { 'Idempotency-Key': opts.jobId } } : {}),
    };
    const resolved = resolveImageModel(opts.model);
    const prompt = promptWithStyle(opts);
    validatePrompt(prompt, resolved.kind);

    const referenceList = opts.sourceImages?.length
      ? opts.sourceImages.slice(0, 16)
      : opts.sourceImage
        ? [opts.sourceImage]
        : [];
    const outputFormat = opts.outputFormat || 'png';
    const compressionApplies = outputFormat === 'jpeg' || outputFormat === 'webp';
    const gifApplies = outputFormat === 'gif';
    const resultMimeType = mimeTypeForFormat(outputFormat);
    if (outputFormat === 'gif' && !isGifCapableImageModel(resolved.model)) {
      throw new Error(`模型 ${opts.model} 不支持 GIF 动图输出（仅 gpt-image-2.6 系列支持）`);
    }
    if (opts.frameCount !== undefined && (!gifApplies || !Number.isInteger(opts.frameCount) || opts.frameCount < 1 || opts.frameCount > 120)) {
      throw new Error('frameCount 仅支持在 GIF 输出时传入 1 到 120 的整数');
    }
    if (opts.frameDurationMs !== undefined && (!gifApplies || !Number.isInteger(opts.frameDurationMs) || opts.frameDurationMs < 10 || opts.frameDurationMs > 10_000)) {
      throw new Error('frameDurationMs 仅支持在 GIF 输出时传入 10 到 10000 的整数');
    }
    if (resolved.kind === 'gpt-image' && opts.background === 'transparent' && opts.outputFormat === 'jpeg') {
      throw new Error('透明背景仅支持 PNG 或 WebP 输出格式，不支持 JPEG');
    }

    const callWithPoolRetry = async <T>(work: () => Promise<T>): Promise<T> => {
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        try {
          return await work();
        } catch (error) {
          if (opts.signal?.aborted) {
            throw new ProviderGenerationError('生图任务已取消或失去执行锁', { error_type: 'aborted', retryable: false });
          }
          const apiErr = error as { status?: unknown; code?: unknown; type?: unknown; message?: unknown; headers?: { get?: (k: string) => string | null } };
          const status = typeof apiErr?.status === 'number' ? apiErr.status : null;
          if (status === null) throw error;
          const code = typeof apiErr.code === 'string' && apiErr.code.trim() ? apiErr.code.trim().toLowerCase() : null;
          const errType = typeof apiErr.type === 'string' && apiErr.type.trim() ? apiErr.type.trim().toLowerCase() : null;
          const rawMsg = typeof apiErr.message === 'string' ? apiErr.message : 'OpenAI image request failed';
          const noAccounts = code === 'no_available_account' || /no_available_account|no available compatible accounts/i.test(rawMsg);
          const quotaExhausted = status === 402
            || code === 'insufficient_quota'
            || code === 'image_quota_exhausted'
            || code === 'quota_exhausted'
            || errType === 'insufficient_quota';
          const retryable = !quotaExhausted && (noAccounts || status === 429 || status === 503);
          const maxAttempts = noAccounts ? 4 : 3;
          const wrapped = new ProviderGenerationError(
            noAccounts ? '绘图上游账号池繁忙，暂无可用兼容账号' : rawMsg,
            {
              status_code: status,
              retryable,
              ...(code ? { upstream_error_code: code } : {}),
              ...(errType ? { error_type: errType } : {}),
              message: rawMsg.slice(0, 500),
            },
          );
          if (retryable && attempt < maxAttempts) {
            const retryAfter = Number(apiErr.headers?.get?.('retry-after') ?? NaN);
            const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(30_000, Math.round(retryAfter * 1_000))
              : null;
            const backoffMs = retryAfterMs ?? (noAccounts
              ? (attempt === 1 ? 6_000 : attempt === 2 ? 15_000 : 25_000)
              : (attempt === 1 ? 5_000 : 12_000));
            await sleepWithSignal(backoffMs, opts.signal);
            continue;
          }
          throw wrapped;
        }
      }
      throw new Error('OpenAI image request failed');
    };

    if (referenceList.length > 0) {
      if (resolved.kind === 'dall-e-3') {
        throw new Error('dall-e-3 does not support image editing. Use dall-e-2 or a gpt-image model.');
      }

      const sources = referenceList.map(decodeSourceImage);
      let maskSource = opts.mask ? decodeSourceImage(opts.mask) : null;
      await Promise.all(sources.map(source => validateEditSource(source, resolved.kind)));
      if (maskSource) {
        const oriented = await validateAndOrientMask(sources[0], maskSource);
        sources[0] = oriented.source;
        maskSource = oriented.mask;
      }
      const imageFiles = await Promise.all(sources.map((source, index) => (
        toFile(
          source.buffer,
          sources.length === 1 ? `source.${sourceExtension(source.mimeType)}` : `source-${index + 1}.${sourceExtension(source.mimeType)}`,
          { type: source.mimeType },
        )
      )));
      const mask = maskSource ? await toFile(maskSource.buffer, 'mask.png', { type: 'image/png' }) : undefined;

      opts.onPhase?.('generate');
      if (resolved.kind === 'gpt-image') {
        const editParams: Record<string, unknown> = {
          model: resolved.model,
          image: imageFiles.length === 1 ? imageFiles[0] : imageFiles,
          ...(mask ? { mask } : {}),
          prompt,
          size: gptImageRequestSize(opts),
          quality: gptImageQuality(opts.quality, resolved.model),
          output_format: outputFormat,
          ...(compressionApplies && typeof opts.outputCompression === 'number' ? { output_compression: opts.outputCompression } : {}),
          ...(gifApplies && typeof opts.frameCount === 'number' ? { frame_count: opts.frameCount } : {}),
          ...(gifApplies && typeof opts.frameDurationMs === 'number' ? { frame_duration_ms: opts.frameDurationMs } : {}),
          ...(opts.background ? { background: opts.background } : {}),
          ...(opts.inputFidelity ? { input_fidelity: opts.inputFidelity } : {}),
          ...(opts.moderation ? { moderation: opts.moderation } : {}),
        };
        const response = await callWithPoolRetry(() => (
          client.images.edit(editParams as unknown as Parameters<typeof client.images.edit>[0], requestOptions)
        ));
        return resultFromImage(response.data?.[0], startedAt, resultMimeType);
      }

      const response = await callWithPoolRetry(() => client.images.edit({
        model: resolved.model,
        image: imageFiles[0],
        ...(mask ? { mask } : {}),
        prompt,
        n: 1,
        size: normalizeDallE2Size(opts.width, opts.height),
        response_format: 'b64_json',
      }, requestOptions));
      return resultFromImage(response.data?.[0], startedAt);
    }

    opts.onPhase?.('generate');
    if (resolved.kind === 'gpt-image') {
      const generateParams: Record<string, unknown> = {
        model: resolved.model,
        prompt,
        n: 1,
        size: gptImageRequestSize(opts),
        quality: gptImageQuality(opts.quality, resolved.model),
        output_format: outputFormat,
        ...(compressionApplies && typeof opts.outputCompression === 'number' ? { output_compression: opts.outputCompression } : {}),
        ...(gifApplies && typeof opts.frameCount === 'number' ? { frame_count: opts.frameCount } : {}),
        ...(gifApplies && typeof opts.frameDurationMs === 'number' ? { frame_duration_ms: opts.frameDurationMs } : {}),
        ...(opts.background ? { background: opts.background } : {}),
        ...(opts.moderation ? { moderation: opts.moderation } : {}),
      };
      const response = await callWithPoolRetry(() => (
        client.images.generate(generateParams as unknown as Parameters<typeof client.images.generate>[0], requestOptions)
      ));
      return resultFromImage(response.data?.[0], startedAt, resultMimeType);
    }

    if (resolved.kind === 'dall-e-3') {
      const response = await callWithPoolRetry(() => client.images.generate({
        model: resolved.model,
        prompt,
        n: 1,
        size: normalizeDallE3Size(opts.width, opts.height),
        quality: opts.quality === 'hd' || opts.quality === 'high' ? 'hd' : 'standard',
        response_format: 'url',
      }, requestOptions));
      return resultFromImage(response.data?.[0], startedAt);
    }

    const response = await callWithPoolRetry(() => client.images.generate({
      model: resolved.model,
      prompt,
      n: 1,
      size: normalizeDallE2Size(opts.width, opts.height),
      response_format: 'url',
    }, requestOptions));
    return resultFromImage(response.data?.[0], startedAt);
  }
}
