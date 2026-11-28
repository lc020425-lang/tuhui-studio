import { ArrowLeftRight, FastForward, Image as ImageIcon, Images, Layers, Scissors, Type } from 'lucide-react';
import type { PublicProvider, VideoGeneration, VideoGenerationMode } from '../../api';

export const MAX_VIDEO_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_VIDEO_SOURCE_BYTES = 50 * 1024 * 1024;

export interface VideoModeMeta {
  id: VideoGenerationMode;
  label: string;
  shortLabel: string;
  hint: string;
  icon: typeof Type;
}

export const VIDEO_MODES: VideoModeMeta[] = [
  { id: 'text', label: '文生视频', shortLabel: '文生', hint: '纯文字描述直接成片（支持最高 4K 与原生音画）', icon: Type },
  { id: 'image', label: '图生视频', shortLabel: '图生', hint: '上传首帧图驱动画面运动，或从成片截尾帧续拍', icon: ImageIcon },
  { id: 'first_last', label: '首尾帧', shortLabel: '首尾帧', hint: '指定起止画面自然过渡（Gemini / Grok / Seedance / Wan 全支持）', icon: ArrowLeftRight },
  { id: 'reference', label: '多图参考', shortLabel: '多图参考', hint: '最多 14 张参考图锁定人物/商品/画风', icon: Layers },
  { id: 'edit', label: '视频编辑', shortLabel: '视频编辑', hint: '改风格/换背景/重配音效（支持 Gemini 多轮编辑 & Grok）', icon: Scissors },
  { id: 'extend', label: '视频续写', shortLabel: '视频续写', hint: '基于已有视频无缝延长 3–10 秒（Gemini Omni 最高 40 秒）', icon: FastForward },
  { id: 'keyframes', label: '关键帧', shortLabel: '关键帧', hint: '多关键帧插值（Agnes）', icon: Images },
];

export const VIDEO_MODE_LABELS: Record<VideoGenerationMode, string> = {
  text: '文生视频',
  image: '图生视频',
  first_last: '首尾帧',
  reference: '多图参考',
  edit: '视频编辑',
  extend: '视频续写',
  keyframes: '关键帧',
};

export type VideoResolutionTier = '480p' | '720p' | '1080p' | '4k';
export type VideoAspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '3:2' | '2:3' | '21:9' | '5:2';

export interface VideoSizePreset {
  ratio: VideoAspectRatio;
  label: string;
  detail: string;
  width: number;
  height: number;
  extended?: boolean;
}

export const VIDEO_RESOLUTION_TIERS: { id: VideoResolutionTier; label: string; hint: string }[] = [
  { id: '480p', label: '480p', hint: '标清 · 极速' },
  { id: '720p', label: '720p', hint: '高清 · 推荐' },
  { id: '1080p', label: '1080p', hint: '超清 · 细节' },
  { id: '4k', label: '4K', hint: '旗舰 · 原生' },
];

