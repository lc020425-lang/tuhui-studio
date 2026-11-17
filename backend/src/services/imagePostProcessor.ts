import sharp from 'sharp';

export interface ImagePostProcessOptions {
  /** Requested target width (e.g., 1024, 1536, 2048, 2880). */
  targetWidth?: number;
  /** Requested target height (e.g., 1024, 1536, 2048, 2880). */
  targetHeight?: number;
  /** Explicit output format requested by user ('png' | 'jpeg' | 'webp'). */
  outputFormat?: 'png' | 'jpeg' | 'webp';
  /** Output quality / compression (0-100) for jpeg/webp. */
  outputCompression?: number;
  /** Whether to Lanczos3 upscale when the upstream image is smaller than targetWidth/targetHeight. */
  upscaleIfSmaller?: boolean;
  /** Maximum allowed single edge (defaults to 4096). */
  maxDimension?: number;
}

export interface ImagePostProcessResult {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  extension: 'png' | 'jpg' | 'webp';
  originalWidth: number | null;
  originalHeight: number | null;
  outputWidth: number | null;
  outputHeight: number | null;
  upscaled: boolean;
  formatConverted: boolean;
}

const INPUT_PIXEL_LIMIT = 100_000_000;
const DEFAULT_MAX_DIMENSION = 4096;

function normalizeCompressionQuality(value?: number, fallback = 90): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(100, Math.round(value)));
}

function shouldUpscaleToTarget(
  srcW: number,
  srcH: number,
  targetW?: number,
  targetH?: number,
  maxDim = DEFAULT_MAX_DIMENSION,
): { width: number; height: number } | null {
  if (!targetW || !targetH || targetW <= 0 || targetH <= 0) return null;
  const clampedW = Math.min(maxDim, Math.round(targetW));
  const clampedH = Math.min(maxDim, Math.round(targetH));
  if (srcW >= clampedW && srcH >= clampedH) return null;

  // Only upscale when aspect ratios are reasonably aligned (within 15% tolerance)
  // so we never distort an image when upstream returned a different aspect ratio.
  const srcRatio = srcW / srcH;
  const targetRatio = clampedW / clampedH;
  if (Math.abs(srcRatio - targetRatio) / Math.max(srcRatio, targetRatio) > 0.15) {
    const scale = Math.min(clampedW / srcW, clampedH / srcH);
    if (scale <= 1.02) return null;
    return {
      width: Math.min(maxDim, Math.max(1, Math.round(srcW * scale))),
      height: Math.min(maxDim, Math.max(1, Math.round(srcH * scale))),
    };
  }
  return { width: clampedW, height: clampedH };
}

/**
 * Unified post-processing pipeline inspired by chatgpt2api's `format_image_result`
 * and `upscale_image_if_needed`:
 * 1. Normalizes EXIF orientation.
 * 2. Performs high-quality Lanczos3 upscaling when the upstream model returns
 *    smaller dimensions than the requested resolution preset (e.g., 2K/4K).
 * 3. Enforces requested `outputFormat` (`png` / `jpeg` / `webp`), flattening alpha
 *    onto white (`#ffffff`) before JPEG encoding so transparent regions never turn black.
 */
