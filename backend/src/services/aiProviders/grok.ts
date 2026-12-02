import {
  AIProvider,
  GenerateOptions,
  GenerateResult,
  ModelCapabilities,
  ProviderCredentials,
} from './types';
import { modelListEndpoint, requestAvailableModels } from './modelDiscovery';
import { imageStylePrefix } from './imageStyles';
import { combineAbortSignals, imageRequestTimeoutSeconds, outboundFetch } from './proxyFetch';

const DEFAULT_BASE_URL = 'https://api.x.ai/v1';

const GROK_NATIVE_ASPECT_RATIOS = [
  ['1:1', 1],
  ['4:3', 4 / 3],
  ['3:4', 3 / 4],
  ['3:2', 3 / 2],
  ['2:3', 2 / 3],
  ['16:9', 16 / 9],
  ['9:16', 9 / 16],
] as const;

type GrokAspectRatio = (typeof GROK_NATIVE_ASPECT_RATIOS)[number][0];
type GrokResolution = '1k' | '2k';

const GROK_IMAGE_CAPABILITIES: ModelCapabilities = Object.freeze({
  textToImage: true,
  imageToImage: false,
  maskEditing: false,
  strength: false,
});

interface GrokImageRequest {
  model: string;
  prompt: string;
  n: 1;
  // 使用 b64_json 直接返回图片数据，避免 imageStorage 下载外部 URL 时卡死
  response_format: 'b64_json';
  aspect_ratio?: GrokAspectRatio;
  resolution?: GrokResolution;
  quality?: 'low' | 'medium';
  seed?: number;
}

interface GrokImage {
  url?: string;
  b64_json?: string;
  base64?: string;
  mime_type?: string;
  mimeType?: string;
}

interface GrokImageResponse {
  data?: GrokImage[];
  images?: GrokImage[];
  error?: { message?: string } | string;
}

function endpointFor(baseUrl?: string | null): URL {
  const root = baseUrl?.trim() || DEFAULT_BASE_URL;
  return new URL('images/generations', root.endsWith('/') ? root : `${root}/`);
}

