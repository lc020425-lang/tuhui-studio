import { IMAGE_ASPECT_RATIOS, isCodexImageModel, isOpenAIImageModel, modelQualityTokens } from '../../api';
import type { CustomApiProtocol, ImageAspectRatio, ImageModelPreset, ImageQualityToken, LanguageApiProtocol, ModelCapabilities, CapabilityVerification } from '../../api';

export interface ProviderRow {
  provider: string; apiKey: string; apiKeyConfigured?: boolean; apiKeyHint?: string; clearApiKey?: boolean; isActive: boolean; models: string[]; baseUrl?: string;
  apiProtocol?: CustomApiProtocol; proxyUrl?: string; proxyConfigured?: boolean; clearProxyUrl?: boolean;
  displayName?: string; kind?: 'built-in' | 'custom'; capabilities?: Record<string, ModelCapabilities>;
  imagePresets?: Record<string, ImageModelPreset>;
  capabilityVerification?: Record<string, CapabilityVerification>;
}
export type MediaModelGroup = 'image' | 'video';
export type ProviderGroup = MediaModelGroup | 'language';
export const MAX_PROVIDER_MODELS = 100;
export const uniqueModels = (models: string[]) => [...new Set(models)];
export const IMAGE_PRESET_QUALITIES: Array<{ value: ImageModelPreset['quality']; label: string }> = [
  { value: 'auto', label: '自动（auto）' },
  { value: 'low', label: '低（low）' }, { value: 'medium', label: '中（medium）' },
  { value: 'high', label: '高（high）' }, { value: 'xhigh', label: '超高（xhigh）' },
  { value: 'max', label: '最高（max）' }, { value: 'standard', label: '标准（standard）' },
  { value: 'hd', label: '高清（hd）' },
];
export const IMAGE_SCALES = ['1k', '2k', '4k'] as const;
export type ImageScale = typeof IMAGE_SCALES[number];
export const IMAGE_SCALE_OPTIONS: Array<{ value: ImageScale; label: string }> = [
  { value: '1k', label: '1K' },
  { value: '2k', label: '2K（1:1 为 2048×2048）' },
  { value: '4k', label: '4K（1:1 为 2880×2880）' },
];
type PixelSize = { width: number; height: number };
/** Keep aligned with backend IMAGE_SCALE_SIZES. 4:5 uses the upstream 16px area rule. */
export const IMAGE_SCALE_SIZES: Record<ImageScale, Record<ImageAspectRatio, PixelSize>> = {
  '1k': {
    '1:1': { width: 1024, height: 1024 }, '4:5': { width: 912, height: 1136 },
    '3:4': { width: 768, height: 1024 }, '2:3': { width: 1024, height: 1536 },
    '9:16': { width: 864, height: 1536 }, '4:3': { width: 1024, height: 768 },
    '3:2': { width: 1536, height: 1024 }, '16:9': { width: 1536, height: 864 },
  },
  '2k': {
    '1:1': { width: 2048, height: 2048 }, '4:5': { width: 1824, height: 2288 },
    '3:4': { width: 1536, height: 2048 }, '2:3': { width: 1360, height: 2048 },
    '9:16': { width: 1152, height: 2048 }, '4:3': { width: 2048, height: 1536 },
    '3:2': { width: 2048, height: 1360 }, '16:9': { width: 2048, height: 1152 },
  },
  '4k': {
    '1:1': { width: 2880, height: 2880 }, '4:5': { width: 2576, height: 3216 },
    '3:4': { width: 2480, height: 3312 }, '2:3': { width: 2336, height: 3520 },
    '9:16': { width: 2160, height: 3840 }, '4:3': { width: 3312, height: 2480 },
    '3:2': { width: 3520, height: 2336 }, '16:9': { width: 3840, height: 2160 },
  },
};
export function inferImageScale(model: string): ImageScale {
  const name = model.toLowerCase();
  if (/(?:^|[^a-z0-9])(?:4k|3840)(?:[^a-z0-9]|$)/.test(name)) return '4k';
  if (/(?:^|[^a-z0-9])(?:2k|2048)(?:[^a-z0-9]|$)/.test(name)) return '2k';
  return '1k';
}
export function inferImageQuality(model: string): ImageModelPreset['quality'] {
  if (isOpenAIImageModel(model)) return 'auto';
  const name = model.toLowerCase();
  if (/(?:^|[^a-z0-9])(?:low|lq)(?:[^a-z0-9]|$)/.test(name)) return 'low';
  if (/(?:^|[^a-z0-9])hd(?:[^a-z0-9]|$)/.test(name)) return 'hd';
  if (/(?:^|[^a-z0-9])(?:high|hq)(?:[^a-z0-9]|$)/.test(name)) return 'high';
  return 'medium';
}
export function imageSizesForScale(scale: ImageScale, ratios: readonly ImageAspectRatio[]): ImageModelPreset['sizes'] {
  return Object.fromEntries(ratios.map(ratio => [ratio, { ...IMAGE_SCALE_SIZES[scale][ratio] }]));
}
export function imageScaleFromSizes(sizes: ImageModelPreset['sizes']): ImageScale | null {
  const square = sizes['1:1'];
  if (!square) return null;
  return IMAGE_SCALES.find(scale => {
    const expected = IMAGE_SCALE_SIZES[scale]['1:1'];
    return square.width === expected.width && square.height === expected.height;
  }) ?? null;
}
function stripVendorPrefix(model: string): string {
  const normalized = model.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf('/');
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

const LEGACY_QUALITY_ALIASES: readonly ImageQualityToken[] = ['standard', 'hd'];

export function isGrokImageModel(provider: Pick<ProviderRow, 'provider'>, model: string): boolean {
  const normalized = stripVendorPrefix(model);
  return provider.provider === 'grok' || /^grok(?:[-_.]|$)/.test(normalized);
}

export function allowedPresetQualityOptions(model: string): Array<{ value: ImageModelPreset['quality']; label: string }> {
  const native = modelQualityTokens(model);
  return IMAGE_PRESET_QUALITIES.filter(option => native.includes(option.value));
}

export const allowedImageAspectRatios = (_provider: ProviderRow, model: string): readonly ImageAspectRatio[] =>
  stripVendorPrefix(model) === 'dall-e-2' ? ['1:1'] : IMAGE_ASPECT_RATIOS;

export function defaultImagePreset(provider: ProviderRow, model: string): ImageModelPreset {
  const quality = inferImageQuality(model);
  const nativeOpenAI = provider.kind !== 'custom' && provider.provider === 'openai';
  const normalized = stripVendorPrefix(model);
  if (normalized === 'dall-e-2') return { sizes: { '1:1': { width: 1024, height: 1024 } }, quality };
  if (isCodexImageModel(normalized)) {
    return {
      sizes: imageSizesForScale('1k', allowedImageAspectRatios(provider, model)),
      resolution: '1k',
      resolutions: ['1k', '2k', '4k'],
      quality: 'auto',
    };
  }
  if (nativeOpenAI && (/^gpt-image-1(?:[.-]|$)/.test(normalized) || normalized === 'chatgpt-image-latest')) {
    return {
      sizes: {
        '1:1': { width: 1024, height: 1024 },
        '3:2': { width: 1536, height: 1024 },
        '2:3': { width: 1024, height: 1536 },
      },
      quality,
    };
  }
  return { sizes: imageSizesForScale(inferImageScale(model), allowedImageAspectRatios(provider, model)), quality };
}

function validateImagePreset(provider: ProviderRow, model: string, preset: ImageModelPreset) {
  const ratios = Object.keys(preset.sizes) as ImageAspectRatio[];
  if (!ratios.length) throw new Error(`${model}：至少启用一个出图比例`);
  for (const ratio of ratios) {
    if (!allowedImageAspectRatios(provider, model).includes(ratio)) throw new Error(`${model}：不支持出图比例 ${ratio}`);
    const size = preset.sizes[ratio];
    for (const dimension of ['width', 'height'] as const) {
      const value = size?.[dimension];
      if (value === undefined || !Number.isInteger(value) || value < 256 || value > 4096) {
        throw new Error(`${model} ${ratio} 的${dimension === 'width' ? '宽度' : '高度'}必须为 256–4096 的整数`);
      }
    }
  }
  const supportedQualities = modelQualityTokens(model);
  const isQualitySupported = (token: ImageQualityToken) =>
    supportedQualities.includes(token) || LEGACY_QUALITY_ALIASES.includes(token);
  if (!IMAGE_PRESET_QUALITIES.some(option => option.value === preset.quality) || !isQualitySupported(preset.quality)) {
    throw new Error(`${model}：请选择有效的画质`);
  }
  if (preset.resolutions !== undefined && (!Array.isArray(preset.resolutions) || preset.resolutions.some(value => !IMAGE_SCALES.includes(value)) || new Set(preset.resolutions).size !== preset.resolutions.length)) throw new Error(`${model}：请选择有效且不重复的可选清晰度`);
  if (isGrokImageModel(provider, model) && (preset.resolution === '4k' || preset.resolutions?.includes('4k'))) {
    throw new Error(`${model}：Grok 模型仅支持 1K、2K，请勿开放 4K`);
  }
  if (preset.qualities !== undefined && (!Array.isArray(preset.qualities) || preset.qualities.some(value => !IMAGE_PRESET_QUALITIES.some(option => option.value === value) || !isQualitySupported(value)) || new Set(preset.qualities).size !== preset.qualities.length)) throw new Error(`${model}：请选择有效且不重复的可选画质`);
  if (preset.resolutions?.length && (!preset.resolution || !preset.resolutions.includes(preset.resolution))) throw new Error(`${model}：默认清晰度必须在开放选项内`);
  if (preset.qualities?.length && !preset.qualities.includes(preset.quality)) throw new Error(`${model}：默认画质必须在开放选项内`);
  if (preset.strength !== undefined && (!Number.isFinite(preset.strength) || preset.strength < 0.01 || preset.strength > 1)) {
    throw new Error(`${model}：图生图强度必须在 0.01–1 之间，或留空使用上游默认值`);
  }
}

/** Fill image defaults only in the image editor; omission in other groups must not clear saved presets. */
export function imagePresetsForSave(provider: ProviderRow, group: ProviderGroup): ProviderRow['imagePresets'] {
  if (group !== 'image' && provider.imagePresets === undefined) return undefined;
  const presets = Object.fromEntries(Object.entries(provider.imagePresets || {}).filter(([model]) => provider.models.includes(model)));
  if (group === 'image') {
    for (const model of provider.models) {
      if (provider.kind === 'custom' && !modelSupportsGroup(provider.capabilities?.[model], 'image')) continue;
      presets[model] = presets[model] ?? defaultImagePreset(provider, model);
      validateImagePreset(provider, model, presets[model]);
    }
  }
  return presets;
}
export const LANGUAGE_API_PROTOCOL_OPTIONS: Array<{ value: LanguageApiProtocol; label: string }> = [
  { value: 'openai-messages', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'openai-completions', label: 'OpenAI Completions' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'google-gemini', label: 'Gemini generateContent' },
];
export const apiProtocolOptions = (group: ProviderGroup): Array<{ value: CustomApiProtocol; label: string }> => group === 'language' ? LANGUAGE_API_PROTOCOL_OPTIONS : group === 'image' ? [
  { value: 'openai-images', label: 'OpenAI Images（图像接口）' },
  { value: 'openai-chat', label: 'OpenAI Chat Completions（聊天接口）' },
  { value: 'gemini', label: 'Gemini generateContent（原生接口）' },
] : [
  { value: 'openai-video', label: 'OpenAI / 通用视频（Seedance / Wan / Sora / Veo）' },
  { value: 'grok-video', label: 'Grok / xAI Video（Grok 视频 + 编辑）' },
  { value: 'gemini-video', label: 'Gemini Omni 原生视频（4K / 40s 续写 / 编辑）' },
  { value: 'agnes-video', label: 'Agnes / 开源视频（帧数 / 关键帧）' },
];
export const defaultApiProtocol = (group: ProviderGroup): CustomApiProtocol => apiProtocolOptions(group)[0].value;
export type VideoApiProtocol = 'openai-video' | 'grok-video' | 'gemini-video' | 'agnes-video';
export interface VideoProtocolMeta {
  id: VideoApiProtocol;
  shortLabel: string;
  endpoint: string;
  modelsHint: string;
  modes: string[];
  note: string;
}
export const VIDEO_PROTOCOL_META: Record<VideoApiProtocol, VideoProtocolMeta> = {
  'openai-video': {
    id: 'openai-video',
    shortLabel: 'OpenAI 通用视频',
    endpoint: 'POST /v1/videos/generations · /v1/videos',
    modelsHint: 'Seedance 2.0/2.5、Wan 3.0、Sora、Veo、Kling、Hailuo、Vidu',
    modes: ['文生视频', '图生视频', '首尾帧', '多图参考', '原生音效', '锁定机位'],
    note: '标准聚合/OpenAI 异步视频接口；支持 Seedance/Wan 原生音效、锁定机位与随机种子。',
  },
  'grok-video': {
    id: 'grok-video',
    shortLabel: 'Grok / xAI Video',
    endpoint: 'POST /v1/videos/generations · /v1/videos/edits',
    modelsHint: 'grok-imagine-video-1.5、grok-imagine-video-1.5-lite、grok-imagine-video',
    modes: ['文生视频', '图生视频', '首尾帧', '多图参考', '视频编辑', '视频续写', '原生音效'],
    note: 'xAI 原生视频接口；1.5 支持 1080p 与 9 比例及最多 14 图参考，grok-imagine-video 支持视频编辑（≤8.7s）。',
  },
  'gemini-video': {
    id: 'gemini-video',
    shortLabel: 'Gemini Omni 视频',
    endpoint: 'POST /v1beta/interactions · /upload/v1beta/files',
    modelsHint: 'gemini-omni-1.2-flash、gemini-omni-1.1-flash、gemini-omni-flash-preview',
    modes: ['文生视频', '图生视频', '首尾帧', '多图参考', '视频编辑', '视频续写', '原生 4K'],
    note: 'Google 官方 Interactions + Files 原生视频协议；支持最高 4K、首尾帧、多轮无损编辑与 40 秒长视频续写。',
  },
  'agnes-video': {
    id: 'agnes-video',
    shortLabel: 'Agnes 开源视频',
    endpoint: 'POST /v1/video/generations',
    modelsHint: 'Wan 2.1 等自建 Agnes / 开源视频服务',
    modes: ['文生视频', '图生视频', '关键帧'],
    note: '按帧数、帧率、推理步数与随机种子控制的开源视频协议。',
  },
};
export const videoProtocolMeta = (protocol: string | undefined): VideoProtocolMeta =>
  protocol === 'grok-video'
    ? VIDEO_PROTOCOL_META['grok-video']
    : protocol === 'gemini-video'
      ? VIDEO_PROTOCOL_META['gemini-video']
      : protocol === 'agnes-video'
        ? VIDEO_PROTOCOL_META['agnes-video']
        : VIDEO_PROTOCOL_META['openai-video'];
export const suggestedVideoApiProtocol = (model: string): VideoApiProtocol => {
  const name = model.trim().toLowerCase();
  if (/grok[-_.]?imagine[-_.]?video/i.test(name)) return 'grok-video';
  if (/gemini[-_.]?omni|genie[-_.]?\d/i.test(name)) return 'gemini-video';
  if (/(seedance|wan[-_.]?3|sora|veo|kling|hailuo|vidu|runway|luma|jimeng|pixverse|minimax.*video)/i.test(name)) {
    return 'openai-video';
  }
  return 'agnes-video';
};
export function videoModelProtocolCheck(model: string, protocol: string | undefined): {
  matched: boolean;
  recommended: VideoApiProtocol;
  recommendedLabel: string;
} {
  const name = model.trim().toLowerCase();
  const current: VideoApiProtocol =
    protocol === 'grok-video'
      ? 'grok-video'
      : protocol === 'gemini-video'
        ? 'gemini-video'
        : protocol === 'agnes-video'
          ? 'agnes-video'
          : 'openai-video';
  if (/grok[-_.]?imagine[-_.]?video/i.test(name)) {
    return {
      matched: current === 'grok-video',
      recommended: 'grok-video',
      recommendedLabel: VIDEO_PROTOCOL_META['grok-video'].shortLabel,
    };
  }
  if (/gemini[-_.]?omni|genie[-_.]?\d/i.test(name)) {
    return {
      matched: current === 'gemini-video',
      recommended: 'gemini-video',
      recommendedLabel: VIDEO_PROTOCOL_META['gemini-video'].shortLabel,
    };
  }
  if (/(seedance|wan[-_.]?3|sora|veo|kling|hailuo|vidu|runway|luma|jimeng|pixverse|minimax.*video)/i.test(name)) {
    return {
      matched: current === 'openai-video',
      recommended: 'openai-video',
      recommendedLabel: VIDEO_PROTOCOL_META['openai-video'].shortLabel,
    };
  }
  if (/(wan[-_.]?2|agnes|cogvideo|hunyuan)/i.test(name)) {
    const ok = current === 'agnes-video' || current === 'openai-video';
    return {
      matched: ok,
      recommended: 'agnes-video',
      recommendedLabel: VIDEO_PROTOCOL_META['agnes-video'].shortLabel,
    };
  }
  return {
    matched: current !== 'grok-video' && current !== 'gemini-video',
    recommended: 'openai-video',
    recommendedLabel: VIDEO_PROTOCOL_META['openai-video'].shortLabel,
  };
}
export function videoModelSpecSummary(model: string, protocol: string | undefined): string {
  const name = model.trim().toLowerCase();
  if (/gemini[-_.]?omni|genie[-_.]?\d/.test(name)) return '最高 4K · 3–10s · 多轮编辑 & 40s 续写';
  if (/^grok[-_.]?imagine[-_.]?video$/.test(name)) return '最高 720p · 1–15s · 支持视频编辑';
  if (/grok[-_.]?imagine[-_.]?video[-_.]?1\.5/.test(name)) return '最高 1080p · 1–15s · 9 比例 · 原生音效';
  if (/seedance-2\.5-480p/.test(name)) return '480p 专用 · 1–15s · 原生音效';
  if (/seedance-2\.5-720p/.test(name)) return '最高 720p · 1–15s · 最多 14 图';
  if (/seedance-2\.0/.test(name)) return '最高 720p · 1–12s · 最多 9 图';
  if (/wan-3\.0.*30s/.test(name)) return '最高 720p · 1–30s · 原生音效';
  if (/wan-3\.0.*1080/.test(name)) return '最高 1080p · 1–15s · 原生音效';
  if (/wan-3\.0/.test(name)) return '最高 1080p · 1–15s · 原生音效';
  if (protocol === 'agnes-video') return '帧数 · 帧率 · 关键帧';
  return '文生 / 图生 / 首尾帧 / 多图参考';
}
export function providerProtocolShortLabel(provider: ProviderRow, groups: ProviderGroup[]): string | null {
  if (provider.kind !== 'custom' || !provider.apiProtocol) return null;
  if (groups.includes('video')) return videoProtocolMeta(provider.apiProtocol).shortLabel;
  if (groups.includes('image')) {
    if (provider.apiProtocol === 'openai-images') return 'OpenAI Images';
    if (provider.apiProtocol === 'openai-chat') return 'OpenAI Chat 绘图';
    if (provider.apiProtocol === 'gemini') return 'Gemini 原生';
  }
  return null;
}
export function modelNameMatchesGroup(model: string, group: ProviderGroup): boolean {
  const name = model.trim().toLowerCase();
  if (!name) return false;
  if (group === 'language') return !modelNameMatchesGroup(name, 'image') && !modelNameMatchesGroup(name, 'video');
  if (group === 'video') return /(video|veo|sora|kling|runway|wan[-_.]?\d|hailuo|minimax.*video|seedance|vidu|luma|grok[-_.]?imagine[-_.]?video|gemini[-_.]?omni|genie[-_.]?\d)/i.test(name);
  return isCodexImageModel(name)
    || /(^|[-_./])(image|images|imagen|img|flux|sdxl|stable[-_.]?diffusion|seedream|dall[-_.]?e|nano[-_.]?banana|gpt[-_.]?image|qwen[-_.]?image|kolors|recraft|ideogram|hidream|playground)([-_.]|$)/i.test(name)
    || /image[-_.]?(generation|preview|edit|editing)/i.test(name);
}
export function modelSupportsGroup(capability: ModelCapabilities | undefined, group: ProviderGroup) {
  if (group === 'language') return capability?.text === true || capability?.multimodal === true;
  if (!capability) return group === 'image';
  return group === 'image' ? capability.textToImage === true || capability.imageToImage === true
    : capability.textToVideo === true || capability.imageToVideo === true || capability.keyframes === true;
}
export function providerBelongsToGroup(provider: ProviderRow, group: MediaModelGroup) {
  if (provider.kind !== 'custom') return group === 'image';
  if (provider.models.some(model => modelSupportsGroup(provider.capabilities?.[model], group))) return true;
  return provider.models.length === 0 && apiProtocolOptions(group).some(option => option.value === (provider.apiProtocol || 'openai-images'));
}
export const defaultCapabilities = (group: ProviderGroup): ModelCapabilities => group === 'language'
  ? { textToImage: false, imageToImage: false, strength: false, text: true, multimodal: true }
  : group === 'image'
    ? { textToImage: true, imageToImage: false, strength: false, maskEditing: false, textToVideo: false, imageToVideo: false, keyframes: false }
    : { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true, keyframes: false };

/** 协议只提供基础动作默认值；语言模型的附加能力与验证记录按模型配置。 */
export function capabilitiesForProtocol(protocol: string | undefined, group: ProviderGroup): ModelCapabilities {
  if (group === 'language') {
    return { textToImage: false, imageToImage: false, strength: false, text: true, multimodal: true };
  }
  if (group === 'video') {
    return protocol === 'agnes-video'
      ? { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true, keyframes: true }
      : { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true, keyframes: false };
  }
  if (protocol === 'openai-images') {
    return { textToImage: true, imageToImage: true, strength: true, maskEditing: true };
  }
  if (protocol === 'gemini') {
    return { textToImage: true, imageToImage: true, strength: false, maskEditing: false };
  }
  return { textToImage: true, imageToImage: false, strength: false, maskEditing: false };
}

/** Short labels for the protocol note shown above the model list. */
export function protocolCapabilityLabels(protocol: string | undefined, group: ProviderGroup): string[] {
  if (group === 'video') {
    return videoProtocolMeta(protocol).modes;
  }
  const capabilities = capabilitiesForProtocol(protocol, group);
  const labels: Array<[keyof ModelCapabilities, string]> = group === 'language'
    ? [['text', '文本'], ['multimodal', '看图']]
    : [['textToImage', '文生图'], ['imageToImage', '图生图'], ['strength', '强度'], ['maskEditing', '蒙版改图']];
  return labels.filter(([key]) => capabilities[key] === true).map(([, label]) => label);
}

export const PROVIDER_GROUP_LABELS: Record<ProviderGroup, string> = { language: '语言', image: '绘图', video: '视频' };
export const PROVIDER_FILTER_LABELS: Record<ProviderGroup, string> = { language: '语言模型', image: '绘图模型', video: '视频模型' };

export interface ProviderIssue {
  code: 'missing-key' | 'missing-base-url' | 'no-models';
  label: string;
}

/** Problems that block a user from actually generating, surfaced in the list row. */
export function providerIssues(provider: ProviderRow): ProviderIssue[] {
  if (!provider.isActive) return [];
  const issues: ProviderIssue[] = [];
  const hasKey = Boolean(provider.apiKey.trim() || provider.apiKeyConfigured);
  if (!hasKey) issues.push({ code: 'missing-key', label: '缺 Key' });
  if (provider.kind === 'custom' && !provider.baseUrl?.trim()) issues.push({ code: 'missing-base-url', label: '缺 Base URL' });
  if (!provider.models.length) issues.push({ code: 'no-models', label: '未选模型' });
  return issues;
}

/** Keep the read view free of full URLs; the editor shows the complete value. */
export function providerHost(provider: ProviderRow): string {
  const url = provider.baseUrl?.trim();
  if (!url) return '官方地址';
  try {
    return new URL(url).host || url;
  } catch {
    return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0] || url;
  }
}

