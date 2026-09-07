import { createHash, randomUUID } from 'node:crypto';
import { BigIntStats } from 'node:fs';
import { lstat, mkdir, open, realpath, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { HttpError } from '../utils/httpError';
import { AssetMime, AssetUpload } from './types';
import { assetMime } from './validation';

export const MAX_ASSET_BYTES = 5 * 1024 * 1024;
export const MAX_ASSET_PIXELS = 20_000_000;
export const MAX_GENERATED_ASSET_BYTES = 64 * 1024 * 1024;
interface ValidatedImage {
  original: Buffer; preview: Buffer; mime: AssetMime; extension: string;
  width: number; height: number; bytes: number; checksum: string;
}
export interface StoredAssetFile {
  mime: AssetMime; width: number; height: number; bytes: number; checksum: string;
  storageKey: string; previewKey: string;
}
export interface AssetFileLease { file: StoredAssetFile; rollback(): Promise<void> }

export function validateAssetImage(upload: AssetUpload): Promise<ValidatedImage> {
  return validateImage(upload, MAX_ASSET_BYTES, 'File exceeds 5 MB');
}

/** Server-only generated output; ordinary multipart uploads still use validateAssetImage. */
export function validateGeneratedAssetImage(upload: AssetUpload): Promise<ValidatedImage> {
  return validateImage(upload, MAX_GENERATED_ASSET_BYTES, 'Generated image exceeds 64 MiB');
}

async function validateImage(upload: AssetUpload, maxBytes: number, sizeError: string): Promise<ValidatedImage> {
  if (!Buffer.isBuffer(upload.bytes) || !upload.bytes.length) throw new HttpError(400, 'A non-empty image is required');
  if (upload.bytes.length > maxBytes) throw new HttpError(413, sizeError);
  const mime = assetMime(upload.mime);
  try {
    const image = sharp(upload.bytes, { limitInputPixels: MAX_ASSET_PIXELS, failOn: 'warning', animated: true });
    const metadata = await image.metadata();
    const detected = metadata.format === 'jpeg' ? 'image/jpeg' : metadata.format === 'png' ? 'image/png' : metadata.format === 'webp' ? 'image/webp' : undefined;
    if (detected !== mime || !metadata.width || !metadata.height || metadata.width * metadata.height > MAX_ASSET_PIXELS || (metadata.pages ?? 1) !== 1) throw new Error('Unsupported image');
    // Decode before writing. The preview does not replace or re-encode original bytes.
    const preview = await image.rotate().resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
    return { original: upload.bytes, preview, mime, extension: mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp',
      width: metadata.width, height: metadata.height, bytes: upload.bytes.length,
      checksum: createHash('sha256').update(upload.bytes).digest('hex') };
  } catch { throw new HttpError(400, 'Invalid, oversized-pixel or unsupported image'); }
}

function sameFile(a: BigIntStats, b: BigIntStats) { return a.dev === b.dev && a.ino === b.ino; }
function missing(error: unknown): boolean { return error instanceof Error && 'code' in error && error.code === 'ENOENT'; }

/** Opaque per-upload directories. Never trusts filename, caller storageKey, or an external URL.
 * Rollback holds identities of only the files created by this lease; it never recursively deletes.
 * UPLOAD_DIR and its administrators must be trusted; this is not protection against a hostile OS.
 */
export function createAssetStorage(uploadDir: string) {
  if (!uploadDir || !path.isAbsolute(uploadDir)) throw new Error('Assets require an absolute configured UPLOAD_DIR');
  const root = path.join(path.resolve(uploadDir), 'assets');
  async function checkDirectory(directory: string) {
    const stat = await lstat(directory, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.resolve(await realpath(directory)) !== directory) throw new HttpError(500, 'Unsafe asset storage directory');
    return stat;
  }
  async function ensureRoot() {
    await mkdir(uploadDir, { recursive: true });
    await checkDirectory(path.resolve(uploadDir));
    try { await mkdir(root); } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }
    await checkDirectory(root);
  }
  async function store(image: ValidatedImage): Promise<AssetFileLease> {
    await ensureRoot();
    const key = randomUUID();
    const directory = path.join(root, key);
    await mkdir(directory); // No recursive mkdir: collisions never claim preexisting files.
    const directoryIdentity = await checkDirectory(directory);
    const owned: { filename: string; identity: BigIntStats }[] = [];
    const rollback = async () => {
      // Check every parent again before unlinking; do not follow replaced directories/links.
      await checkDirectory(root);
      let current: BigIntStats;
      try { current = await checkDirectory(directory); } catch (error) { if (missing(error)) return; throw error; }
      if (!sameFile(current, directoryIdentity)) throw new Error('Asset compensation refused a replaced directory');
      for (const entry of owned) {
        try {
          const stat = await lstat(entry.filename, { bigint: true });
          if (stat.isFile() && sameFile(stat, entry.identity)) await unlink(entry.filename);
        } catch (error) { if (!missing(error)) throw error; }
      }
      // rmdir only succeeds when empty; any unowned content is always preserved.
      try { await rmdir(directory); } catch (error) {
        if (!missing(error) && !(error instanceof Error && 'code' in error && error.code === 'ENOTEMPTY')) throw error;
      }
    };
    const write = async (name: string, data: Buffer) => {
      const filename = path.join(directory, name);
      const handle = await open(filename, 'wx', 0o600);
      try {
        owned.push({ filename, identity: await handle.stat({ bigint: true }) });
        await handle.writeFile(data); await handle.sync();
      } finally { await handle.close(); }
    };
    const storageKey = `${key}/original.${image.extension}`;
    const previewKey = `${key}/preview.webp`;
    try {
      await write(`original.${image.extension}`, image.original);
      await write('preview.webp', image.preview);
      return { file: { mime: image.mime, width: image.width, height: image.height, bytes: image.bytes, checksum: image.checksum, storageKey, previewKey }, rollback };
    } catch (error) { await rollback(); throw error; }
  }
  async function read(key: string, expectedBytes?: number, checksum?: string): Promise<Buffer> {
    if (!/^[0-9a-f-]{36}\/(original\.(png|jpg|webp)|preview\.webp)$/.test(key)) throw new HttpError(404, 'Asset content not found');
    try {
      // Only an exact, trusted DB byte count opts generated originals into the larger cap.
      if (expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > MAX_GENERATED_ASSET_BYTES)) throw new Error('Invalid expected size');
      const limit = expectedBytes === undefined ? MAX_ASSET_BYTES : MAX_GENERATED_ASSET_BYTES;
      await checkDirectory(root);
      const filename = path.join(root, key);
      await checkDirectory(path.dirname(filename));
      const stat = await lstat(filename, { bigint: true });
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > BigInt(limit) || (expectedBytes !== undefined && stat.size !== BigInt(expectedBytes))) throw new Error('Invalid stored file');
      const handle = await open(filename, 'r');
      try {
        if (!sameFile(stat, await handle.stat({ bigint: true }))) throw new Error('Replaced file');
        // Bound allocation and IO even if a corrupt file grows after lstat.
        const buffer = Buffer.alloc(Number(stat.size) + 1);
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        if (BigInt(length) !== stat.size || (await handle.stat({ bigint: true })).size !== stat.size) throw new Error('File changed during read');
        const bytes = buffer.subarray(0, length);
        if (expectedBytes !== undefined && bytes.length !== expectedBytes) throw new Error('File size mismatch');
        if (checksum && createHash('sha256').update(bytes).digest('hex') !== checksum) throw new Error('File checksum mismatch');
        return bytes;
      } finally { await handle.close(); }
    } catch { throw new HttpError(404, 'Asset content not found'); }
  }
  return { store, read };
}
