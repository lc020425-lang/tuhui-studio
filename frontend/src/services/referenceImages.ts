/** Shared local image reading and normalization for retained editing tools. */
export const REFERENCE_MAX_EDGE = 2048;
export const MASK_EDIT_MAX_EDGE = 4096;
const KEEP_ORIGINAL_BYTES = 4 * 1024 * 1024;
const KEEP_HIGH_RES_ORIGINAL_BYTES = 24 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export function isAcceptedReferenceType(type: string): boolean {
  return ACCEPTED_TYPES.has(type === 'image/jpg' ? 'image/jpeg' : type);
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'));
    reader.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob();
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

/** createImageBitmap covers the common formats; an <img> also decodes SVG and other formats it rejects. */
async function decodeImage(blob: Blob): Promise<DecodedImage> {
  try {
    const bitmap = await createImageBitmap(blob);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  } catch {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      URL.revokeObjectURL(url);
      throw new Error('无法读取这张图片');
    }
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
  }
}

/**
 * Returns a PNG, JPEG or WebP data URL whose long edge is at most `options.maxEdge`
 * (defaults to REFERENCE_MAX_EDGE = 2048; pass `Infinity` for raw-resolution handoffs
 * like image compression, or `4096` for 4K mask editing).
 * Small images in an accepted format are kept byte-for-byte; others are re-encoded
 * (WebP keeps transparency; browsers without WebP encoding fall back to PNG).
 * Mask editors normalize orientation so encoded pixels match the displayed mask,
 * including small phone photos whose original bytes retain EXIF rotation.
 */
export async function toReferenceDataUrl(
  input: Blob | string,
  options: { normalizeOrientation?: boolean; maxEdge?: number } = {},
): Promise<string> {
  const blob = typeof input === 'string' ? await dataUrlToBlob(input) : input;
  if (!blob.type.startsWith('image/')) throw new Error('只能添加图片');
  const maxEdge = options.maxEdge ?? REFERENCE_MAX_EDGE;
  const unlimited = !Number.isFinite(maxEdge) || maxEdge <= 0;

  // Raw-resolution handoff (e.g. 4K -> ImageCompressPage): avoid decoding/re-encoding
  // accepted image formats when EXIF normalization is not requested.
  if (unlimited && !options.normalizeOrientation && isAcceptedReferenceType(blob.type)) {
    const original = typeof input === 'string' && /^data:image\/[a-z]+;base64,/i.test(input) ? input : await readAsDataUrl(blob);
    return original.replace(/^data:image\/jpg;/i, 'data:image/jpeg;');
  }

  const decoded = await decodeImage(blob);
  try {
    if (!decoded.width || !decoded.height) throw new Error('无法读取这张图片');
    const longEdge = Math.max(decoded.width, decoded.height);
    const keepBytesLimit = unlimited
      ? Infinity
      : maxEdge > REFERENCE_MAX_EDGE
        ? KEEP_HIGH_RES_ORIGINAL_BYTES
        : KEEP_ORIGINAL_BYTES;
    if (!options.normalizeOrientation && isAcceptedReferenceType(blob.type) && blob.size <= keepBytesLimit && (unlimited || longEdge <= maxEdge)) {
      const original = typeof input === 'string' && /^data:image\/[a-z]+;base64,/i.test(input) ? input : await readAsDataUrl(blob);
      return original.replace(/^data:image\/jpg;/i, 'data:image/jpeg;');
    }
    const scale = unlimited ? 1 : Math.min(1, maxEdge / longEdge);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(decoded.width * scale));
    canvas.height = Math.max(1, Math.round(decoded.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法处理这张图片');
    context.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
    if (blob.type === 'image/jpeg') return canvas.toDataURL('image/jpeg', 0.92);
    const webp = canvas.toDataURL('image/webp', 0.92);
    return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
  } finally {
    decoded.release();
  }
}