export function providerModelSummary(provider: ProviderRow): string {
  const models = provider.models;
  if (!models.length) return '尚未选择模型';
  const preview = models.slice(0, 2).join('、');
  return models.length > 2 ? `${models.length} 个模型 · ${preview} +${models.length - 2}` : `${models.length} 个模型 · ${preview}`;
}

export function providerConnectionSummary(provider: ProviderRow): string {
  const parts = [providerHost(provider)];
  parts.push(provider.apiKey.trim() || provider.apiKeyConfigured ? 'Key 已配置' : 'Key 未配置');
  if (provider.proxyUrl?.trim() || provider.proxyConfigured) parts.push('代理 已配置');
  return parts.join(' · ');
}

/** One collapsed line per model in the editor; expanded rows show the real controls. */
export function imagePresetSummary(provider: ProviderRow, model: string): string {
  const preset = provider.imagePresets?.[model] ?? defaultImagePreset(provider, model);
  const ratios = Object.keys(preset.sizes);
  const ratioText = ratios.length > 3 ? `${ratios.slice(0, 3).join(' · ')} +${ratios.length - 3}` : ratios.join(' · ');
  const scale = preset.resolution ?? imageScaleFromSizes(preset.sizes);
  return [ratioText, scale ? scale.toUpperCase() : '自定义尺寸', preset.quality].filter(Boolean).join(' · ');
}

