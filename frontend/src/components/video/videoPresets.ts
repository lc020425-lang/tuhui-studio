import { Image as ImageIcon, Images, Type } from 'lucide-react';
import type { PublicProvider, VideoGeneration, VideoGenerationMode } from '../../api';

export const MAX_VIDEO_IMAGE_BYTES = 5 * 1024 * 1024;

export const VIDEO_MODES: Array<{ id: VideoGenerationMode; label: string; icon: typeof Type }> = [
  { id: 'text', label: '文生视频', icon: Type },
  { id: 'image', label: '图生视频', icon: ImageIcon },
  { id: 'keyframes', label: '关键帧', icon: Images },
];

export type VideoResolutionTier = '480p' | '720p';
export type VideoAspectRatio = '16:9' | '3:2' | '9:16' | '1:1' | '4:3' | '3:4';

export interface VideoSizePreset {
  ratio: VideoAspectRatio;
  label: string;
  detail: string;
  width: number;
  height: number;
}

export const VIDEO_RESOLUTION_TIERS: { id: VideoResolutionTier; label: string; hint: string }[] = [
  { id: '480p', label: '480p', hint: '标清 · 更快' },
  { id: '720p', label: '720p', hint: '高清 · 推荐' },
];

export const VIDEO_SIZE_PRESETS: Record<VideoResolutionTier, VideoSizePreset[]> = {
  '480p': [
    { ratio: '16:9', label: '16:9', detail: '640 x 360', width: 640, height: 360 },
    { ratio: '3:2', label: '3:2', detail: '720 x 480', width: 720, height: 480 },
    { ratio: '9:16', label: '9:16', detail: '360 x 640', width: 360, height: 640 },
    { ratio: '1:1', label: '1:1', detail: '480 x 480', width: 480, height: 480 },
    { ratio: '4:3', label: '4:3', detail: '640 x 480', width: 640, height: 480 },
    { ratio: '3:4', label: '3:4', detail: '480 x 640', width: 480, height: 640 },
  ],
  '720p': [
    { ratio: '16:9', label: '16:9', detail: '1152 x 648', width: 1152, height: 648 },
    { ratio: '3:2', label: '3:2', detail: '1152 x 768', width: 1152, height: 768 },
    { ratio: '9:16', label: '9:16', detail: '648 x 1152', width: 648, height: 1152 },
    { ratio: '1:1', label: '1:1', detail: '768 x 768', width: 768, height: 768 },
    { ratio: '4:3', label: '4:3', detail: '1024 x 768', width: 1024, height: 768 },
    { ratio: '3:4', label: '3:4', detail: '768 x 1024', width: 768, height: 1024 },
  ],
};

export function resolutionTierForSize(width: number, height: number): VideoResolutionTier {
  return Math.max(width, height) >= 768 ? '720p' : '480p';
}

export const VIDEO_DURATIONS = [
  { label: '3 秒', frames: 81 },
  { label: '5 秒', frames: 121 },
  { label: '10 秒', frames: 241 },
  { label: '18 秒', frames: 441 },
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
  keyframeUrls: string[];
  width: number;
  height: number;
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
  keyframeUrls: ['', ''],
  width: VIDEO_SIZE_PRESETS['720p'][0].width,
  height: VIDEO_SIZE_PRESETS['720p'][0].height,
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
        if (mode === 'text') return capabilities?.textToVideo === true;
        if (mode === 'image') return capabilities?.imageToVideo === true;
        return capabilities?.keyframes === true;
      }),
    }))
    .filter(provider => provider.models.length > 0);
}

export function retainVideoProgress(previous: VideoGeneration, next: VideoGeneration): VideoGeneration {
  // A completed/failed task is immutable. Slow upstream reads must not reopen it.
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
