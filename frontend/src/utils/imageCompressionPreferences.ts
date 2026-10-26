import { COMPRESSION_MAX_EDGES, DEFAULT_COMPRESSION_OPTIONS, type CompressionOptions } from './imageCompression';

const key = (userId: string | null) => 'tuhui:image-compression:v1:' + (userId || 'signed-out');
const formats: CompressionOptions['format'][] = ['auto', 'image/jpeg', 'image/png', 'image/webp'];

/** Only preferences are persisted; uploaded files and their object URLs stay in memory. */
export function readCompressionPreferences(userId: string | null): CompressionOptions {
  const defaults = { ...DEFAULT_COMPRESSION_OPTIONS };
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key(userId)) || 'null');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return defaults;
    const value = stored as Partial<CompressionOptions>;
    return {
      quality: typeof value.quality === 'number' && Number.isInteger(value.quality) && value.quality >= 10 && value.quality <= 100 ? value.quality : defaults.quality,
      maxEdge: typeof value.maxEdge === 'number' && COMPRESSION_MAX_EDGES.some(edge => edge === value.maxEdge) ? value.maxEdge : defaults.maxEdge,
      format: value.format && formats.includes(value.format) ? value.format : defaults.format,
    };
  } catch { return defaults; }
}

export function writeCompressionPreferences(userId: string | null, options: CompressionOptions): void {
  try { localStorage.setItem(key(userId), JSON.stringify(options)); }
  catch { /* Compression remains usable when browser storage is unavailable. */ }
}