export const VIDEO_SIZE_PRESETS: Record<VideoResolutionTier, VideoSizePreset[]> = {
  '480p': [
    { ratio: '16:9', label: '16:9', detail: '640 x 360', width: 640, height: 360 },
    { ratio: '9:16', label: '9:16', detail: '360 x 640', width: 360, height: 640 },
    { ratio: '1:1', label: '1:1', detail: '480 x 480', width: 480, height: 480 },
    { ratio: '4:3', label: '4:3', detail: '640 x 480', width: 640, height: 480 },
    { ratio: '3:4', label: '3:4', detail: '480 x 640', width: 480, height: 640 },
    { ratio: '3:2', label: '3:2', detail: '720 x 480', width: 720, height: 480 },
    { ratio: '2:3', label: '2:3', detail: '480 x 720', width: 480, height: 720, extended: true },
    { ratio: '21:9', label: '21:9', detail: '840 x 360', width: 840, height: 360, extended: true },
    { ratio: '5:2', label: '5:2', detail: '900 x 360', width: 900, height: 360, extended: true },
  ],
  '720p': [
    { ratio: '16:9', label: '16:9', detail: '1152 x 648', width: 1152, height: 648 },
    { ratio: '9:16', label: '9:16', detail: '648 x 1152', width: 648, height: 1152 },
    { ratio: '1:1', label: '1:1', detail: '768 x 768', width: 768, height: 768 },
    { ratio: '4:3', label: '4:3', detail: '1024 x 768', width: 1024, height: 768 },
    { ratio: '3:4', label: '3:4', detail: '768 x 1024', width: 768, height: 1024 },
    { ratio: '3:2', label: '3:2', detail: '1152 x 768', width: 1152, height: 768 },
    { ratio: '2:3', label: '2:3', detail: '768 x 1152', width: 768, height: 1152, extended: true },
    { ratio: '21:9', label: '21:9', detail: '1680 x 720', width: 1680, height: 720, extended: true },
    { ratio: '5:2', label: '5:2', detail: '1800 x 720', width: 1800, height: 720, extended: true },
  ],
  '1080p': [
    { ratio: '16:9', label: '16:9', detail: '1920 x 1080', width: 1920, height: 1080 },
    { ratio: '9:16', label: '9:16', detail: '1080 x 1920', width: 1080, height: 1920 },
    { ratio: '1:1', label: '1:1', detail: '1080 x 1080', width: 1080, height: 1080 },
    { ratio: '4:3', label: '4:3', detail: '1440 x 1080', width: 1440, height: 1080 },
    { ratio: '3:4', label: '3:4', detail: '1080 x 1440', width: 1080, height: 1440 },
    { ratio: '3:2', label: '3:2', detail: '1620 x 1080', width: 1620, height: 1080 },
    { ratio: '2:3', label: '2:3', detail: '1080 x 1620', width: 1080, height: 1620, extended: true },
    { ratio: '21:9', label: '21:9', detail: '2520 x 1080', width: 2520, height: 1080, extended: true },
    { ratio: '5:2', label: '5:2', detail: '2700 x 1080', width: 2700, height: 1080, extended: true },
  ],
  '4k': [
    { ratio: '16:9', label: '16:9', detail: '3840 x 2160', width: 3840, height: 2160 },
    { ratio: '9:16', label: '9:16', detail: '2160 x 3840', width: 2160, height: 3840 },
  ],
};

export const VIDEO_CAMERA_CHIPS = [
  { label: '缓慢推近', text: '镜头缓慢推近主体' },
  { label: '环绕运镜', text: '平滑环绕运镜展示细节' },
  { label: '固定机位', text: '固定机位稳定拍摄' },
  { label: '手持跟拍', text: '电影感手持跟拍' },
  { label: '航拍俯冲', text: '航拍视角流畅推进' },
  { label: '慢动作', text: '升格慢动作展现质感' },
  { label: '柔和自然光', text: '柔和自然光影与细腻景深' },
  { label: '无字幕水印', text: '画面干净无文字无水印' },
];

export const VIDEO_EDIT_CHIPS = [
  { label: '动漫风格', text: '把画面整体转换为日系手绘动漫风格，保持人物动作不变' },
  { label: '赛博霓虹', text: '改为夜晚赛博朋克霓虹光影氛围，保持构图与动作一致' },
  { label: '黄昏晚霞', text: '将光线改为金色黄昏暖阳与柔和晚霞，其余内容保持不变' },
  { label: '电影调色', text: '提升为胶片电影质感色调与柔光阴影，保持主体完全一致' },
];

export const VIDEO_EXTEND_CHIPS = [
  { label: '继续推近', text: '无缝衔接上一镜头，摄像机继续缓慢推近展示主体材质细节，光线与节奏保持连贯' },
  { label: '环绕收尾', text: '延续当前画面平滑向右环绕 90 度，柔和景深渐变收尾' },
  { label: '拉远全景', text: '衔接当前动作，镜头缓慢拉远呈现完整空间环境氛围' },
  { label: '动作延续', text: '自然延续人物与物体的运动惯性，保持服装、光影与镜头语言一致' },
];

