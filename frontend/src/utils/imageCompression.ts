export type CompressionOptions = {
  quality: number;
  maxEdge: number;
  format: 'auto' | 'image/jpeg' | 'image/png' | 'image/webp';
};

export const COMPRESSION_MAX_EDGES = [0, 2560, 1920, 1600, 1280, 1200, 1024, 800, 640] as const;
export const DEFAULT_COMPRESSION_OPTIONS: CompressionOptions = { quality: 80, maxEdge: 0, format: 'auto' };

export type CompressedImage = {
  blob: Blob;
  name: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  keptOriginal: boolean;
};

export function imageMime(file: Pick<File, 'type' | 'name'>): string | undefined {
  const type = file.type || ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as Record<string, string>)[file.name.split('.').pop()?.toLowerCase() || ''];
  return ['image/jpeg', 'image/png', 'image/webp'].includes(type) ? type : undefined;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
}

export async function compressImage(file: File, options: CompressionOptions): Promise<CompressedImage> {
  const sourceType = imageMime(file);
  if (!sourceType) throw new Error('请选择 JPG、PNG 或 WebP 图片');
  const url = URL.createObjectURL(file);
  const image = new Image();
  const canvas = document.createElement('canvas');
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('无法读取图片，文件可能已损坏'));
      image.src = url;
    });
    const originalWidth = image.naturalWidth;
    const originalHeight = image.naturalHeight;
    const scale = options.maxEdge ? Math.min(1, options.maxEdge / Math.max(originalWidth, originalHeight)) : 1;
    const width = Math.max(1, Math.round(originalWidth * scale));
    const height = Math.max(1, Math.round(originalHeight * scale));
    if (Math.max(width, height) > 16_384 || width * height > 40_000_000) {
      throw new Error('图片分辨率过大，请设置最长边后重试');
    }
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器无法处理图片，请更新浏览器后重试');
    const type = options.format === 'auto' ? (sourceType === 'image/jpeg' ? sourceType : 'image/webp') : options.format;
    if (type === 'image/jpeg') {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    const encoded = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片编码失败，请减小尺寸后重试')), type, options.quality / 100);
    });
    if (options.format !== 'auto' && encoded.type !== type) {
      throw new Error('当前浏览器不支持此导出格式，请选择自动格式后重试');
    }
    const keptOriginal = options.format === 'auto' && scale === 1 && encoded.size >= file.size;
    const blob = keptOriginal ? file : encoded;
    const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as Record<string, string>)[blob.type || sourceType];
    const stem = file.name.replace(/\.[^.]+$/, '').replace(/[\\/\u0000-\u001f\u007f]/g, '_') || 'image';
    return { blob, name: `${stem}-compressed.${extension}`, width, height, originalWidth, originalHeight, keptOriginal };
  } finally {
    URL.revokeObjectURL(url);
    image.src = '';
    canvas.width = canvas.height = 1;
  }
}
