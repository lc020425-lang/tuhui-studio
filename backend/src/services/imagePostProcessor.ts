import sharp from 'sharp';

export type AspectMismatchMode = 'preserve' | 'contain' | 'cover';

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
   * Whether to align output dimensions against targetWidth x targetHeight (including
   * upscaling of smaller results, downscaling oversized results, and resolving aspect mismatches).
   * Defaults to `Boolean(targetWidth && targetHeight)` when omitted.
   */
  enforceTargetDimensions?: boolean;
  /**
   * How to resolve upstream aspect-ratio mismatches (>1% error):
   * - 'cover' (default): full-bleed isotropic Lanczos3 scale + centered crop to deliver exact
   *   target aspect ratio / dimensions with zero white borders.
   * - 'preserve' (opt-in): preserve the upstream aspect ratio with zero padding or cropping;
   *   when enlargement is enabled and the source is smaller than target bounds, scale
   *   proportionally with Lanczos3 to fit within targetWidth x targetHeight.
   * - 'contain' (opt-in): isotropic Lanczos3 scale + centered pad (#ffffff or transparent).
   */
  aspectMismatchMode?: AspectMismatchMode;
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
  cropped: boolean;
  padded: boolean;
  formatConverted: boolean;
}

export interface StoredImageMetadata {
  originalWidth: number | null;
  originalHeight: number | null;
  outputWidth: number | null;
  outputHeight: number | null;
  upscaled: boolean;
  resized: boolean;
  cropped: boolean;
  padded: boolean;
  formatConverted: boolean;
  outputFormat: string | null;
}

const STORED_IMAGE_METADATA = Symbol.for('tuhui.imageStorage.metadata');

/**
 * Attaches non-enumerable post-processing diagnostics to a StoredImage object
 * without changing its enumerable shape or JSON serialization.
 */
