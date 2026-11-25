import {
  AIProvider,
  GenerateOptions,
  GenerateResult,
  ModelCapabilities,
  ProviderCredentials,
  GeminiContentPart,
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

function imagenAspectRatio(width = 1024, height = 1024): '1:1' | '4:3' | '3:4' | '16:9' | '9:16' {
  const target = width / height;
  const options = [['1:1', 1], ['4:3', 4 / 3], ['3:4', 3 / 4], ['16:9', 16 / 9], ['9:16', 9 / 16]] as const;
  return options.reduce((best, item) => Math.abs(Math.log(target / item[1])) < Math.abs(Math.log(target / best[1])) ? item : best)[0];
}

function geminiContentAspectRatio(
  width = 1024,
  height = 1024,
): '1:1' | '4:5' | '5:4' | '3:4' | '4:3' | '2:3' | '3:2' | '9:16' | '16:9' | '21:9' {
  const target = width / height;
  const options = [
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
  return options.reduce((best, item) => Math.abs(Math.log(target / item[1])) < Math.abs(Math.log(target / best[1])) ? item : best)[0];
}

/** Resolution is supported by Gemini 3 image models and the relay's Nano Banana aliases. */
export function geminiImageConfig(options: GenerateOptions): { aspectRatio: string; imageSize?: string } {
  const model = options.model.toLowerCase();
  const sized = (/^gemini-3[.-]/.test(model) || model.includes('nano-banana')) && !model.includes('lite');
  const edge = Math.max(options.width ?? 1024, options.height ?? 1024);
  return {
    aspectRatio: options.aspectRatio || geminiContentAspectRatio(options.width, options.height),
    ...(sized ? { imageSize: options.imageSize || (edge > 2048 ? '4K' : edge > 1024 ? '2K' : '1K') } : {}),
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

  const response = await fetchGemini(endpoint, credentials, {
    contents: opts.geminiContents ?? [{ role: 'user', parts }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: geminiImageConfig(opts),
      ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
    },
  }, opts.signal, opts.onPhase);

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

  return {
    imageUrl: `data:${mimeType};base64,${data}`,
    mimeType,
    duration: Date.now() - startedAt,
    modelParts: responseParts,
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
      aspectRatio: imagenAspectRatio(opts.width, opts.height),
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
