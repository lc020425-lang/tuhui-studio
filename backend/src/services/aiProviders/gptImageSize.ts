import { HttpError } from '../../utils/httpError';
import { DEFAULT_SIZES, IMAGE_SCALE_SIZES, isImageAspectRatio, resolveCustomImageModelPreset } from '../imageModelPresets';
import type { GenerateOptions } from './types';

export function supportsCustomGptImageSize(model: string): boolean {
  const name = model.trim().toLowerCase().split('/').pop() ?? '';
  return /^gpt-image-2(?:\.\d+)?(?:-|$)/.test(name) || /^(?:(?:plus|team|pro)-)?codex-gpt-image-2$/.test(name);
}

/** Three native sizes used by earlier GPT Image models. */
export function normalizeGptImageSize(width = 1024, height = 1024): '1536x1024' | '1024x1536' | '1024x1024' {
  if (width > height) return '1536x1024';
  if (height > width) return '1024x1536';
  return '1024x1024';
}

export function gptImageRequestSize(options: Pick<GenerateOptions, 'model' | 'width' | 'height' | 'aspectRatio' | 'resolution' | 'imageSize'>): string {
  let { width, height } = options;
  const ratio = options.aspectRatio?.trim();
  if (width === undefined && height === undefined && ratio) {
    const scale = options.resolution ?? (options.imageSize?.toLowerCase() as GenerateOptions['resolution']);
    const size = isImageAspectRatio(ratio)
      ? (scale ? IMAGE_SCALE_SIZES[scale] : DEFAULT_SIZES)[ratio]
      : resolveCustomImageModelPreset(options.model, ratio, {}, scale);
    ({ width, height } = size);
  }
  if (!supportsCustomGptImageSize(options.model)) return normalizeGptImageSize(width, height);
  if (width === undefined && height === undefined) return '1024x1024';
  if (width === undefined || height === undefined) throw new HttpError(400, '请同时指定 GPT Image 的宽度和高度');
  const pixels = width * height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
    || width % 16 !== 0 || height % 16 !== 0 || Math.max(width, height) > 3840
    || width > height * 3 || height > width * 3 || pixels < 655360 || pixels > 8294400) {
    throw new HttpError(400, `GPT Image 不支持尺寸 ${width}×${height}。宽高须为 16 的倍数，最长边不超过 3840，宽高比介于 1:3 和 3:1，总像素介于 655360 和 8294400。`);
  }
  return `${width}x${height}`;
}