export const VIDEO_QUICK_SCENES: Array<{
  label: string;
  tag: string;
  prompt: string;
  aspectRatio?: VideoAspectRatio;
  duration?: number;
}> = [
  {
    label: '商品 360° 棚拍',
    tag: '16:9 · 环绕',
    prompt: '商业微距棚拍，镜头围绕商品平滑 180 度环绕运镜，柔和轮廓光打亮材质纹理与高光边缘，背景干净极简，浅景深电影质感，画面无文字无水印',
    aspectRatio: '16:9',
    duration: 6,
  },
  {
    label: '9:16 模特走秀',
    tag: '9:16 · 竖屏带货',
    prompt: '时尚服饰商业短视频，模特自然转身迈步展示服装版型与面料垂坠感，跟拍微推进，柔和自然日光洒在衣料纹理上，高清细节真实肤质，无字幕水印',
    aspectRatio: '9:16',
    duration: 8,
  },
  {
    label: '微距液体飞溅',
    tag: '升格 · 质感',
    prompt: '高速升格慢动作商业广告，清透水珠与金色光斑在主体周围优雅飞溅飘散，镜头微距缓慢推近，暗调高级工作室布光，纤毫毕现的物理反射质感',
    aspectRatio: '16:9',
    duration: 5,
  },
  {
    label: '生活场景种草',
    tag: '手持 · 氛围',
    prompt: '清晨阳光透过百叶窗洒在原木桌面，轻柔手持镜头缓慢平移展示产品融入精致家居氛围，温暖柔和的电影感色调与自然环境声，干净无水印',
    aspectRatio: '9:16',
    duration: 8,
  },
];

export function isGrokVideoModelName(model: string): boolean {
  return /grok[-_.]?imagine[-_.]?video/i.test(model || '');
}

export function isGrokEditModelName(model: string): boolean {
  return /^grok[-_.]?imagine[-_.]?video$/i.test((model || '').trim());
}

export function isGeminiOmniVideoModelName(model: string): boolean {
  return /gemini[-_.]?omni|genie[-_.]?\d/i.test(model || '');
}

export function videoProtocolLabel(provider: PublicProvider | undefined, model: string): string {
  if (provider?.apiProtocol === 'gemini-video' || (!provider?.apiProtocol && isGeminiOmniVideoModelName(model))) {
    return 'Gemini Omni 视频';
  }
  if (provider?.apiProtocol === 'grok-video' || (!provider?.apiProtocol && isGrokVideoModelName(model))) {
    return 'Grok / xAI Video';
  }
  if (provider?.apiProtocol === 'openai-video') return 'OpenAI 通用视频';
  if (provider?.apiProtocol === 'agnes-video') return 'Agnes 开源视频';
  if (/seedance|wan-3|sora|veo|kling|hailuo|vidu/i.test(model || '')) return 'OpenAI 通用视频';
  return '视频协议';
}

export function isGeminiVideoProvider(provider: PublicProvider | undefined, model: string): boolean {
  if (provider?.apiProtocol) return provider.apiProtocol === 'gemini-video';
  return isGeminiOmniVideoModelName(model);
}

export function isGrokProtocolProvider(provider: PublicProvider | undefined, model: string): boolean {
  if (provider?.apiProtocol) return provider.apiProtocol === 'grok-video';
  return isGrokVideoModelName(model);
}

export function isOpenAIVideoProvider(provider: PublicProvider | undefined, model: string): boolean {
  if (provider?.apiProtocol) return provider.apiProtocol === 'openai-video';
  return /seedance|wan-3|sora|veo|kling|hailuo|vidu/i.test(model || '');
}

export function isModernVideoProvider(provider: PublicProvider | undefined, model: string): boolean {
  if (
    provider?.apiProtocol === 'grok-video'
    || provider?.apiProtocol === 'openai-video'
    || provider?.apiProtocol === 'gemini-video'
  ) {
    return true;
  }
  if (provider?.apiProtocol === 'agnes-video') return false;
  if (isGrokVideoModelName(model) || isGeminiOmniVideoModelName(model)) return true;
  if (/seedance|wan-3|sora|veo|kling|hailuo|vidu/i.test(model || '')) return true;
  return false;
}

export function supportsAudioToggleForModel(provider: PublicProvider | undefined, model: string): boolean {
  return isGrokProtocolProvider(provider, model) || isOpenAIVideoProvider(provider, model);
}

export function supportsCameraFixedForModel(provider: PublicProvider | undefined, model: string): boolean {
  return isOpenAIVideoProvider(provider, model);
}

