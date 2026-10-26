import sharp from 'sharp';
import { HttpError } from '../utils/httpError';
import { outboundFetch } from './aiProviders/proxyFetch';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const IMGBB_UPLOAD_URL = 'https://api.imgbb.com/1/upload';

export interface HostedImage {
  url: string;
  width: number | null;
  height: number | null;
}

function decodeImageDataUrl(value: string): Buffer {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(value);
  if (!match) throw new HttpError(400, '请选择 PNG、JPG 或 WebP 图片');
  const buffer = Buffer.from(match[2].replace(/[\r\n]/g, ''), 'base64');
  if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) {
    throw new HttpError(400, '图片不能超过 5MB');
  }
  return buffer;
}

function safeUploadName(value: string | undefined): string {
  const stem = (value || 'video-source')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return stem || 'video-source';
}

function responseRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export async function uploadImageToImgBB(
  imageDataUrl: string,
  apiKey: string,
  name?: string,
): Promise<HostedImage> {
  if (!apiKey.trim()) throw new HttpError(400, '管理员尚未配置 ImgBB API Key');

  const input = decodeImageDataUrl(imageDataUrl);
  let normalized: Buffer;
  try {
    normalized = await sharp(input, { limitInputPixels: 80_000_000, failOn: 'error' })
      .rotate()
      .resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
  } catch {
    throw new HttpError(400, '图片文件无效或已损坏');
  }

  const url = new URL(IMGBB_UPLOAD_URL);
  url.searchParams.set('key', apiKey.trim());
  // The source image only needs to remain available while Agnes consumes it.
  url.searchParams.set('expiration', '604800');
  const form = new FormData();
  form.set('name', safeUploadName(name));
  form.set('image', new Blob([normalized], { type: 'image/jpeg' }), 'image.jpg');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await outboundFetch(url, { method: 'POST', body: form, signal: controller.signal });
    const raw = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(raw) as unknown;
    } catch {
      throw new Error('ImgBB 返回了无效响应');
    }
    const root = responseRecord(payload);
    const data = responseRecord(root.data);
    if (!response.ok || root.success === false) {
      const error = responseRecord(root.error);
      const detail = typeof error.message === 'string' ? error.message.trim().slice(0, 300) : '';
      throw new Error(`ImgBB 上传失败${detail ? `：${detail}` : `（HTTP ${response.status}）`}`);
    }
    const hostedUrl = typeof data.url === 'string'
      ? data.url.trim()
      : typeof data.display_url === 'string' ? data.display_url.trim() : '';
    if (!hostedUrl || !/^https:\/\//i.test(hostedUrl)) throw new Error('ImgBB 未返回有效的图片地址');
    return {
      url: hostedUrl,
      width: typeof data.width === 'number' ? data.width : Number.isFinite(Number(data.width)) ? Number(data.width) : null,
      height: typeof data.height === 'number' ? data.height : Number.isFinite(Number(data.height)) ? Number(data.height) : null,
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new HttpError(504, 'ImgBB 上传超时，请稍后重试');
    }
    const message = error instanceof Error && error.message
      ? error.message.slice(0, 500)
      : 'ImgBB 上传失败';
    throw new HttpError(502, message);
  } finally {
    clearTimeout(timer);
  }
}
