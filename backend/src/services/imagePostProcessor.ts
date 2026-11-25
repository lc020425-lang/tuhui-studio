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
  /**
   * Whether to enforce exact targetWidth x targetHeight output (including downscaling
   * oversized results and normalizing wrong aspect ratios). Defaults to true whenever
   * target dimensions are provided unless upscaleIfSmaller was explicitly set to false
   * without enforceTargetDimensions.
   */
  enforceTargetDimensions?: boolean;
  /**
   * How to resolve upstream aspect-ratio mismatches (>1% error):
   * - 'contain' (default): isotropic Lanczos3 scale + centered pad (#ffffff or transparent),
   *   preventing both product stretching and subject cropping.
   * - 'cover': isotropic scale + center crop to fill canvas.
   */
  aspectMismatchMode?: 'contain' | 'cover';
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
  resized: boolean;
  padded: boolean;
  formatConverted: boolean;
}

const INPUT_PIXEL_LIMIT = 100_000_000;
const DEFAULT_MAX_DIMENSION = 4096;
/** Allows <=1% rounding difference from 8px/16px grid alignment without triggering pad bars. */
const SAME_ASPECT_RATIO_TOLERANCE = 0.01;

function normalizeCompressionQuality(value?: number, fallback = 90): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(100, Math.round(value)));
}

interface ResizePlan {
  width: number;
  height: number;
  fit: 'fill' | 'contain' | 'cover';
  upscaled: boolean;
  padded: boolean;
}

function planTargetResize(
  srcW: number,
  srcH: number,
  targetW?: number,
  targetH?: number,
  options: {
    allowEnlargement: boolean;
    aspectMismatchMode: 'contain' | 'cover';
    maxDim: number;
  } = { allowEnlargement: true, aspectMismatchMode: 'contain', maxDim: DEFAULT_MAX_DIMENSION },
): ResizePlan | null {
  if (!targetW || !targetH || targetW <= 0 || targetH <= 0) return null;
  const clampedW = Math.min(options.maxDim, Math.max(1, Math.round(targetW)));
  const clampedH = Math.min(options.maxDim, Math.max(1, Math.round(targetH)));
  if (srcW === clampedW && srcH === clampedH) return null;

  const srcRatio = srcW / srcH;
  const targetRatio = clampedW / clampedH;
  const ratioDiff = Math.abs(srcRatio - targetRatio) / Math.max(srcRatio, targetRatio);
  const sameRatio = ratioDiff <= SAME_ASPECT_RATIO_TOLERANCE;
  const containScale = Math.min(clampedW / srcW, clampedH / srcH);

  if (sameRatio) {
    if (containScale > 1 && !options.allowEnlargement) return null;
    return {
      width: clampedW,
      height: clampedH,
      fit: 'fill',
      upscaled: containScale > 1,
      padded: false,
    };
  }

  // Upstream returned a different aspect ratio (>1% error).
  // When pixel enlargement is explicitly disabled and the source fits entirely inside
  // the target box, pad onto a target-ratio canvas at 1x scale without enlarging pixels.
  if (containScale > 1 && !options.allowEnlargement) {
    const padW = Math.min(options.maxDim, Math.max(srcW, Math.round(srcH * targetRatio)));
    const padH = Math.min(options.maxDim, Math.max(srcH, Math.round(srcW / targetRatio)));
    if (padW === srcW && padH === srcH) return null;
    return {
      width: padW,
      height: padH,
      fit: options.aspectMismatchMode,
      upscaled: false,
      padded: options.aspectMismatchMode === 'contain',
    };
  }

  return {
    width: clampedW,
    height: clampedH,
    fit: options.aspectMismatchMode,
    upscaled: containScale > 1,
    padded: options.aspectMismatchMode === 'contain',
  };
}