export function supportsExtendedRatiosForModel(provider: PublicProvider | undefined, model: string): boolean {
  return isGrokProtocolProvider(provider, model) || isOpenAIVideoProvider(provider, model);
}

export function maxReferencesForModel(provider: PublicProvider | undefined, model: string): number {
  const normalized = (model || '').trim().toLowerCase();
  if (isGeminiVideoProvider(provider, model)) return 14;
  if (/grok[-_.]?imagine[-_.]?video[-_.]?1\.5/.test(normalized)) return 14;
  if (/seedance-2\.5|wan-3/.test(normalized)) return 14;
  if (/seedance-2\.0/.test(normalized)) return 9;
  return 4;
}

export function maxResolutionForModel(
  model: string,
  mode: VideoGenerationMode,
  provider?: PublicProvider,
): VideoResolutionTier {
  if (isGeminiVideoProvider(provider, model)) return '4k';
  if (mode === 'edit') return '720p';
  const normalized = (model || '').trim().toLowerCase();
  if (/480p/.test(normalized)) return '480p';
  if (mode === 'reference') return '720p';
  if (/^grok[-_.]?imagine[-_.]?video$/.test(normalized)) return '720p';
  if (/720p/.test(normalized) && !/1080/.test(normalized)) return '720p';
  if (/seedance-2\.0/.test(normalized)) return '720p';
  if (/grok[-_.]?imagine[-_.]?video[-_.]?1\.5/.test(normalized)) return '1080p';
  if (/1080/.test(normalized) || /^wan-3\.0$/.test(normalized)) return '1080p';
  return '1080p';
}

export function supports1080pForModel(model: string, mode: VideoGenerationMode, provider?: PublicProvider): boolean {
  const max = maxResolutionForModel(model, mode, provider);
  return max === '1080p' || max === '4k';
}

export function minDurationForModel(
  model: string,
  mode: VideoGenerationMode,
  provider?: PublicProvider,
): number {
  if (isGeminiVideoProvider(provider, model)) return 3;
  if (mode === 'extend') return 2;
  return 1;
}

export function maxDurationForModel(model: string, mode?: VideoGenerationMode, provider?: PublicProvider): number {
  const normalized = (model || '').trim().toLowerCase();
  if (isGeminiVideoProvider(provider, model)) return 10;
  if (mode === 'extend') return 10;
  if (/30s/.test(normalized)) return 30;
  if (isGrokVideoModelName(normalized)) return 15;
  if (/seedance-2\.5/.test(normalized)) return 15;
  if (/seedance-2\.0/.test(normalized)) return 12;
  return 15;
}

export function resolutionTierForSize(width: number, height: number): VideoResolutionTier {
  if (Math.max(width, height) >= 3000 || Math.min(width, height) >= 2000) return '4k';
  if (Math.min(width, height) >= 1080 || Math.max(width, height) >= 1440) return '1080p';
  return Math.max(width, height) >= 768 ? '720p' : '480p';
}

export function aspectRatioForSize(width: number, height: number): VideoAspectRatio {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const target = safeW / safeH;
  const ratios: VideoAspectRatio[] = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9', '5:2'];
  let best: VideoAspectRatio = '16:9';
  let bestDist = Infinity;
  for (const ratio of ratios) {
    const [rw, rh] = ratio.split(':').map(Number);
    const dist = Math.abs(Math.log(target) - Math.log(rw / rh));
    if (dist < bestDist) {
      bestDist = dist;
      best = ratio;
    }
  }
  return best;
}

export function durationSecondsFromVideo(video: Pick<VideoGeneration, 'numFrames' | 'frameRate'>): number {
  const fps = video.frameRate > 0 ? video.frameRate : 24;
  return Math.max(1, Math.round((video.numFrames - 1) / fps));
}

export const VIDEO_DURATIONS = [
  { label: '3 秒', seconds: 3, frames: 73 },
  { label: '5 秒', seconds: 5, frames: 121 },
  { label: '8 秒', seconds: 8, frames: 193 },
  { label: '10 秒', seconds: 10, frames: 241 },
  { label: '15 秒', seconds: 15, frames: 361 },
];

export const VIDEO_STATUS_LABELS = {
  queued: '排队中',
  in_progress: '生成中',
  completed: '已完成',
  failed: '失败',
} as const;