export function attachStoredImageMetadata<T extends object>(target: T, metadata: StoredImageMetadata): T {
  Object.defineProperty(target, STORED_IMAGE_METADATA, {
    value: metadata,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return target;
}

export function readStoredImageMetadata(target: unknown): StoredImageMetadata | undefined {
  if (!target || typeof target !== 'object') return undefined;
  return (target as { [STORED_IMAGE_METADATA]?: StoredImageMetadata })[STORED_IMAGE_METADATA];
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
  cropped: boolean;
  padded: boolean;
}

function planTargetResize(
  srcW: number,
  srcH: number,
  targetW?: number,
  targetH?: number,
  options: {
    allowEnlargement: boolean;
    aspectMismatchMode: AspectMismatchMode;
    maxDim: number;
  } = { allowEnlargement: true, aspectMismatchMode: 'cover', maxDim: DEFAULT_MAX_DIMENSION },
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
    const maxScale = Math.max(clampedW / srcW, clampedH / srcH);
    if (maxScale > 1 && !options.allowEnlargement) return null;
    return {
      width: clampedW,
      height: clampedH,
      fit: 'fill',
      upscaled: maxScale > 1,
      cropped: false,
      padded: false,
    };
  }

  // Explicit opt-in 'preserve': keep upstream aspect ratio cleanly without padding or cropping.
  // Scale proportionally within target bounds only when smaller and enlargement is enabled.
  if (options.aspectMismatchMode === 'preserve') {
    if (containScale <= 1 || !options.allowEnlargement) return null;
    const scaledW = Math.min(clampedW, Math.max(1, Math.round(srcW * containScale)));
    const scaledH = Math.min(clampedH, Math.max(1, Math.round(srcH * containScale)));
    if (scaledW === srcW && scaledH === srcH) return null;
    return {
      width: scaledW,
      height: scaledH,
      fit: 'fill',
      upscaled: true,
      cropped: false,
      padded: false,
    };
  }

  // Default 'cover': full-bleed isotropic scale + centered crop with zero white borders.
  // When enlargement is disabled, fit to the largest inscribed target-ratio box inside (srcW, srcH)
  // unless that box is already >= (clampedW, clampedH), in which case downscale to exact target.
  if (options.aspectMismatchMode === 'cover') {
    let outW = clampedW;
    let outH = clampedH;
    if (!options.allowEnlargement) {
      const inscribedW = srcRatio > targetRatio
        ? Math.min(srcW, Math.max(1, Math.round(srcH * targetRatio)))
        : srcW;
      const inscribedH = srcRatio > targetRatio
        ? srcH
        : Math.min(srcH, Math.max(1, Math.round(srcW / targetRatio)));
      if (inscribedW < clampedW || inscribedH < clampedH) {
        outW = Math.min(options.maxDim, inscribedW);
        outH = Math.min(options.maxDim, inscribedH);
      }
    }
    if (outW === srcW && outH === srcH) return null;
    const coverScale = Math.max(outW / srcW, outH / srcH);
    return {
      width: outW,
      height: outH,
      fit: 'cover',
      upscaled: coverScale > 1,
      cropped: true,
      padded: false,
    };
  }

  // Explicit opt-in 'contain': force target aspect ratio with centered padding.
  // When pixel enlargement is disabled and the source fits inside the target box,
  // pad onto a target-ratio canvas at 1x scale without enlarging pixels.
  if (containScale > 1 && !options.allowEnlargement) {
    const padW = Math.min(options.maxDim, Math.max(srcW, Math.round(srcH * targetRatio)));
    const padH = Math.min(options.maxDim, Math.max(srcH, Math.round(srcW / targetRatio)));
    if (padW === srcW && padH === srcH) return null;
    return {
      width: padW,
      height: padH,
      fit: 'contain',
      upscaled: false,
      cropped: false,
      padded: true,
    };
  }

  return {
    width: clampedW,
    height: clampedH,
    fit: 'contain',
    upscaled: containScale > 1,
    cropped: false,
    padded: true,
  };
}

/**
 * Unified post-processing pipeline:
 * 1. Normalizes EXIF orientation before computing visual dimensions.
 * 2. Aligns output dimensions when enabled:
 *    - Same aspect ratio (<=1% grid tolerance): proportional Lanczos3 upscale or downscale.
 *    - Mismatched aspect ratio (>1%):
 *      - 'cover' (default): full-bleed isotropic Lanczos3 center crop with zero white borders.
 *      - 'preserve' (opt-in): keeps upstream aspect ratio without padding or cropping,
 *        proportionally scaling smaller images up to fit within target bounds when allowed.
 *      - 'contain' (opt-in): isotropic Lanczos3 contain-pad (#ffffff for opaque / JPEG,
 *        transparent for non-opaque alpha PNG/WebP).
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
    metadata.format === 'png'
      ? 'png'
      : metadata.format === 'webp'
        ? 'webp'
        : metadata.format === 'jpeg'
          ? 'jpeg'
          : sourceMimeType === 'image/png'
            ? 'png'
            : sourceMimeType === 'image/webp'
              ? 'webp'
              : 'jpeg';
  const targetFormat: 'png' | 'jpeg' | 'webp' = options.outputFormat || currentFormat;
  const formatConverted = targetFormat !== currentFormat;

  const allowEnlargement = options.upscaleIfSmaller !== false;
  const enforceTarget = options.enforceTargetDimensions ?? Boolean(options.targetWidth && options.targetHeight);
  const resizePlan =
    enforceTarget && originalWidth && originalHeight
      ? planTargetResize(originalWidth, originalHeight, options.targetWidth, options.targetHeight, {
          allowEnlargement,
          aspectMismatchMode: options.aspectMismatchMode ?? 'cover',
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
      cropped: false,
      padded: false,
      formatConverted: false,
    };
  }

  let pipeline = sharp(input, { limitInputPixels: INPUT_PIXEL_LIMIT }).rotate();

  let upscaled = false;
  let resized = false;
  let cropped = false;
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
    cropped = resizePlan.cropped;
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
    cropped,
    padded,
    formatConverted,
  };
}

/**
 * Ensures an inpaint mask PNG has the exact pixel dimensions of the EXIF-oriented source image.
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
  const sourceSwapsAxes = typeof sourceMeta.orientation === 'number' && sourceMeta.orientation >= 5 && sourceMeta.orientation <= 8;
  const targetWidth = sourceSwapsAxes ? sourceMeta.height : sourceMeta.width;
  const targetHeight = sourceSwapsAxes ? sourceMeta.width : sourceMeta.height;
  const maskSwapsAxes = typeof maskMeta.orientation === 'number' && maskMeta.orientation >= 5 && maskMeta.orientation <= 8;
  const maskWidth = maskSwapsAxes ? maskMeta.height : maskMeta.width;
  const maskHeight = maskSwapsAxes ? maskMeta.width : maskMeta.height;
  const maskHasExif = typeof maskMeta.orientation === 'number' && maskMeta.orientation > 1;
  if (targetWidth === maskWidth && targetHeight === maskHeight && !maskHasExif) {
    return maskBuffer;
  }
  return sharp(maskBuffer, { limitInputPixels: INPUT_PIXEL_LIMIT })
    .rotate()
    .ensureAlpha()
    .resize(targetWidth, targetHeight, {
      fit: 'fill',
      kernel: sharp.kernel.lanczos3,
    })
    .png()
    .toBuffer();
}