/**
 * Unified post-processing pipeline:
 * 1. Normalizes EXIF orientation before computing visual dimensions.
 * 2. Enforces exact requested dimensions when enabled:
 *    - Same aspect ratio (<=1% grid tolerance): proportional Lanczos3 upscale or downscale.
 *    - Mismatched aspect ratio (>1%): isotropic Lanczos3 contain-pad (#ffffff for opaque /
 *      JPEG, transparent for non-opaque alpha PNG/WebP) so products are never stretched or cropped.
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
  const swapsAxes = typeof metadata.orientation === 'number' && metadata.orientation >= 5 && metadata.orientation <= 8;
  const rawWidth = metadata.width ?? null;
  const rawHeight = metadata.height ?? null;
  const originalWidth = swapsAxes ? rawHeight : rawWidth;
  const originalHeight = swapsAxes ? rawWidth : rawHeight;

  const currentFormat: 'png' | 'jpeg' | 'webp' =
    sourceMimeType === 'image/png' || metadata.format === 'png'
      ? 'png'
      : sourceMimeType === 'image/webp' || metadata.format === 'webp'
        ? 'webp'
        : 'jpeg';
  const targetFormat: 'png' | 'jpeg' | 'webp' = options.outputFormat || currentFormat;
  const formatConverted = targetFormat !== currentFormat;

  const allowEnlargement = options.upscaleIfSmaller !== false;
  const enforceTarget = options.enforceTargetDimensions ?? allowEnlargement;
  const resizePlan =
    enforceTarget && originalWidth && originalHeight
      ? planTargetResize(originalWidth, originalHeight, options.targetWidth, options.targetHeight, {
          allowEnlargement,
          aspectMismatchMode: options.aspectMismatchMode ?? 'contain',
          maxDim: maxDimension,
        })
      : null;

  const needsDownscale =
    !resizePlan
    && Boolean(originalWidth && originalHeight)
    && (originalWidth! > maxDimension || originalHeight! > maxDimension);

  const hasExifOrientation = typeof metadata.orientation === 'number' && metadata.orientation > 1;
  const needsCustomQuality =
    typeof options.outputCompression === 'number'
    && (targetFormat === 'jpeg' || targetFormat === 'webp');

  if (!resizePlan && !needsDownscale && !formatConverted && !hasExifOrientation && !needsCustomQuality) {
    return {
      buffer: input,
      mimeType: targetFormat === 'png' ? 'image/png' : targetFormat === 'webp' ? 'image/webp' : 'image/jpeg',
      extension: targetFormat === 'png' ? 'png' : targetFormat === 'webp' ? 'webp' : 'jpg',
      originalWidth,
      originalHeight,
      outputWidth: originalWidth,
      outputHeight: originalHeight,
      upscaled: false,
      resized: false,
      padded: false,
      formatConverted: false,
    };
  }

  let pipeline = sharp(input, { limitInputPixels: INPUT_PIXEL_LIMIT }).rotate();

  let upscaled = false;
  let resized = false;
  let padded = false;
  if (resizePlan) {
    if (resizePlan.fit === 'contain') {
      const preserveTransparency =
        targetFormat !== 'jpeg'
        && Boolean(metadata.hasAlpha)
        && !(await sharp(input, { limitInputPixels: INPUT_PIXEL_LIMIT }).stats()).isOpaque;
      pipeline = pipeline.resize(resizePlan.width, resizePlan.height, {
        fit: 'contain',
        position: 'centre',
        kernel: sharp.kernel.lanczos3,
        withoutEnlargement: false,
        background: preserveTransparency
          ? { r: 255, g: 255, b: 255, alpha: 0 }
          : { r: 255, g: 255, b: 255, alpha: 1 },
      });
    } else {
      pipeline = pipeline.resize(resizePlan.width, resizePlan.height, {
        fit: resizePlan.fit,
        position: 'centre',
        kernel: sharp.kernel.lanczos3,
        withoutEnlargement: false,
      });
    }
    upscaled = resizePlan.upscaled;
    resized = true;
    padded = resizePlan.padded;
  } else if (needsDownscale) {
    pipeline = pipeline.resize(maxDimension, maxDimension, {
      fit: 'inside',
      withoutEnlargement: true,
    });
    resized = true;
  }

  if (targetFormat === 'jpeg') {
    pipeline = pipeline
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: normalizeCompressionQuality(options.outputCompression, 90), mozjpeg: true });
  } else if (targetFormat === 'webp') {
    pipeline = pipeline.webp({ quality: normalizeCompressionQuality(options.outputCompression, 90) });
  } else {
    pipeline = pipeline.png({ compressionLevel: 6 });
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
    resized,
    padded,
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