export async function postProcessGeneratedImage(
  input: Buffer,
  sourceMimeType: string,
  options: ImagePostProcessOptions = {},
): Promise<ImagePostProcessResult> {
  const maxDimension = options.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const metadata = await sharp(input, { limitInputPixels: INPUT_PIXEL_LIMIT }).metadata();
  const originalWidth = metadata.width ?? null;
  const originalHeight = metadata.height ?? null;

  const currentFormat: 'png' | 'jpeg' | 'webp' =
    sourceMimeType === 'image/png' || metadata.format === 'png'
      ? 'png'
      : sourceMimeType === 'image/webp' || metadata.format === 'webp'
        ? 'webp'
        : 'jpeg';
  const targetFormat: 'png' | 'jpeg' | 'webp' = options.outputFormat || currentFormat;
  const formatConverted = targetFormat !== currentFormat;

  const upscaleTarget =
    options.upscaleIfSmaller !== false && originalWidth && originalHeight
      ? shouldUpscaleToTarget(
          originalWidth,
          originalHeight,
          options.targetWidth,
          options.targetHeight,
          maxDimension,
        )
      : null;

  const needsDownscale =
    Boolean(originalWidth && originalHeight)
    && (originalWidth! > maxDimension || originalHeight! > maxDimension);

  const hasExifOrientation = typeof metadata.orientation === 'number' && metadata.orientation > 1;
  const needsCustomQuality =
    typeof options.outputCompression === 'number'
    && (targetFormat === 'jpeg' || targetFormat === 'webp');

  if (!upscaleTarget && !needsDownscale && !formatConverted && !hasExifOrientation && !needsCustomQuality) {
    return {
      buffer: input,
      mimeType: targetFormat === 'png' ? 'image/png' : targetFormat === 'webp' ? 'image/webp' : 'image/jpeg',
      extension: targetFormat === 'png' ? 'png' : targetFormat === 'webp' ? 'webp' : 'jpg',
      originalWidth,
      originalHeight,
      outputWidth: originalWidth,
      outputHeight: originalHeight,
      upscaled: false,
      formatConverted: false,
    };
  }

  let pipeline = sharp(input, { limitInputPixels: INPUT_PIXEL_LIMIT }).rotate();

  let upscaled = false;
  if (upscaleTarget) {
    pipeline = pipeline.resize(upscaleTarget.width, upscaleTarget.height, {
      fit: 'fill',
      kernel: sharp.kernel.lanczos3,
      withoutEnlargement: false,
    });
    upscaled = true;
  } else if (needsDownscale) {
    pipeline = pipeline.resize(maxDimension, maxDimension, {
      fit: 'inside',
      withoutEnlargement: true,
    });
  }

  if (targetFormat === 'jpeg') {
    pipeline = pipeline
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: normalizeCompressionQuality(options.outputCompression, 90), mozjpeg: true });
  } else if (targetFormat === 'webp') {
    pipeline = pipeline.webp({ quality: normalizeCompressionQuality(options.outputCompression, 90) });
  } else {
    pipeline = pipeline.png({ compressionLevel: 9 });
  }

  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  return {
    buffer: data,
    mimeType: targetFormat === 'png' ? 'image/png' : targetFormat === 'webp' ? 'image/webp' : 'image/jpeg',
    extension: targetFormat === 'png' ? 'png' : targetFormat === 'webp' ? 'webp' : 'jpg',
    originalWidth,
    originalHeight,
    outputWidth: info.width ?? originalWidth,
    outputHeight: info.height ?? originalHeight,
    upscaled,
    formatConverted,
  };
}

/**
 * Ensures an inpaint mask PNG has the exact pixel dimensions of the source image.
 * Mirrors chatgpt2api's `_composite_mask` behavior so minor dimension differences
 * from client canvas scaling never cause upstream 400 errors.
 */
export async function alignMaskBufferToSource(
  sourceBuffer: Buffer,
  maskBuffer: Buffer,
): Promise<Buffer> {
  const [sourceMeta, maskMeta] = await Promise.all([
    sharp(sourceBuffer, { limitInputPixels: INPUT_PIXEL_LIMIT }).metadata(),
    sharp(maskBuffer, { limitInputPixels: INPUT_PIXEL_LIMIT }).metadata(),
  ]);
  if (!sourceMeta.width || !sourceMeta.height) {
    throw new Error('sourceImage must be a valid image');
  }
  if (!maskMeta.width || !maskMeta.height) {
    throw new Error('mask must be a valid PNG image');
  }
  if (sourceMeta.width === maskMeta.width && sourceMeta.height === maskMeta.height) {
    return maskBuffer;
  }
  return sharp(maskBuffer, { limitInputPixels: INPUT_PIXEL_LIMIT })
    .ensureAlpha()
    .resize(sourceMeta.width, sourceMeta.height, {
      fit: 'fill',
      kernel: sharp.kernel.lanczos3,
    })
    .png()
    .toBuffer();
}