export interface VideoFormState {
  provider: string;
  model: string;
  prompt: string;
  negativePrompt: string;
  mode: VideoGenerationMode;
  sourceImageUrl: string;
  sourceVideoUrl: string;
  keyframeUrls: string[];
  width: number;
  height: number;
  duration: number;
  aspectRatio: VideoAspectRatio;
  resolution: VideoResolutionTier;
  generateAudio: boolean;
  cameraFixed: boolean;
  previousInteractionId: string;
  stripAudio: boolean;
  batchCount: number;
  numFrames: number;
  frameRate: number;
  numInferenceSteps: number;
  seed: string;
}

export const initialVideoForm: VideoFormState = {
  provider: '',
  model: '',
  prompt: '',
  negativePrompt: '',
  mode: 'text',
  sourceImageUrl: '',
  sourceVideoUrl: '',
  keyframeUrls: ['', ''],
  width: VIDEO_SIZE_PRESETS['720p'][0].width,
  height: VIDEO_SIZE_PRESETS['720p'][0].height,
  duration: 5,
  aspectRatio: '16:9',
  resolution: '720p',
  generateAudio: true,
  cameraFixed: false,
  previousInteractionId: '',
  stripAudio: false,
  batchCount: 1,
  numFrames: 121,
  frameRate: 24,
  numInferenceSteps: 30,
  seed: '',
};

export function filterVideoProvidersByMode(
  providers: PublicProvider[],
  mode: VideoGenerationMode,
): PublicProvider[] {
  return providers
    .map(provider => ({
      ...provider,
      models: provider.models.filter(model => {
        const capabilities = provider.capabilities?.[model];
        if (!capabilities) return false;
        const protocol = provider.apiProtocol;
        const isGeminiProto = protocol ? protocol === 'gemini-video' : isGeminiOmniVideoModelName(model);
        const isGrokProto = protocol ? protocol === 'grok-video' : isGrokVideoModelName(model);
        const isModernProto = protocol
          ? protocol === 'grok-video' || protocol === 'openai-video' || protocol === 'gemini-video'
          : isGrokVideoModelName(model) || isGeminiOmniVideoModelName(model) || /seedance|wan-3|sora|veo|kling|hailuo|vidu/i.test(model);
        if (mode === 'text') return capabilities.textToVideo === true;
        if (mode === 'image') return capabilities.imageToVideo === true;
        if (mode === 'keyframes') return (!protocol || protocol === 'agnes-video') && capabilities.keyframes === true;
        if (mode === 'first_last') return capabilities.keyframes === true || (capabilities.imageToVideo === true && isModernProto);
        if (mode === 'reference') return capabilities.imageToVideo === true && isModernProto;
        if (mode === 'edit') {
          if (isGeminiProto) return capabilities.textToVideo === true || capabilities.imageToVideo === true;
          return isGrokProto && isGrokEditModelName(model) && (capabilities.textToVideo === true || capabilities.imageToVideo === true);
        }
        if (mode === 'extend') {
          if (isGeminiProto) return capabilities.textToVideo === true || capabilities.imageToVideo === true;
          return isGrokProto && isGrokEditModelName(model) && (capabilities.textToVideo === true || capabilities.imageToVideo === true);
        }
        return false;
      }),
    }))
    .filter(provider => provider.models.length > 0);
}

export function availableVideoModes(providers: PublicProvider[]): VideoModeMeta[] {
  if (providers.length === 0) {
    return VIDEO_MODES.filter(m => ['text', 'image', 'first_last', 'reference', 'edit', 'extend'].includes(m.id));
  }
  const visible = VIDEO_MODES.filter(mode => {
    if (mode.id === 'text' || mode.id === 'image') return true;
    return filterVideoProvidersByMode(providers, mode.id).length > 0;
  });
  return visible.length > 0 ? visible : VIDEO_MODES.slice(0, 2);
}

export function retainVideoProgress(previous: VideoGeneration, next: VideoGeneration): VideoGeneration {
  if ((previous.status === 'completed' || previous.status === 'failed') && previous.status !== next.status) return previous;
  if (previous.status === 'in_progress' && next.status === 'queued') return previous;
  return { ...next, progress: Math.max(previous.progress, next.progress) };
}

export function formatVideoDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

export function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
