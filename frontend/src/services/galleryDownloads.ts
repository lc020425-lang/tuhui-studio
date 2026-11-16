import { saveAs } from 'file-saver';
import { isLocalVideoMediaUrl } from '../lib/videoMedia';

export interface GalleryDownload {
  id: string;
  url: string;
  kind: 'image' | 'video';
}

// Keep batch downloads bounded: video files must not exhaust the browser's memory.
export const MAX_GALLERY_DOWNLOAD_BYTES = 200 * 1024 * 1024;
export const MAX_GALLERY_DOWNLOAD_ITEMS = 50;
const extensions: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/avif': 'avif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
};

async function readFile(item: GalleryDownload, remaining: number, signal?: AbortSignal) {
  if (item.kind === 'video' && !isLocalVideoMediaUrl(item.url)) throw new Error('原视频尚未归档，暂不能下载，请回到视频任务核对');
  const url = new URL(item.url, window.location.origin);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('下载地址无效');
  // Access URLs already carry the scoped media credential. Never forward session tokens to remote URLs.
  const response = await fetch(url.href, { signal, credentials: url.origin === window.location.origin ? 'same-origin' : 'omit' });
  if (!response.ok) throw new Error(`下载失败（${response.status}），请刷新画廊后重试`);
  const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const reject = async (message: string): Promise<never> => {
    await response.body?.cancel();
    throw new Error(message);
  };
  if (mime && !mime.startsWith(`${item.kind}/`) && mime !== 'application/octet-stream') return reject('下载内容不是有效的媒体文件');
  const length = Number(response.headers.get('content-length'));
  if (length > remaining) return reject('下载总大小超过 200 MB，请减少选择数量或分别下载');
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  if (response.body) {
    const reader = response.body.getReader();
    try {
      while (true) {
        signal?.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > remaining) {
          await reader.cancel();
          throw new Error('下载总大小超过 200 MB，请减少选择数量或分别下载');
        }
        chunks.push(new Uint8Array(value));
      }
    } finally { reader.releaseLock(); }
  } else {
    const data = new Uint8Array(await response.arrayBuffer());
    size = data.byteLength;
    if (size > remaining) throw new Error('下载总大小超过 200 MB，请减少选择数量或分别下载');
    chunks.push(data);
  }
  if (size === 0) throw new Error('文件为空，无法下载');
  const fallback = url.pathname.match(/\.(png|jpe?g|webp|gif|avif|mp4|webm|mov)$/i)?.[1]?.toLowerCase();
  const extension = extensions[mime] || fallback || (item.kind === 'image' ? 'png' : 'mp4');
  const safeId = item.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return { name: `gallery-${item.kind}-${safeId}.${extension}`, data: new Blob(chunks, { type: mime || `${item.kind}/${extension}` }), size };
}

/** All-or-nothing ZIP: failures never silently produce an incomplete archive. */
export async function downloadGalleryMedia(items: GalleryDownload[], options: {
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
} = {}): Promise<void> {
  if (!items.length) throw new Error('请先选择作品');
  if (items.length > MAX_GALLERY_DOWNLOAD_ITEMS) throw new Error('每次最多下载 50 个作品，请分批选择');
  let remaining = MAX_GALLERY_DOWNLOAD_BYTES;
  const files: Array<{ name: string; data: Blob }> = [];
  for (const item of items) {
    options.signal?.throwIfAborted();
    const file = await readFile(item, remaining, options.signal);
    remaining -= file.size;
    files.push(file);
    options.onProgress?.(files.length, items.length);
  }
  options.signal?.throwIfAborted();
  if (files.length === 1) {
    saveAs(files[0].data, files[0].name);
  } else {
    const { createZip } = await import('../lib/zip');
    const zip = await createZip(files);
    options.signal?.throwIfAborted();
    saveAs(zip, 'gallery-selection.zip');
  }
}
