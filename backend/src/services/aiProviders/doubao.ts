import {
  AIProvider,
  GenerateOptions,
  GenerateResult,
  ModelCapabilities,
  ProviderCredentials,
} from './types';
import { modelListEndpoint, requestAvailableModels } from './modelDiscovery';
import { combineAbortSignals, imageRequestTimeoutSeconds, outboundFetch } from './proxyFetch';
import { imageStylePrefix } from './imageStyles';
import { buildProductFirstImagePrompt } from './productImagePrompt';

const DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3/';
const DEFAULT_MODEL = 'doubao-seedream-5-0-260128';
const DOUBAO_MAX_SOURCE_BYTES = 20 * 1024 * 1024;

const DOUBAO_IMAGE_CAPABILITIES: ModelCapabilities = Object.freeze({
  textToImage: true,
  imageToImage: true,
  maskEditing: false,
  strength: false,
});

interface DoubaoImage {
  url?: string;
  b64_json?: string;
}

interface DoubaoImageResponse {
  data?: DoubaoImage[];
  error?: { message?: string } | string;
}

function isDoubaoImageModel(model: string): boolean {
  return /^(?:doubao-)?seedream-[a-z0-9.-]+$/.test(model);
}

function normalizeModel(value?: string): string {
  const model = (value || DEFAULT_MODEL).trim().toLowerCase();
  if (!isDoubaoImageModel(model)) throw new Error(`Unsupported Doubao image model: ${value || model}`);
  return model;
}

function endpointFor(baseUrl?: string | null): URL {
  const root = baseUrl?.trim() || DEFAULT_BASE_URL;
  return new URL('images/generations', root.endsWith('/') ? root : `${root}/`);
}

function validateSourceImage(sourceImage: string): string {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(sourceImage);
  if (!match) throw new Error('sourceImage must be a PNG, JPEG, or WebP data URI');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length === 0) throw new Error('sourceImage must not be empty');
  if (bytes.length > DOUBAO_MAX_SOURCE_BYTES) {
    throw new Error('Doubao sourceImage must be smaller than 20MB');
  }
  return `data:${match[1]};base64,${match[2]}`;
}

const DOUBAO_MIN_PIXELS = 3_686_400;
const DOUBAO_MAX_PIXELS = 16_777_216;
const DOUBAO_MAX_SIDE = 4096;

type DoubaoStandardRatio = '1:1' | '4:5' | '5:4' | '3:4' | '4:3' | '2:3' | '3:2' | '9:16' | '16:9' | '21:9';
type DoubaoResolutionTier = '2k' | '4k';

const DOUBAO_STANDARD_RATIO_VALUES: ReadonlyArray<readonly [DoubaoStandardRatio, number]> = [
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
];

/**
 * Volcengine Ark Seedream pixel dimensions meeting the 2K (>= 3,686,400 px) and
 * 4K (<= 4096 edge, <= 16,777,216 px) requirements across all standard ratios.
 */
const DOUBAO_SIZES: Record<DoubaoResolutionTier, Record<DoubaoStandardRatio, string>> = {
  '2k': {
    '1:1': '2048x2048',
    '4:5': '1856x2320',
    '5:4': '2320x1856',
    '3:4': '1728x2304',
    '4:3': '2304x1728',
    '2:3': '1664x2496',
    '3:2': '2496x1664',
    '9:16': '1440x2560',
    '16:9': '2560x1440',
    '21:9': '3024x1296',
  },
  '4k': {
    '1:1': '4096x4096',
    '4:5': '3264x4080',
    '5:4': '4080x3264',
    '3:4': '3072x4096',
    '4:3': '4096x3072',
    '2:3': '2720x4080',
    '3:2': '4080x2720',
    '9:16': '2304x4096',
    '16:9': '4096x2304',
    '21:9': '4032x1728',
  },
};

function parseAspectRatioValue(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{1,4}):(\d{1,4})$/.exec(value.trim());
  if (!match) return null;
  const w = Number(match[1]);
  const h = Number(match[2]);
  return w > 0 && h > 0 ? w / h : null;
}

function doubaoResolutionTier(opts: GenerateOptions): DoubaoResolutionTier {
  if (opts.resolution === '4k' || opts.imageSize === '4K') return '4k';
  if (opts.resolution === '1k' || opts.resolution === '2k' || opts.imageSize === '1K' || opts.imageSize === '2K') {
    return '2k';
  }
  const width = opts.width ?? 0;
  const height = opts.height ?? 0;
  if (width > 0 && height > 0 && (width * height > 5_500_000 || Math.max(width, height) >= 3840)) {
    return '4k';
  }
  return '2k';
}

