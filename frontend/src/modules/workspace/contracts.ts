export const IMAGE_ASPECT_RATIOS = ['1:1', '4:5', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9'] as const;
export type ImageAspectRatio = typeof IMAGE_ASPECT_RATIOS[number];
export function isCustomImageAspectRatio(value: unknown): value is string {
  if (typeof value !== 'string' || value !== value.trim() || !/^\d{1,4}:\d{1,4}$/.test(value)) return false;
  const [width, height] = value.split(':').map(Number);
  return width > 0 && height > 0 && width <= 1000 && height <= 1000
    && Math.max(width / height, height / width) <= 3;
}
export interface ImageModelPreset {
  resolution?: '1k' | '2k' | '4k';
  resolutions?: ImageOutputResolution[];
  qualities?: ImageQualityToken[];
  applyQuality?: boolean;
  sizes: Partial<Record<ImageAspectRatio, { width: number; height: number }>>;
  quality: ImageQualityToken;
  strength?: number;
}

export type ImageOutputResolution = '1k' | '2k' | '4k';
/** Legacy tokens administrators can publish; `standard`/`hd` are aliases of medium/high. */
export type ImageOutputQuality = 'low' | 'medium' | 'high' | 'standard' | 'hd';
/** Every quality token the server accepts, including the OpenAI Images native ones. */
export type ImageQualityToken = ImageOutputQuality | 'auto' | 'xhigh' | 'max';
export type ImageOutputFormat = 'png' | 'jpeg' | 'webp' | 'gif';
export type ImageBackground = 'auto' | 'opaque' | 'transparent';
export type ImageInputFidelity = 'low' | 'high';
export type ImageModeration = 'auto' | 'low';

export interface GeneratePayload {
  resolution?: ImageOutputResolution;
  prompt: string; negPrompt?: string; provider: string; model: string;
  style?: string; productCategory?: string; width?: number; height?: number; quality?: string;
  aspectRatio?: ImageAspectRatio;
  customAspectRatio?: string;
  limitFileSize?: boolean;
  keepMaster?: boolean;
  sourceImage?: string;
  sourceImages?: string[];
  referenceIds?: string[];
  mask?: string; maskMode?: 'guided' | 'native'; strength?: number; seed?: number;
  outputFormat?: ImageOutputFormat;
  outputCompression?: number;
  frameCount?: number;
  frameDurationMs?: number;
  background?: ImageBackground;
  inputFidelity?: ImageInputFidelity;
  moderation?: ImageModeration;
  idempotencyKey?: string;
  action?: 'workspace' | 'model-design';
}
