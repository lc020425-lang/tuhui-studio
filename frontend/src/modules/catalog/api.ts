import { apiClient as api } from '../../core/http/client';
import type {
  ImageOutputResolution,
  ImageQualityToken,
  ImageOutputFormat,
  ImageBackground,
  ImageInputFidelity,
  ImageModeration,
  GeneratePayload,
} from '../workspace/contracts';
import type { PublicProvider, ModelCatalogView } from './contracts';
export * from './contracts';

/** Legacy tokens stay available for every non-OpenAI-Images model. */
const LEGACY_QUALITY_TOKENS: ImageQualityToken[] = ['low', 'medium', 'high', 'standard', 'hd'];
/** OpenAI Images native tokens; `xhigh`/`max` exist on gpt-image-2.5 and 2.6+. */
export const GPT_IMAGE_QUALITY_TOKENS: ImageQualityToken[] = ['auto', 'low', 'medium', 'high'];
export const GPT_IMAGE_25_QUALITY_TOKENS: ImageQualityToken[] = [...GPT_IMAGE_QUALITY_TOKENS, 'xhigh', 'max'];

/** Strips optional vendor namespace prefixes (e.g. `openai/gpt-image-2.5` -> `gpt-image-2.5`). */
function stripModelVendorPrefix(model: string): string {
  const normalized = model.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf('/');
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

/** Tokens this model family can send at all; mirrors the provider-side enum check. */
export function modelQualityTokens(model: string): ImageQualityToken[] {
  const id = stripModelVendorPrefix(model);
  if (/^gpt-image-2\.[5-9](?:-|$)/.test(id)) return GPT_IMAGE_25_QUALITY_TOKENS;
  if (/^gpt-image(?:-|$)|^chatgpt-image-latest$/.test(id)) return GPT_IMAGE_QUALITY_TOKENS;
  return LEGACY_QUALITY_TOKENS;
}

/** OpenAI Images models follow their own capability table instead of an administrator list. */
export function isOpenAIImageModel(model: string): boolean {
  return /^gpt-image(?:-|$)|^chatgpt-image-latest$/.test(stripModelVendorPrefix(model));
}

/**
 * Options offered to the user. An empty administrator list means "no restriction"
 * for OpenAI Images models — they fall back to the model capability set — while
 * every other model keeps the historical rule that nothing published means nothing offered.
 */
export function imageQualityOptions(provider: PublicProvider | undefined, model: string): ImageQualityToken[] {
  const published = provider?.imageOptions?.[model]?.qualities ?? [];
  const native = modelQualityTokens(model);
  if (!published.length) return isOpenAIImageModel(model) ? native : [];
  return published.filter(token => native.includes(token));
}

export interface ImageAdvancedParams {
  outputFormat?: ImageOutputFormat;
  outputCompression?: number;
  outputBackground?: ImageBackground;
  outputInputFidelity?: ImageInputFidelity;
  outputModeration?: ImageModeration;
}

/** 发送输出格式与有效压缩率；当选择 GPT-Image 模型时附带背景、参考保真与审核档位。 */
export function imageAdvancedChoices(
  params: ImageAdvancedParams,
  model?: string,
): Pick<GeneratePayload, 'outputFormat' | 'outputCompression' | 'background' | 'inputFidelity' | 'moderation'> {
  const gptImage = Boolean(model && isOpenAIImageModel(model));
  const background = gptImage && params.outputBackground && ['auto', 'opaque', 'transparent'].includes(params.outputBackground)
    ? params.outputBackground
    : undefined;
  const inputFidelity = gptImage && params.outputInputFidelity && ['low', 'high'].includes(params.outputInputFidelity)
    ? params.outputInputFidelity
    : undefined;
  const moderation = gptImage && params.outputModeration && ['auto', 'low'].includes(params.outputModeration)
    ? params.outputModeration
    : undefined;
  const rawFormat = params.outputFormat && ['png', 'jpeg', 'webp'].includes(params.outputFormat) ? params.outputFormat : undefined;
  const format: ImageOutputFormat | undefined = background === 'transparent' && rawFormat === 'jpeg' ? 'png' : rawFormat;
  const compression = format === 'jpeg' || format === 'webp' ? params.outputCompression : undefined;
  return {
    ...(format ? { outputFormat: format } : {}),
    ...(typeof compression === 'number' && Number.isInteger(compression) && compression >= 0 && compression <= 100 ? { outputCompression: compression } : {}),
    ...(background ? { background } : {}),
    ...(inputFidelity ? { inputFidelity } : {}),
    ...(moderation ? { moderation } : {}),
  };
}

/**
 * Drop stale task preferences that are no longer enabled for the selected model.
 */
export function imageOutputChoices(
  provider: PublicProvider | undefined,
  model: string,
  params: { outputResolution?: ImageOutputResolution; outputQuality?: ImageQualityToken } & ImageAdvancedParams,
): Pick<GeneratePayload, 'resolution' | 'quality' | 'outputFormat' | 'outputCompression' | 'background' | 'inputFidelity' | 'moderation'> {
  const allowed = provider?.imageOptions?.[model];
  const qualities = imageQualityOptions(provider, model);
  return {
    ...(params.outputResolution && allowed?.resolutions.includes(params.outputResolution) ? { resolution: params.outputResolution } : {}),
    ...(params.outputQuality && qualities.includes(params.outputQuality) ? { quality: params.outputQuality } : {}),
    ...imageAdvancedChoices(params, model),
  };
}

/** Reserved provider id of 推荐模型; the server routes it across channels. */
export const LOGICAL_PROVIDER = 'logical';

export function providerModelLabel(provider: Pick<PublicProvider, 'modelLabels'> | undefined, model: string): string {
  return provider?.modelLabels?.[model] || model;
}

export const getImageModelProviders = () =>
  api.get<PublicProvider[]>('/config/providers/image').then(r => r.data);

export const getVideoModelProviders = () =>
  api.get<PublicProvider[]>('/config/providers/video').then(r => r.data);

export const getUnifiedModelCatalog = () =>
  api.get<ModelCatalogView>('/config/catalog', { timeout: 10_000 }).then(r => r.data);