function customDoubaoSize(ratio: number, tier: DoubaoResolutionTier): string {
  const clampedRatio = Math.min(4, Math.max(0.25, ratio));
  const targetArea = tier === '4k' ? 12_582_912 : 4_194_304;
  let width = Math.max(256, Math.round(Math.sqrt(targetArea * clampedRatio) / 16) * 16);
  let height = Math.max(256, Math.round(Math.sqrt(targetArea / clampedRatio) / 16) * 16);
  const longest = Math.max(width, height);
  if (longest > DOUBAO_MAX_SIDE) {
    const scale = DOUBAO_MAX_SIDE / longest;
    width = Math.max(256, Math.floor((width * scale) / 16) * 16);
    height = Math.max(256, Math.floor((height * scale) / 16) * 16);
  }
  if (width * height < DOUBAO_MIN_PIXELS) {
    const scale = Math.sqrt(DOUBAO_MIN_PIXELS / (width * height));
    width = Math.min(DOUBAO_MAX_SIDE, Math.ceil((width * scale) / 16) * 16);
    height = Math.min(DOUBAO_MAX_SIDE, Math.ceil((height * scale) / 16) * 16);
  }
  if (width * height > DOUBAO_MAX_PIXELS) {
    const scale = Math.sqrt(DOUBAO_MAX_PIXELS / (width * height));
    width = Math.floor((width * scale) / 16) * 16;
    height = Math.floor((height * scale) / 16) * 16;
  }
  return `${width}x${height}`;
}

export function doubaoImageSize(opts: GenerateOptions): string {
  const tier = doubaoResolutionTier(opts);
  const explicit = opts.aspectRatio?.trim();
  if (explicit && Object.prototype.hasOwnProperty.call(DOUBAO_SIZES[tier], explicit)) {
    return DOUBAO_SIZES[tier][explicit as DoubaoStandardRatio];
  }
  const parsedExplicit = parseAspectRatioValue(explicit);
  const hasDims = typeof opts.width === 'number' && typeof opts.height === 'number'
    && Number.isFinite(opts.width) && Number.isFinite(opts.height)
    && opts.width > 0 && opts.height > 0;
  const target = parsedExplicit ?? (hasDims ? opts.width! / opts.height! : null);
  if (target === null) return DOUBAO_SIZES[tier]['1:1'];

  const closest = DOUBAO_STANDARD_RATIO_VALUES.reduce((best, item) => (
    Math.abs(Math.log(target / item[1])) < Math.abs(Math.log(target / best[1])) ? item : best
  ));
  if (Math.abs(target - closest[1]) / Math.max(target, closest[1]) <= 0.02) {
    return DOUBAO_SIZES[tier][closest[0]];
  }
  return customDoubaoSize(target, tier);
}

function buildPrompt(opts: GenerateOptions): string {
  const stylePrefix = imageStylePrefix(opts.style);
  const positivePrompt = stylePrefix ? `${stylePrefix}, ${opts.prompt}` : opts.prompt;
  const prompt = opts.negPrompt
    ? `${positivePrompt}\n避免出现以下元素：${opts.negPrompt}`
    : positivePrompt;
  return opts.sourceImage ? buildProductFirstImagePrompt(prompt) : prompt;
}

function responseError(payload: DoubaoImageResponse, status: number): string {
  const fallback = `Doubao request failed with HTTP ${status}`;
  if (typeof payload.error === 'string') return payload.error || fallback;
  return payload.error?.message || fallback;
}

function remoteImageResult(value: string, startedAt: number): GenerateResult | null {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return { imageUrl: url.toString(), duration: Date.now() - startedAt };
  } catch {
    return null;
  }
}

export class DoubaoProvider implements AIProvider {
  availableModels(): string[] {
    return [DEFAULT_MODEL];
  }

  getModelCapabilities(model: string): ModelCapabilities | null {
    try {
      normalizeModel(model);
      return DOUBAO_IMAGE_CAPABILITIES;
    } catch {
      return null;
    }
  }

  async listModels(credentials: ProviderCredentials): Promise<string[]> {
    return requestAvailableModels(
      'Doubao',
      modelListEndpoint(DEFAULT_BASE_URL, credentials.baseUrl),
      { Authorization: `Bearer ${credentials.apiKey}` },
      model => isDoubaoImageModel(model.id.toLowerCase()),
      outboundFetch,
    );
  }

  async generate(opts: GenerateOptions, credentials: ProviderCredentials): Promise<GenerateResult> {
    const startedAt = Date.now();
    const body: Record<string, unknown> = {
      model: normalizeModel(opts.model),
      prompt: buildPrompt(opts),
      sequential_image_generation: 'disabled',
      response_format: 'url',
      size: doubaoImageSize(opts),
      stream: false,
      watermark: false,
      ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
    };
    if (opts.sourceImage) body.image = validateSourceImage(opts.sourceImage);

    let response: globalThis.Response;
    try {
      opts.onPhase?.('generate');
      response = await outboundFetch(endpointFor(credentials.baseUrl), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credentials.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: combineAbortSignals(imageRequestTimeoutSeconds() * 1_000, opts.signal),
      }, credentials.proxyUrl);
    } catch (error) {
      if (opts.signal?.aborted) {
        throw new Error('Doubao request was aborted');
      }
      if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
        throw new Error('Doubao request timed out');
      }
      throw error;
    }

    const payload = await response.json().catch(() => ({})) as DoubaoImageResponse;
    if (!response.ok) throw new Error(responseError(payload, response.status));

    const image = payload.data?.[0];
    if (image?.b64_json) {
      return {
        imageUrl: `data:image/png;base64,${image.b64_json}`,
        mimeType: 'image/png',
        duration: Date.now() - startedAt,
      };
    }
    if (image?.url) {
      const result = remoteImageResult(image.url, startedAt);
      if (result) return result;
    }
    throw new Error('Doubao returned no image data');
  }
}
