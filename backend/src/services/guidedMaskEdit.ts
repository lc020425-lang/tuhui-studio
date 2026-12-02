import sharp from 'sharp';
import { HttpError } from '../utils/httpError';
import type { GenerateOptions } from './aiProviders/types';

const MAX_PIXELS = 4096 * 4096;
const MAX_EDGE = 4096;
const INPUT_OPTIONS = { limitInputPixels: MAX_PIXELS, failOn: 'error' as const, animated: false };
const pngUrl = (buffer: Buffer) => `data:image/png;base64,${buffer.toString('base64')}`;

interface Selection {
  original: Buffer;
  alpha: Buffer;
  width: number;
  height: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function decodeInput(value: string | undefined, mask = false): Buffer {
  const match = /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/=\r\n]+)$/i.exec(value || '');
  if (!match || (mask && match[1].toLowerCase() !== 'png')) throw new HttpError(400, mask ? '蒙版必须是透明 PNG 图片' : '请提供 PNG、JPEG 或 WebP 原图');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > (mask ? 6 : 10) * 1024 * 1024) throw new HttpError(400, mask ? '蒙版大小不能超过 6 MB' : '原图大小不能超过 10 MB');
  return bytes;
}

async function readSelection(sourceImage: string | undefined, mask: string | undefined): Promise<Selection> {
  const sourceBytes = decodeInput(sourceImage);
  const maskBytes = decodeInput(mask, true);
  try {
    const [source, selection, maskMeta] = await Promise.all([
      sharp(sourceBytes, INPUT_OPTIONS).rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
      sharp(maskBytes, INPUT_OPTIONS).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true }),
      sharp(maskBytes, INPUT_OPTIONS).metadata(),
    ]);
    const { width, height } = source.info;
    if (width > MAX_EDGE || height > MAX_EDGE) throw new HttpError(400, '蒙版改图的原图长边不能超过 4096 像素');
    if (maskMeta.format !== 'png' || !maskMeta.hasAlpha) throw new HttpError(400, '蒙版需要包含透明选区');
    if (selection.info.width !== width || selection.info.height !== height) throw new HttpError(400, '蒙版与原图尺寸不一致，请重新涂抹选区');
    let minX = width; let minY = height; let maxX = -1; let maxY = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (selection.data[y * width + x] === 255) continue;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    if (maxX < 0) throw new HttpError(400, '请先涂抹需要修改的区域');
    return { original: source.data, alpha: selection.data, width, height, minX, minY, maxX, maxY };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, '无法读取原图或蒙版，请使用不超过 4096 像素的静态图片');
  }
}

/** Validate before reserving quota; the worker validates the durable input again. */
export async function validateGuidedMaskEditInput(sourceImage?: string, mask?: string): Promise<void> {
  await readSelection(sourceImage, mask);
}

export interface GuidedMaskEdit {
  options: GenerateOptions;
  width: number;
  height: number;
  /** Restore exact normalized source pixels wherever the original mask is opaque. */
  compose(generatedImage: Buffer): Promise<Buffer>;
}

/** A single image-to-image request plus deterministic, lossless masked compositing. */
export async function prepareGuidedMaskEdit(options: GenerateOptions): Promise<GuidedMaskEdit> {
  const selection = await readSelection(options.sourceImage, options.mask);
  const { original, alpha, width, height, minX, minY, maxX, maxY } = selection;
  const span = Math.max(maxX - minX + 1, maxY - minY + 1);
  const size = Math.min(Math.max(width, height), Math.max(64, span + 2 * Math.max(16, Math.ceil(span * 0.2))));
  // Use a square view so providers that always return square images cannot stretch the edit.
  // Padding is only model context; it is never copied into the original image.
  const origin = (start: number, end: number, edge: number) => size <= edge
    ? Math.max(0, Math.min(edge - size, Math.floor((start + end + 1 - size) / 2)))
    : Math.floor((edge - size) / 2);
  const left = origin(minX, maxX, width); const top = origin(minY, maxY, height);
  const guided = Buffer.alloc(size * size * 4, 255);
  const blue = [37, 99, 235];
  for (let y = Math.max(0, top); y < Math.min(height, top + size); y++) {
    for (let x = Math.max(0, left); x < Math.min(width, left + size); x++) {
      const source = (y * width + x) * 4;
      const target = ((y - top) * size + x - left) * 4;
      const tint = (1 - alpha[y * width + x] / 255) * 0.35;
      const opacity = original[source + 3] / 255;
      for (let c = 0; c < 3; c++) {
        const color = original[source + c] * opacity + 255 * (1 - opacity);
        guided[target + c] = Math.round(color * (1 - tint) + blue[c] * tint);
      }
    }
  }
  const annotated = await sharp(guided, { raw: { width: size, height: size, channels: 4 } })
    .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 92 }).toBuffer();
  const percent = (value: number) => Math.round(value / size * 100);
  const prompt = [
    '这是从原图裁出的局部编辑视图。蓝色半透明标注覆盖的区域才是需要修改的区域，蓝色只是选区提示，不是物体本来的颜色。',
    `选区位于输入图横向 ${percent(minX - left)}%–${percent(maxX + 1 - left)}%、纵向 ${percent(minY - top)}%–${percent(maxY + 1 - top)}% 的范围内，具体形状以蓝色标注为准。`,
    '请按修改要求编辑标注区域，并清除输出中的蓝色标注。保持输入图的构图、物体位置、大小、视角和边界完全对齐；不要放大、裁切、移动或重新排版。输出同样方形的完整局部视图，不要加入文字、边框或说明。',
    `修改要求：${options.prompt}`,
  ].join('\n');
  const dimension = Math.max(options.width || 1024, options.height || 1024) >= 2048 ? 2048 : 1024;
  return {
    width, height,
    options: {
      ...options,
      prompt,
      sourceImage: `data:image/jpeg;base64,${annotated.toString('base64')}`,
      sourceImages: undefined,
      mask: undefined,
      aspectRatio: '1:1',
      resolution: dimension >= 2048 ? '2k' : '1k',
      imageSize: dimension >= 2048 ? '2K' : '1K',
      width: dimension,
      height: dimension,
    },
    async compose(generatedImage) {
      const generated = await sharp(generatedImage, INPUT_OPTIONS).rotate().toColourspace('srgb').ensureAlpha()
        .resize(size, size, { fit: 'cover', position: 'centre' }).raw().toBuffer();
      const output = Buffer.from(original);
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const weight = 1 - alpha[y * width + x] / 255;
        if (weight === 0) continue;
        const dest = (y * width + x) * 4;
        const source = ((y - top) * size + x - left) * 4;
        const a = original[dest + 3] / 255 * (1 - weight);
        const b = generated[source + 3] / 255 * weight;
        const opacity = a + b;
        for (let c = 0; c < 3; c++) output[dest + c] = opacity ? Math.round((original[dest + c] * a + generated[source + c] * b) / opacity) : 0;
        output[dest + 3] = Math.round(opacity * 255);
      }
      return sharp(output, { raw: { width, height, channels: 4 } }).png().toBuffer();
    },
  };
}

export { pngUrl as maskEditResultDataUrl };
