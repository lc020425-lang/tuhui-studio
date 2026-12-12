import type { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { HttpError } from '../utils/httpError';
import { logger } from '../utils/logger';

export const IMAGE_ASPECT_RATIOS = ['1:1', '4:5', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9'] as const;
export type ImageAspectRatio = typeof IMAGE_ASPECT_RATIOS[number];
/**
 * `auto` / `xhigh` / `max` are the OpenAI Images native tokens (xhigh and max are
 * supported on gpt-image-2.5 and 2.6+); `standard` / `hd` stay as legacy aliases mapped per model.
 */
export type ImageQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'standard' | 'hd';
export const IMAGE_SCALES = ['1k', '2k', '4k'] as const;
export type ImageScale = typeof IMAGE_SCALES[number];
export interface ImageModelPreset {
  resolution?: '1k' | '2k' | '4k';
  resolutions?: ImageScale[];
  qualities?: ImageQuality[];
  applyQuality?: boolean;
  sizes: Partial<Record<ImageAspectRatio, { width: number; height: number }>>;
  quality: ImageQuality;
  strength?: number;
}
export type ImageModelPresets = Record<string, ImageModelPreset>;

const PRESET_PREFIX = 'image_model_presets:';
const QUALITIES: readonly string[] = ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'standard', 'hd'];

/**
 * Quality levels a model family can actually send. Support is a property of the
 * model, not of an administrator list: the admin can only narrow this set.
 * `null` means "not constrained", so unrelated vendors (dall-e, grok, 豆包 …) keep
 * their historical behaviour instead of inheriting OpenAI-only tokens.
 *
 * The provider keeps its own enum check as the last line of defence; that duplicate
 * is intentional so the preset module never depends on a provider transport.
 */
const GPT_IMAGE_25_QUALITIES: ImageQuality[] = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
const GPT_IMAGE_QUALITIES: ImageQuality[] = ['auto', 'low', 'medium', 'high'];

function normalizedModelBaseName(model: string): string {
  const normalized = model.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf('/');
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

export function isGrokImageModelFamily(model: string): boolean {
  return /^grok-(?:imagine-image|\d+(?:\.\d+)?-image)(?:-|$)/.test(normalizedModelBaseName(model));
}

function isDallE2Model(model: string): boolean {
  return normalizedModelBaseName(model) === 'dall-e-2';
}

export function isCodexImageModelFamily(model: string): boolean {
  return /^(?:(?:plus|team|pro)-)?codex-gpt-image-2$/.test(normalizedModelBaseName(model));
}

export function modelQualityCapability(model: string): ImageQuality[] | null {
  const normalized = normalizedModelBaseName(model);
  if (isCodexImageModelFamily(normalized)) return [...GPT_IMAGE_QUALITIES];
  if (/^gpt-image-2\.[5-9](?:-|$)/.test(normalized)) return [...GPT_IMAGE_25_QUALITIES];
  if (/^gpt-image(?:-|$)/.test(normalized) || normalized === 'chatgpt-image-latest') return [...GPT_IMAGE_QUALITIES];
  return null;
}

/**
 * `standard` / `hd` are legacy aliases mapped locally before the request is sent,
 * so they stay acceptable even though no capability list mentions them.
 */
const LEGACY_QUALITY_ALIASES: readonly string[] = ['standard', 'hd'];
/** The capability a legacy alias actually requests, so old configs keep working. */
const QUALITY_ALIAS_TARGET: Record<string, ImageQuality> = { standard: 'medium', hd: 'high' };

function qualitySelectionKey(quality: string): string {
  return QUALITY_ALIAS_TARGET[quality] ?? quality;
}

/** False only for a token this model family cannot send at all. */
export function modelSupportsQuality(model: string, quality: string): boolean {
  if (LEGACY_QUALITY_ALIASES.includes(quality)) return true;
  const capability = modelQualityCapability(model);
  return capability ? capability.includes(quality as ImageQuality) : true;
}
export const DEFAULT_SIZES = {
  '1:1': { width: 1024, height: 1024 },
  '4:5': { width: 1024, height: 1280 },
  '3:4': { width: 768, height: 1024 },
  '2:3': { width: 1024, height: 1536 },
  '9:16': { width: 864, height: 1536 },
  '4:3': { width: 1024, height: 768 },
  '3:2': { width: 1536, height: 1024 },
  '16:9': { width: 1536, height: 864 },
} satisfies ImageModelPreset['sizes'];

/** Upstream size tables. 4:5 is absent there and uses the same 16px area rule. */
export const IMAGE_SCALE_SIZES: Record<ImageScale, Record<ImageAspectRatio, { width: number; height: number }>> = {
  '1k': {
    '1:1': { width: 1024, height: 1024 },
    '4:5': { width: 912, height: 1136 },
    '3:4': { width: 768, height: 1024 },
    '2:3': { width: 1024, height: 1536 },
    '9:16': { width: 864, height: 1536 },
    '4:3': { width: 1024, height: 768 },
    '3:2': { width: 1536, height: 1024 },
    '16:9': { width: 1536, height: 864 },
  },
  '2k': {
    '1:1': { width: 2048, height: 2048 },
    '4:5': { width: 1824, height: 2288 },
    '3:4': { width: 1536, height: 2048 },
    '2:3': { width: 1360, height: 2048 },
    '9:16': { width: 1152, height: 2048 },
    '4:3': { width: 2048, height: 1536 },
    '3:2': { width: 2048, height: 1360 },
    '16:9': { width: 2048, height: 1152 },
  },
  '4k': {
    '1:1': { width: 2880, height: 2880 },
    '4:5': { width: 2576, height: 3216 },
    '3:4': { width: 2480, height: 3312 },
    '2:3': { width: 2336, height: 3520 },
    '9:16': { width: 2160, height: 3840 },
    '4:3': { width: 3312, height: 2480 },
    '3:2': { width: 3520, height: 2336 },
    '16:9': { width: 3840, height: 2160 },
  },
};

export function inferImageScale(model: string): ImageScale {
  const name = model.toLowerCase();
  if (/(?:^|[^a-z0-9])(?:4k|3840)(?:[^a-z0-9]|$)/.test(name)) return '4k';
  if (/(?:^|[^a-z0-9])(?:2k|2048)(?:[^a-z0-9]|$)/.test(name)) return '2k';
  return '1k';
}

export function inferImageQuality(model: string): ImageQuality {
  const name = model.toLowerCase();
  if (/(?:^|[^a-z0-9])(?:low|lq)(?:[^a-z0-9]|$)/.test(name)) return 'low';
  if (/(?:^|[^a-z0-9])hd(?:[^a-z0-9]|$)/.test(name)) return 'hd';
  if (/(?:^|[^a-z0-9])(?:high|hq)(?:[^a-z0-9]|$)/.test(name)) return 'high';
  if (isCodexImageModelFamily(model)) return 'auto';
  return 'medium';
}

export function imageSizesForScale(
  scale: ImageScale,
  ratios: readonly ImageAspectRatio[] = IMAGE_ASPECT_RATIOS,
): ImageModelPreset['sizes'] {
  return Object.fromEntries(ratios.map(ratio => [ratio, { ...IMAGE_SCALE_SIZES[scale][ratio] }]));
}

export function aspectRatioError(): string {
  return `aspectRatio must be ${IMAGE_ASPECT_RATIOS.join(', ')}`;
}

export function imageModelPresetsKey(provider: string): string {
  return `${PRESET_PREFIX}${provider}`;
}

export function isImageAspectRatio(value: unknown): value is ImageAspectRatio {
  return typeof value === 'string' && IMAGE_ASPECT_RATIOS.some(ratio => ratio === value);
}

export function customAspectRatioError(): string {
  return 'customAspectRatio must be width:height, with integer components from 1 to 1000 and a ratio between 1:3 and 3:1';
}

export function isCustomImageAspectRatio(value: unknown): value is string {
  if (typeof value !== 'string' || value !== value.trim() || !/^\d{1,4}:\d{1,4}$/.test(value)) return false;
  const [width, height] = value.split(':').map(Number);
  return width > 0 && width <= 1000 && height > 0 && height <= 1000
    && width / height >= 1 / 3 && width / height <= 3;
}

function objectValue(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, `${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function knownFields(value: Record<string, unknown>, fields: readonly string[], path: string): void {
  if (Object.keys(value).some(key => !fields.includes(key))) {
    throw new HttpError(400, `${path} contains an unknown field`);
  }
}

/** Strict on writes and reads: malformed stored settings must not silently enable ratios. */
export function validateImageModelPresets(value: unknown, models: readonly string[]): ImageModelPresets {
  const entries = Object.entries(objectValue(value, 'imagePresets')).map(([model, input]) => {
    if (!models.includes(model)) throw new HttpError(400, `imagePresets model ${model} is not configured`);
    const path = `imagePresets.${model}`;
    const preset = objectValue(input, path);
    knownFields(preset, ['sizes', 'quality', 'strength', 'resolution', 'applyQuality', 'resolutions', 'qualities'], path);
    if (preset.resolution !== undefined && !IMAGE_SCALES.includes(preset.resolution as ImageScale)) throw new HttpError(400, path + '.resolution must be 1k, 2k or 4k');
    if (preset.applyQuality !== undefined && typeof preset.applyQuality !== 'boolean') throw new HttpError(400, path + '.applyQuality must be a boolean');
    const choices = (field: 'resolutions' | 'qualities', allowed: readonly string[]) => {
      const value = preset[field];
      if (value === undefined) return undefined;
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !allowed.includes(item)) || new Set(value).size !== value.length) {
        throw new HttpError(400, `${path}.${field} must contain unique supported options`);
      }
      return allowed.filter(item => value.includes(item));
    };
    const resolutions = choices('resolutions', IMAGE_SCALES) as ImageScale[] | undefined;
    const qualities = choices('qualities', QUALITIES) as ImageQuality[] | undefined;
    for (const quality of [...(qualities ?? []), preset.quality as ImageQuality]) {
      if (!modelSupportsQuality(model, quality)) {
        throw new HttpError(400, `模型 ${model} 不支持画质 ${quality}`);
      }
    }
    const resolution = preset.resolution as ImageScale | undefined ?? resolutions?.[0];
    if (resolutions?.length && !resolutions.includes(resolution!)) throw new HttpError(400, `${path}.resolution must be one of the enabled resolutions`);
    if (qualities?.length && !qualities.includes(preset.quality as ImageQuality)) throw new HttpError(400, `${path}.quality must be one of the enabled qualities`);
    const sizes = objectValue(preset.sizes, `${path}.sizes`);
    knownFields(sizes, IMAGE_ASPECT_RATIOS, `${path}.sizes`);
    if (Object.keys(sizes).length === 0) throw new HttpError(400, `${path}.sizes requires at least one aspect ratio`);
    const validatedSizes = Object.fromEntries(Object.entries(sizes).map(([ratio, inputSize]) => {
      const size = objectValue(inputSize, `${path}.sizes.${ratio}`);
      knownFields(size, ['width', 'height'], `${path}.sizes.${ratio}`);
      for (const dimension of ['width', 'height']) {
        const number = size[dimension];
        if (typeof number !== 'number' || !Number.isInteger(number) || number < 256 || number > 4096) {
          throw new HttpError(400, `${path}.sizes.${ratio}.${dimension} must be an integer from 256 to 4096`);
        }
      }
      const width = size.width as number;
      const height = size.height as number;
      const [ratioW, ratioH] = ratio.split(':').map(Number);
      const expectedRatio = ratioW / ratioH;
      const actualRatio = width / height;
      if (
        (ratioW === ratioH && width !== height)
        || (ratioW > ratioH && width <= height)
        || (ratioW < ratioH && width >= height)
      ) {
        throw new HttpError(400, `${path}.sizes.${ratio} orientation does not match ${ratio}`);
      }
      if (Math.abs(actualRatio - expectedRatio) / expectedRatio > 0.05) {
        throw new HttpError(400, `${path}.sizes.${ratio} dimensions (${width}x${height}) deviate too far from ${ratio}`);
      }
      return [ratio, { width, height }];
    }));
    if (typeof preset.quality !== 'string' || !QUALITIES.includes(preset.quality)) {
      throw new HttpError(400, `${path}.quality must be auto, low, medium, high, xhigh, max, standard or hd`);
    }
    if (Object.prototype.hasOwnProperty.call(preset, 'strength')
      && (typeof preset.strength !== 'number' || !Number.isFinite(preset.strength) || preset.strength < 0.01 || preset.strength > 1)) {
      throw new HttpError(400, `${path}.strength must be between 0.01 and 1`);
    }
    return [model, {
      sizes: validatedSizes,
      ...(resolution !== undefined ? { resolution } : {}),
      ...(resolutions !== undefined ? { resolutions } : {}),
      ...(qualities !== undefined ? { qualities } : {}),
      ...(preset.applyQuality !== undefined ? { applyQuality: preset.applyQuality as boolean } : {}),
      quality: preset.quality as ImageQuality,
      ...(preset.strength !== undefined ? { strength: preset.strength as number } : {}),
    }] as const;
  });
  return Object.fromEntries(entries);
}

function readPresets(value: string | undefined, models?: readonly string[]): ImageModelPresets {
  if (value === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return validateImageModelPresets(parsed, models ?? Object.keys(objectValue(parsed, 'imagePresets')));
  } catch {
    throw new HttpError(500, 'Stored image presets are invalid; update this provider in admin settings');
  }
}

function readPresetsResilient(
  provider: string,
  value: string | undefined,
  models?: readonly string[],
  logDrift = true,
): { presets: ImageModelPresets; warning: string | null } {
  if (value === undefined) return { presets: {}, warning: null };
  try {
    return { presets: readPresets(value, models), warning: null };
  } catch {
    const salvaged: ImageModelPresets = {};
    const droppedKeys: string[] = [];
    try {
      const parsed: unknown = JSON.parse(value);
      const raw = objectValue(parsed, 'imagePresets');
      for (const [model, entry] of Object.entries(raw)) {
        if (models && !models.includes(model)) {
          droppedKeys.push(model);
          continue;
        }
        try {
          const valid = validateImageModelPresets({ [model]: entry }, [model]);
          salvaged[model] = valid[model];
        } catch {
          droppedKeys.push(model);
        }
      }
      const warning = droppedKeys.length > 0
        ? `渠道 ${provider} 存在失效或与当前模型列表不一致的预设项（${droppedKeys.join(', ')}），已自动隔离跳过；请在管理后台重新保存该渠道以清理持久化配置。`
        : `渠道 ${provider} 的预设数据异常，已降级为默认画幅与画质。`;
      if (logDrift) {
        logger.warn('Isolated invalid or drifted stored image presets for provider', {
          provider,
          droppedKeys,
          salvagedCount: Object.keys(salvaged).length,
        });
      }
      return { presets: salvaged, warning };
    } catch {
      const warning = `渠道 ${provider} 的预设 JSON 已损坏，已自动隔离并降级为默认参数，不影响其他渠道加载；请在管理后台重新保存该渠道。`;
      if (logDrift) {
        logger.warn('Isolated unreadable stored image presets JSON for provider', { provider });
      }
      return { presets: {}, warning };
    }
  }
}

export async function loadImageModelPresets(
  provider: string,
  models?: readonly string[],
  client: Pick<Prisma.TransactionClient, 'siteConfig'> = prisma,
): Promise<ImageModelPresets> {
  const record = await client.siteConfig.findUnique({
    where: { key: imageModelPresetsKey(provider) }, select: { value: true },
  });
  return readPresets(record?.value, models);
}

export async function loadProviderImagePresetsWithWarnings(
  configs: Array<{ provider: string; models: string[] }>,
): Promise<{ presets: Map<string, ImageModelPresets>; warnings: Map<string, string> }> {
  if (configs.length === 0) return { presets: new Map(), warnings: new Map() };
  const records = await prisma.siteConfig.findMany({
    where: { key: { in: configs.map(config => imageModelPresetsKey(config.provider)) } },
    select: { key: true, value: true },
  });
  const values = new Map(records.map(record => [record.key, record.value]));
  const presets = new Map<string, ImageModelPresets>();
  const warnings = new Map<string, string>();
  for (const config of configs) {
    const result = readPresetsResilient(
      config.provider,
      values.get(imageModelPresetsKey(config.provider)),
      config.models,
    );
    presets.set(config.provider, result.presets);
    if (result.warning) warnings.set(config.provider, result.warning);
  }
  return { presets, warnings };
}

export async function loadProviderImagePresets(configs: Array<{ provider: string; models: string[] }>) {
  const { presets } = await loadProviderImagePresetsWithWarnings(configs);
  return presets;
}

/** Call inside the same transaction as apiConfig. Omission preserves surviving models. */
export async function saveImageModelPresets(
  client: Pick<Prisma.TransactionClient, 'siteConfig'>,
  provider: string,
  models: readonly string[],
  submitted: unknown,
): Promise<void> {
  let presets: ImageModelPresets;
  if (submitted === undefined) {
    const existing = await client.siteConfig.findUnique({
      where: { key: imageModelPresetsKey(provider) },
      select: { value: true },
    });
    presets = readPresetsResilient(provider, existing?.value, models, false).presets;
  } else {
    presets = validateImageModelPresets(submitted, models);
  }
  for (const [model, preset] of Object.entries(presets)) {
    const isGrok = provider === 'grok' || isGrokImageModelFamily(model);
    if (!isGrok) continue;
    if (preset.resolution === '4k' || preset.resolutions?.includes('4k')) throw new HttpError(400, '此模型支持 1K、2K，请勿开放 4K');
    if (provider === 'grok' && preset.qualities?.length && !model.toLowerCase().includes('2.0')) throw new HttpError(400, '此模型未提供独立画质参数，请保持模型默认画质');
  }
  const key = imageModelPresetsKey(provider);
  if (Object.keys(presets).length === 0) {
    await client.siteConfig.deleteMany({ where: { key } });
  } else {
    const value = JSON.stringify(presets);
    await client.siteConfig.upsert({ where: { key }, update: { value }, create: { key, value } });
  }
}

function modelPreset(presets: ImageModelPresets, model: string): ImageModelPreset | undefined {
  return Object.prototype.hasOwnProperty.call(presets, model) ? presets[model] : undefined;
}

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

function simplifiedAspectRatio(ratioWidth: number, ratioHeight: number): string {
  const divisor = greatestCommonDivisor(ratioWidth, ratioHeight);
  return `${ratioWidth / divisor}:${ratioHeight / divisor}`;
}

export function imageAspectRatios(_provider: string, model: string, presets: ImageModelPresets): ImageAspectRatio[] {
  const preset = modelPreset(presets, model);
  if (preset) {
    const ratios = IMAGE_ASPECT_RATIOS.filter(ratio => preset.sizes[ratio] !== undefined);
    return isDallE2Model(model) ? ratios.filter(ratio => ratio === '1:1') : ratios;
  }
  // DALL-E 2 only emits square images across both built-in and custom channels.
  // Other adapters normalize requested pixel dimensions and reinforce aspect ratios upstream.
  return isDallE2Model(model) ? ['1:1'] : [...IMAGE_ASPECT_RATIOS];
}

export function resolveImageModelPreset(
  provider: string,
  model: string,
  aspectRatio: unknown,
  presets: ImageModelPresets,
): { width: number; height: number; quality: ImageQuality; strength?: number } {
  if (!isImageAspectRatio(aspectRatio)) throw new HttpError(400, aspectRatioError());
  if (!imageAspectRatios(provider, model, presets).includes(aspectRatio)) {
    throw new HttpError(400, `Aspect ratio ${aspectRatio} is not enabled for ${provider}/${model}`);
  }
  const preset = modelPreset(presets, model);
  const scale = inferImageScale(model);
  const size = preset
    ? preset.sizes[aspectRatio]!
    : scale === '1k' ? DEFAULT_SIZES[aspectRatio] : IMAGE_SCALE_SIZES[scale][aspectRatio];
  return { ...size, quality: preset?.quality ?? inferImageQuality(model), strength: preset?.strength };
}

export function resolveCustomImageModelPreset(
  model: string,
  customAspectRatio: unknown,
  presets: ImageModelPresets,
  scaleOverride?: ImageScale,
): { width: number; height: number; quality: ImageQuality; strength?: number } {
  if (!isCustomImageAspectRatio(customAspectRatio)) throw new HttpError(400, customAspectRatioError());
  const [ratioWidth, ratioHeight] = customAspectRatio.split(':').map(Number);
  if (isDallE2Model(model) && ratioWidth !== ratioHeight) {
    throw new HttpError(400, `Aspect ratio ${customAspectRatio} is not enabled for ${model}`);
  }
  const ratio = ratioWidth / ratioHeight;
  const preset = modelPreset(presets, model);
  const scale = scaleOverride ?? inferImageScale(model);
  const scaleSquare = IMAGE_SCALE_SIZES[scale]['1:1'];
  // Base custom-ratio pixel budget on the scale's 1:1 square (or the preset's 1:1 size when
  // available) so 1k presets don't inflate 1:1/custom shapes to 2:3's 1.57MP area.
  const configuredArea = scaleOverride
    ? scaleSquare.width * scaleSquare.height
    : preset?.sizes['1:1']
      ? preset.sizes['1:1'].width * preset.sizes['1:1'].height
      : preset
        ? Math.max(...Object.values(preset.sizes).map(size => size.width * size.height))
        : scaleSquare.width * scaleSquare.height;
  const maxPixels = 8294400;
  const area = Math.min(maxPixels, Math.max(configuredArea, 256 * 256 * Math.max(ratio, 1 / ratio)));
  const fit = Math.min(1, 3840 / Math.sqrt(area * Math.max(ratio, 1 / ratio)));
  let width = Math.max(256, Math.round(Math.sqrt(area * ratio) * fit / 16) * 16);
  let height = Math.max(256, Math.round(Math.sqrt(area / ratio) * fit / 16) * 16);
  width = Math.min(width, height * 3);
  height = Math.min(height, width * 3);
  if (width * height > maxPixels) {
    const pixelFit = Math.sqrt(maxPixels / (width * height));
    width = Math.floor(width * pixelFit / 16) * 16;
    height = Math.floor(height * pixelFit / 16) * 16;
  }
  return { width, height, quality: preset?.quality ?? inferImageQuality(model), strength: preset?.strength };
}

/**
 * User-selectable output options. Quality follows the model capability, narrowed by
 * an explicit administrator list (never widened by it); an empty list means "no
 * narrowing". Resolutions keep their old meaning: an empty list offers no scale
 * choice at all, which is what protects models that must not be asked for 4K.
 */
export function imageOutputOptions(model: string, presets: ImageModelPresets) {
  const preset = modelPreset(presets, model);
  const resolutions = (preset?.resolutions ?? []).filter(scale => !(isGrokImageModelFamily(model) && scale === '4k'));
  return { resolutions, qualities: selectableQualities(model, preset) };
}

function selectableQualities(model: string, preset: ImageModelPreset | undefined): ImageQuality[] {
  const capability = modelQualityCapability(model);
  const configured = preset?.qualities ?? [];
  if (configured.length === 0) return capability ?? [];
  if (!capability) return [...configured];
  // Legacy aliases count as their target level, so an old list never narrows to nothing.
  const configuredKeys = new Set(configured.map(qualitySelectionKey));
  const narrowed = capability.filter(quality => configuredKeys.has(quality));
  // An empty intersection would leave the model with no selectable quality at all.
  return narrowed.length > 0 ? narrowed : capability;
}

export function validateUserImageOutputChoices(model: string, presets: ImageModelPresets, choices: { resolution?: ImageScale; quality?: string }): void {
  if (choices.resolution !== undefined && !IMAGE_SCALES.includes(choices.resolution)) throw new HttpError(400, 'resolution must be 1k, 2k or 4k');
  // 三种错误必须能区分：参数本身非法 / 该模型不支持 / 管理员显式收窄掉了。
  if (choices.quality !== undefined) {
    const quality = choices.quality;
    if (!QUALITIES.includes(quality)) throw new HttpError(400, `Unsupported image quality: ${quality}`);
    const capability = modelQualityCapability(model);
    // `standard` / `hd` are legacy aliases mapped locally, so they survive here even
    // though no capability list mentions them; only genuinely impossible tokens fail.
    if (capability && !modelSupportsQuality(model, quality)) {
      throw new HttpError(400, `模型 ${model} 不支持画质 ${quality}（可用：${capability.join('、')}）`);
    }
    const narrowed = modelPreset(presets, model)?.qualities ?? [];
    if (narrowed.length > 0) {
      const selectable = selectableQualities(model, modelPreset(presets, model));
      if (!selectable.includes(qualitySelectionKey(quality) as ImageQuality)) {
        throw new HttpError(400, `该模型的此画质未被启用（可用：${selectable.join('、')}）`);
      }
    }
  }
  if (isGrokImageModelFamily(model) && choices.resolution === '4k') {
    throw new HttpError(400, '此模型支持 1K、2K，请选择支持 4K 的模型');
  }
  const allowed = imageOutputOptions(model, presets);
  if (choices.resolution !== undefined && !allowed.resolutions.includes(choices.resolution)) throw new HttpError(400, '管理员未开放该模型的此清晰度，请选择已开放的参数或模型默认');
}

/** Legacy pixel requests must use a configured default or an explicitly enabled output size. */
export function validateLegacyImageOutputChoices(provider: string, model: string, presets: ImageModelPresets, choices: { width: number; height: number; quality?: string }): void {
  const configured = modelPreset(presets, model);
  if (choices.quality !== undefined && choices.quality !== (configured?.quality ?? 'standard')) {
    validateUserImageOutputChoices(model, presets, { quality: choices.quality });
  }
  const isGrok = provider === 'grok' || isGrokImageModelFamily(model);
  const sizes = imageAspectRatios(provider, model, presets).flatMap(ratio => {
    const base = resolveUserImageModelPreset(provider, model, ratio, undefined, presets, {});
    return [base, ...imageOutputOptions(model, presets).resolutions.filter(scale => !isGrok || scale !== '4k').map(scale => IMAGE_SCALE_SIZES[scale][ratio])];
  });
  if (!sizes.some(size => size.width === choices.width && size.height === choices.height)) {
    throw new HttpError(400, '该出图尺寸未由管理员开放，请刷新模型参数后重试');
  }
}

/** Omitted fields use saved defaults; explicit overrides must be administrator-approved. */
export function resolveUserImageModelPreset(provider: string, model: string, aspectRatio: unknown, customAspectRatio: unknown, presets: ImageModelPresets, choices: { resolution?: ImageScale; quality?: string }) {
  validateUserImageOutputChoices(model, presets, choices);
  const preset = modelPreset(presets, model);
  const isGrok = provider === 'grok' || isGrokImageModelFamily(model);
  const resolution = choices.resolution ?? preset?.resolution;
  if (isGrok && resolution === '4k') throw new HttpError(400, '此模型支持 1K、2K，请选择支持 4K 的模型');
  if (provider === 'grok' && choices.quality !== undefined && !model.toLowerCase().includes('2.0')) throw new HttpError(400, '此模型未提供独立画质参数，请选择模型默认画质');
  const allowedRatios = imageAspectRatios(provider, model, presets);
  if (customAspectRatio !== undefined) {
    if (!isCustomImageAspectRatio(customAspectRatio)) throw new HttpError(400, customAspectRatioError());
    const [ratioW, ratioH] = customAspectRatio.split(':').map(Number);
    const simplified = simplifiedAspectRatio(ratioW, ratioH);
    if (allowedRatios.length === 0) {
      throw new HttpError(400, `Aspect ratio ${customAspectRatio} is not enabled for ${provider}/${model}`);
    }
    if (isDallE2Model(model) && ratioW !== ratioH) {
      throw new HttpError(400, `Aspect ratio ${customAspectRatio} is not enabled for ${provider}/${model}`);
    }
    if (isImageAspectRatio(simplified) && !allowedRatios.includes(simplified)) {
      throw new HttpError(400, `Aspect ratio ${simplified} is not enabled for ${provider}/${model}`);
    }
  }
  const ratio = aspectRatio ?? allowedRatios[0];
  const base = customAspectRatio !== undefined ? resolveCustomImageModelPreset(model, customAspectRatio, presets) : resolveImageModelPreset(provider, model, ratio, presets);
  const shouldApplyScale = Boolean(choices.resolution && (!preset || choices.resolution !== preset.resolution));
  let size = { width: base.width, height: base.height };
  if (shouldApplyScale && choices.resolution) {
    size = customAspectRatio !== undefined
      ? resolveCustomImageModelPreset(model, customAspectRatio, presets, choices.resolution)
      : IMAGE_SCALE_SIZES[choices.resolution][ratio as ImageAspectRatio];
  }
  return { ...base, ...size, quality: (choices.quality ?? base.quality) as ImageQuality };
}