export function grokImageAspectRatio(width = 1024, height = 1024, explicit?: string): GrokAspectRatio {
  const trimmed = explicit?.trim();
  if (trimmed) {
    const exact = GROK_NATIVE_ASPECT_RATIOS.find(([ratio]) => ratio === trimmed);
    if (exact) return exact[0];
    const parsed = /^(\d{1,4}):(\d{1,4})$/.exec(trimmed);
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
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const target = safeW / safeH;
  return GROK_NATIVE_ASPECT_RATIOS.reduce((best, item) => (
    Math.abs(Math.log(target / item[1])) < Math.abs(Math.log(target / best[1])) ? item : best
  ))[0];
}

function supportsImagineOptions(model: string): boolean {
  return model === 'grok-imagine-image' || model.startsWith('grok-imagine-image-');
}

function isGrokImageModel(model: string): boolean {
  return /^grok-(?:imagine-image|\d+(?:\.\d+)?-image)(?:-|$)/.test(model);
}

function buildPrompt(opts: GenerateOptions): string {
  const stylePrefix = imageStylePrefix(opts.style);
  const positivePrompt = stylePrefix ? `${stylePrefix}, ${opts.prompt}` : opts.prompt;
  return opts.negPrompt
    ? `${positivePrompt}\nAvoid these elements: ${opts.negPrompt}`
    : positivePrompt;
}

function responseError(payload: GrokImageResponse, status: number): string {
  const fallback = `Grok request failed with HTTP ${status}`;
  if (typeof payload.error === 'string') return payload.error || fallback;
  return payload.error?.message || fallback;
}

function base64MimeType(image: GrokImage, encoded: string): string {
  const declared = image.mime_type || image.mimeType;
  if (declared && ['image/png', 'image/jpeg', 'image/webp'].includes(declared)) return declared;
  if (encoded.startsWith('iVBOR')) return 'image/png';
  if (encoded.startsWith('UklGR')) return 'image/webp';
  return 'image/jpeg';
}

export class GrokProvider implements AIProvider {
  availableModels(): string[] {
    return ['grok-imagine-image', 'grok-imagine-image-pro'];
  }

  getModelCapabilities(model: string): ModelCapabilities | null {
    const normalized = (model || 'grok-imagine-image').trim().toLowerCase();
    return isGrokImageModel(normalized) ? GROK_IMAGE_CAPABILITIES : null;
  }

  async listModels(credentials: ProviderCredentials): Promise<string[]> {
    return requestAvailableModels(
      'Grok',
      modelListEndpoint(DEFAULT_BASE_URL, credentials.baseUrl),
      { Authorization: `Bearer ${credentials.apiKey}` },
      model => isGrokImageModel(model.id.toLowerCase()),
      outboundFetch,
    );
  }

  async generate(opts: GenerateOptions, credentials: ProviderCredentials): Promise<GenerateResult> {
    // Grok 不支持图生图。经严格对照实验确认：向 /images/generations 传入 image 字段
    // （data URI / 数组 / init_image 均试过），输出完全不含源图特征（纯色标记图测试，
    // 红/黄像素占比 0%）；/images/edits 端点报错不可用。为避免"假装读图、实际无视"
    // 误导用户，这里直接拒绝，让用户改用真正支持图生图的 provider。
    if (opts.sourceImage) {
      throw new Error('Grok 不支持图生图（仅支持文生图）。图生图请改用 OpenAI (dall-e-2 / gpt-image-1) 或 Gemini');
    }

    if (opts.resolution === '4k') throw new Error('此 Grok 模型仅支持 1K、2K 清晰度');
    const startedAt = Date.now();
    const model = (opts.model || 'grok-imagine-image').trim().toLowerCase();
    if (!isGrokImageModel(model)) {
      throw new Error(`Unsupported Grok image model: ${opts.model || model}`);
    }
    const request: GrokImageRequest = {
      model,
      prompt: buildPrompt(opts),
      n: 1,
      response_format: 'b64_json',
      ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
    };

    if (supportsImagineOptions(model)) {
      request.aspect_ratio = grokImageAspectRatio(opts.width, opts.height, opts.aspectRatio);
      request.resolution = opts.resolution || (opts.quality === 'hd' || opts.quality === 'high' ? '2k' : '1k');
      if (opts.qualityOverride && model.includes('2.0')) request.quality = opts.quality === 'low' ? 'low' : 'medium';
    }

    let response: globalThis.Response;
    try {
      opts.onPhase?.('generate');
      response = await outboundFetch(endpointFor(credentials.baseUrl), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credentials.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request),
        signal: combineAbortSignals(imageRequestTimeoutSeconds() * 1_000, opts.signal),
      }, credentials.proxyUrl);
    } catch (error) {
      if (opts.signal?.aborted) {
        throw new Error('Grok request was aborted');
      }
      if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
        throw new Error('Grok request timed out');
      }
      throw error;
    }

    const payload = await response.json().catch(() => ({})) as GrokImageResponse;
    if (!response.ok) throw new Error(responseError(payload, response.status));

    const image = payload.data?.[0] || payload.images?.[0];
    if (!image) throw new Error('Grok returned no image data');

    // 优先用 base64（避免下载外部 URL）；仅当代理只给 URL 时才回退到 URL
    const encoded = image.b64_json || image.base64;
    if (encoded) {
      if (encoded.startsWith('data:image/')) {
        return { imageUrl: encoded, duration: Date.now() - startedAt };
      }
      const mimeType = base64MimeType(image, encoded);
      return {
        imageUrl: `data:${mimeType};base64,${encoded}`,
        mimeType,
        duration: Date.now() - startedAt,
      };
    }

    if (image.url) {
      return { imageUrl: image.url, duration: Date.now() - startedAt };
    }
    throw new Error('Grok returned no image data');
  }
}