/** Every capability the merged row can serve; a provider is listed once, not once per group. */
export function providerGroupTags(provider: ProviderRow, groups: Iterable<ProviderGroup>): ProviderGroup[] {
  const tags = new Set(groups);
  if (!tags.size && provider.kind !== 'custom') tags.add('image');
  return (['language', 'image', 'video'] as const).filter(group => tags.has(group));
}

/** Remove only this group's capabilities; a multi-group model must survive in its other group. */
export function toggleProviderModel(provider: ProviderRow, model: string, group: ProviderGroup): ProviderRow {
  const custom = provider.kind === 'custom';
  const checked = provider.models.includes(model) && (!custom || group === 'language' || modelSupportsGroup(provider.capabilities?.[model], group));
  if (!checked && !provider.models.includes(model) && provider.models.length >= MAX_PROVIDER_MODELS) return provider;
  const capabilities = { ...provider.capabilities };
  let models = [...provider.models];
  if (checked) {
    const next = { ...(capabilities[model] || defaultCapabilities(group)), ...(group === 'image'
      ? { textToImage: false, imageToImage: false, strength: false, maskEditing: false }
      : group === 'video' ? { textToVideo: false, imageToVideo: false, keyframes: false } : { text: false, multimodal: false }) };
    if (custom && (['image', 'video', 'language'] as const).some(other => other !== group && modelSupportsGroup(next, other))) capabilities[model] = next;
    else { models = models.filter(item => item !== model); delete capabilities[model]; }
  } else {
    if (!models.includes(model)) models.push(model);
    if (custom) capabilities[model] = { ...(capabilities[model] || {}), ...capabilitiesForProtocol(provider.apiProtocol, group) };
  }
  return {
    ...provider, models, ...(custom ? { capabilities } : {}),
    ...(provider.imagePresets === undefined ? {} : {
      imagePresets: Object.fromEntries(Object.entries(provider.imagePresets).filter(([name]) => models.includes(name))),
    }),
  };
}
