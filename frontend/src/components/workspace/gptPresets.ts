import { isOpenAIImageModel, type ImageAspectRatio, type ImageBackground, type ImageInputFidelity, type ImageModeration, type ImageOutputFormat, type ImageQualityToken, type PublicProvider } from '../../api';

export interface GptEcommercePreset {
  id: string;
  title: string;
  badge: string;
  description: string;
  aspectRatio: ImageAspectRatio;
  starterPrompt: string;
  outputQuality?: ImageQualityToken;
  outputFormat?: ImageOutputFormat;
  outputBackground?: ImageBackground;
  outputInputFidelity?: ImageInputFidelity;
  outputModeration?: ImageModeration;
}

export const GPT_ECOMMERCE_PRESETS: readonly GptEcommercePreset[] = [
  {
    id: 'transparent-cutout',
    title: '透明底免抠素材',
    badge: '透明 PNG · xhigh',
    description: '直出 RGBA 透明底，免后期抠图',
    aspectRatio: '1:1',
    outputQuality: 'xhigh',
    outputFormat: 'png',
    outputBackground: 'transparent',
    outputInputFidelity: 'high',
    starterPrompt: '严格保留商品主体真实外观、结构材质与包装细节，纯透明背景免抠直出，边缘利落干净、无背景杂色与投影残留，柔和商业棚拍均匀布光',
  },
  {
    id: 'product-white-fidelity',
    title: '高保真商品精修',
    badge: '高保真 · 白底',
    description: '锁定 Logo 与材质，产出商业白底主图',
    aspectRatio: '1:1',
    outputQuality: 'xhigh',
    outputBackground: 'opaque',
    outputInputFidelity: 'high',
    starterPrompt: '电商纯净柔白商业棚拍背景，严格锁住商品真实轮廓、材质肌理、Logo 与瓶身文字不变形，柔和轮廓补光与自然接触投影，画面干净高级',
  },
  {
    id: 'apparel-moderation-low',
    title: '服饰模特防误拒',
    badge: '宽松审核 · 3:4',
    description: '宽松审核档位，减少商业人像误拦截',
    aspectRatio: '3:4',
    outputQuality: 'high',
    outputInputFidelity: 'high',
    outputModeration: 'low',
    starterPrompt: '商业服装画册级棚拍大片，严格保持服装版型、面料肌理、走线与印花细节一致，自然优雅站姿，柔和影棚漫射光，高级简约浅灰纯色背景',
  },
  {
    id: 'multi-ref-fusion',
    title: '多图融合换景',
    badge: '16 图 · 高保真',
    description: '多角度商品图融合换景，保留核心卖点',
    aspectRatio: '3:4',
    outputQuality: 'xhigh',
    outputInputFidelity: 'high',
    starterPrompt: '融合参考图中的商品主体、材质与配色细节，自然置入极简微水泥与温润原木商业展台，柔和窗边自然光与细腻接触倒影，商业主图构图',
  },
];

/** Resolve a preset's target ratio against the selected model's enabled ratios (e.g. 3:4 -> 2:3 on native OpenAI defaults). */
export function resolveGptPresetAspectRatio(
  preset: Pick<GptEcommercePreset, 'aspectRatio'>,
  availableRatios: readonly ImageAspectRatio[],
): ImageAspectRatio | undefined {
  if (!availableRatios.length) return undefined;
  if (availableRatios.includes(preset.aspectRatio)) return preset.aspectRatio;
  const [targetW, targetH] = preset.aspectRatio.split(':').map(Number);
  const target = targetW / targetH;
  return availableRatios.reduce((closest, candidate) => {
    const [cw, ch] = closest.split(':').map(Number);
    const [nw, nh] = candidate.split(':').map(Number);
    const closestDiff = Math.abs(Math.log((cw / ch) / target));
    const nextDiff = Math.abs(Math.log((nw / nh) / target));
    return nextDiff < closestDiff ? candidate : closest;
  });
}

/** Resolve a preset's target quality against the selected model's supported quality tokens (e.g. xhigh -> high on Codex / 4-tier models). */
export function resolveGptPresetQuality(
  preset: Pick<GptEcommercePreset, 'outputQuality'>,
  availableQualities: readonly ImageQualityToken[],
): ImageQualityToken | undefined {
  if (!availableQualities.length) return undefined;
  if (preset.outputQuality && availableQualities.includes(preset.outputQuality)) {
    return preset.outputQuality;
  }
  for (const fallback of ['high', 'auto', 'medium'] as const) {
    if (availableQualities.includes(fallback)) return fallback;
  }
  return availableQualities[0];
}

/** Format a preset's badge to reflect resolved aspect ratio, quality tier, and reference image cap. */
export function formatGptPresetBadge(
  preset: Pick<GptEcommercePreset, 'badge' | 'aspectRatio' | 'outputQuality'>,
  options: {
    availableRatios: readonly ImageAspectRatio[];
    availableQualities?: readonly ImageQualityToken[];
    maxReferenceImages?: number;
  },
): string {
  let text = preset.badge;
  const resolvedRatio = resolveGptPresetAspectRatio(preset, options.availableRatios);
  if (resolvedRatio && resolvedRatio !== preset.aspectRatio) {
    text = text.replace(preset.aspectRatio, resolvedRatio);
  }
  if (preset.outputQuality && options.availableQualities?.length) {
    const resolvedQuality = resolveGptPresetQuality(preset, options.availableQualities);
    if (resolvedQuality && resolvedQuality !== preset.outputQuality) {
      text = text.replace(preset.outputQuality, resolvedQuality);
    }
  }
  if (options.maxReferenceImages && options.maxReferenceImages !== 16) {
    text = text.replace('16 图', `${options.maxReferenceImages} 图`);
  }
  return text;
}

export function isGeminiNativeProvider(provider: Pick<PublicProvider, 'provider' | 'apiProtocol'>): boolean {
  const protocol = (provider.apiProtocol || '').trim().toLowerCase();
  return provider.provider.trim().toLowerCase() === 'gemini'
    || protocol === 'gemini'
    || protocol === 'google-gemini';
}

export function isGeminiModelId(model: string): boolean {
  return /^gemini(?:-|$)/i.test(model.trim());
}

/**
 * GPT 电商工坊专注 GPT-Image / Grok 等并发出图渠道；Gemini 归口到「Gemini 创意工坊」。
 * 当环境仅配置了 Gemini 渠道时保留兜底，避免页面出现空白模型列表。
 */
export function partitionWorkspaceProviders(providers: PublicProvider[]): {
  workspaceProviders: PublicProvider[];
  hasGeminiProviders: boolean;
} {
  const hasGeminiProviders = providers.some(
    provider => isGeminiNativeProvider(provider) || provider.models.some(isGeminiModelId),
  );
  const nonGemini = providers
    .filter(provider => !isGeminiNativeProvider(provider))
    .map(provider => ({
      ...provider,
      models: provider.models.filter(model => !isGeminiModelId(model)),
    }))
    .filter(provider => provider.models.length > 0);

  const selected = nonGemini.length > 0 ? nonGemini : providers;
  const sorted = [...selected].sort((a, b) => {
    const aGpt = a.models.some(isOpenAIImageModel) ? 0 : 1;
    const bGpt = b.models.some(isOpenAIImageModel) ? 0 : 1;
    return aGpt - bGpt;
  });
  return { workspaceProviders: sorted, hasGeminiProviders };
}
