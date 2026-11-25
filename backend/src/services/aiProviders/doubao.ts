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
      size: '2K',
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
