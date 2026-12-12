import path from 'path';
import { imageMaster } from './imageArtifacts';
import { removeStoredFile } from './storagePathGuard';
import { promises as fs } from 'fs';
import { promises as dns } from 'dns';
import type { LookupAddress } from 'dns';
import { isIP } from 'net';
import http, { IncomingMessage } from 'http';
import https from 'https';
import { randomUUID } from 'crypto';
import sharp, { type OutputInfo } from 'sharp';
import { environment } from '../config/environment';
import { logger } from '../utils/logger';
import { isBlockedIpAddress, isFakeIpBenchmarkAddress } from '../utils/safeRemoteUrl';
import { getGlobalOutboundProxyUrl, isLoopbackUrl, outboundFetch } from './aiProviders/proxyFetch';
import { GenerateResult } from './aiProviders/types';
import { storedImageMaxDimension } from './imageDimensions';
import {
  type AspectMismatchMode,
  attachStoredImageMetadata,
  postProcessGeneratedImage,
  readStoredImageMetadata,
  type StoredImageMetadata,
} from './imagePostProcessor';

export { readStoredImageMetadata as getStoredImageMetadata, type StoredImageMetadata };

const ALLOWED_IMAGE_FORMATS = new Set(['png', 'jpeg', 'webp', 'gif']);
const ORIGINAL_EXTENSIONS: Record<string, string> = { png: 'png', jpeg: 'jpg', webp: 'webp', gif: 'gif' };
const PUBLIC_PREFIX = '/uploads/';
const LIMITED_IMAGE_MAX_BYTES = 5_000_000;

export interface StoredImage {
  imageUrl: string;
  thumbnailUrl: string;
}

export interface StorageRemovalResult {
  failedPaths: string[];
}

export interface SaveImageOptions {
  width?: number;
  height?: number;
  resolution?: '1k' | '2k' | '4k';
  limitFileSize?: boolean;
  preserveOriginal?: boolean;
  /** Preserve a larger upstream raster separately, without changing the requested rendition. */
  keepMaster?: boolean;
  outputFormat?: 'png' | 'jpeg' | 'webp' | 'gif';
  outputCompression?: number;
  upscale?: boolean;
  aspectMismatchMode?: AspectMismatchMode;
  proxyUrl?: string | null;
}

interface ImageStorage {
  ensureReady(): Promise<void>;
  save(id: string, result: GenerateResult, requestedSize?: SaveImageOptions): Promise<StoredImage>;
  saveStudyReference(id: string, source: string): Promise<string | null>;
  remove(urls: Array<string | null | undefined>): Promise<StorageRemovalResult>;
}

// 运行时缓存的上传目录（管理后台可配置）。优先级：DB 配置 > 环境变量 > 默认 ./uploads
let configuredUploadDir: string | null = null;

/** 供 admin 保存 upload_dir 后调用，热更新目录（无需重启） */
export function setUploadDirectory(dir: string | null | undefined): void {
  const trimmed = dir?.trim();
  configuredUploadDir = trimmed ? path.resolve(trimmed) : null;
}

export function getUploadDirectory(): string {
  if (configuredUploadDir) return configuredUploadDir;
  return path.resolve(process.env.UPLOAD_DIR || './uploads');
}

/** Store project-local directories relative to the backend working directory. */
export function storageDirectoryForRecord(directory = getUploadDirectory()): string {
  const absolute = path.resolve(directory);
  const relative = path.relative(path.resolve('.'), absolute);
  if (!relative) return '.';
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
    return `.${path.sep}${relative}`;
  }
  return absolute;
}

export function localStoragePath(root: string, publicUrl: string): string | null {
  const urlPath = publicUrl.split('?', 1)[0];
  if (!urlPath.startsWith(PUBLIC_PREFIX)) return null;

  let relativePath: string;
  try {
    relativePath = decodeURIComponent(urlPath.slice(PUBLIC_PREFIX.length));
  } catch {
    return null;
  }

  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, relativePath);
  return target.startsWith(`${resolvedRoot}${path.sep}`) ? target : null;
}

async function containsStoredFile(root: string, urls: string[]): Promise<boolean> {
  for (const url of urls) {
    const target = localStoragePath(root, url);
    if (!target) continue;
    try {
      await fs.access(target);
      return true;
    } catch {
      // Check the next URL before falling back to the active directory.
    }
  }
  return false;
}

/**
 * Resolve legacy absolute storage paths after a project is moved to another PC.
 * If the old path no longer contains the recorded file, use the active upload root.
 */
export async function resolveImageStorageDirectory(
  recordedDirectory: string | null | undefined,
  urls: string[],
): Promise<string> {
  const activeDirectory = getUploadDirectory();
  if (!recordedDirectory?.trim()) return activeDirectory;

  const recorded = path.resolve(recordedDirectory);
  if (recorded === activeDirectory || await containsStoredFile(recorded, urls)) return recorded;
  if (await containsStoredFile(activeDirectory, urls)) return activeDirectory;
  return recorded;
}

function assertSafeRemoteUrl(url: URL): void {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Remote image URL is not allowed');
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname
    || hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
  ) {
    throw new Error('Remote image URL is not allowed');
  }
  if (isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) throw new Error('Remote image URL is not allowed');
    return;
  }
}

// Node.js HTTP internals can call the lookup function in two modes:
//   • normal  (all: false/undefined): callback(err, address: string, family: number)
//   • all     (all: true)           : callback(err, addresses: LookupAddress[])
// We must respond in whichever mode was requested, otherwise Node.js throws
// "Invalid IP address: undefined" when it tries to read .address from a plain string.
type LookupCallback =
  | ((err: NodeJS.ErrnoException | null, address: string,         family: number) => void)
  | ((err: NodeJS.ErrnoException | null, addresses: LookupAddress[])              => void);

const safeLookup = ((hostname: string, options: unknown, callback: LookupCallback) => {
  const opts = options as { family?: number; all?: boolean } | null;
  const requestedAll    = opts?.all    === true;
  const requestedFamily = opts?.family ?? 0;

  void dns.lookup(hostname, { all: true, verbatim: true })
    .then(addresses => {
      // Block if any resolved address is private/reserved (prevents DNS-rebind)
      if (addresses.length === 0 || addresses.some(r => isBlockedIpAddress(r.address))) {
        if (requestedAll) {
          (callback as (err: NodeJS.ErrnoException | null, a: LookupAddress[]) => void)(
            new Error('Remote image URL is not allowed'), [],
          );
        } else {
          (callback as (err: NodeJS.ErrnoException | null, a: string, f: number) => void)(
            new Error('Remote image URL is not allowed'), '', 0,
          );
        }
        return;
      }

      if (requestedAll) {
        // Return all safe addresses, optionally filtered by family
        const result = requestedFamily
          ? addresses.filter(a => a.family === requestedFamily)
          : addresses;
        (callback as (err: null, a: LookupAddress[]) => void)(
          null, result.length > 0 ? result : addresses,
        );
      } else {
        // Return a single address matching the requested family (or first available)
        const match  = requestedFamily ? addresses.find(a => a.family === requestedFamily) : undefined;
        const chosen = match ?? addresses[0];
        if (!chosen?.address) {
          (callback as (err: NodeJS.ErrnoException | null, a: string, f: number) => void)(
            new Error('Remote image URL is not allowed'), '', 0,
          );
          return;
        }
        (callback as (err: null, a: string, f: number) => void)(null, chosen.address, chosen.family);
      }
    })
    .catch(err => {
      if (requestedAll) {
        (callback as (err: NodeJS.ErrnoException | null, a: LookupAddress[]) => void)(err as NodeJS.ErrnoException, []);
      } else {
        (callback as (err: NodeJS.ErrnoException | null, a: string, f: number) => void)(err as NodeJS.ErrnoException, '', 0);
      }
    });
}) as NonNullable<http.RequestOptions['lookup']>;

function requestRemoteImage(url: URL, headers?: Record<string, string>): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const request = client.get({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      headers: { Accept: 'image/png,image/jpeg,image/webp,image/gif', ...headers },
      lookup: safeLookup,
      agent: false,
    }, response => resolve(response));
    request.setTimeout(30_000, () => request.destroy(new Error('Remote image request timed out')));
    request.on('error', reject);
  });
}

async function readLimitedBody(response: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const contentLength = response.headers['content-length'];
  const declaredLength = Number(Array.isArray(contentLength) ? contentLength[0] : contentLength || 0);
  if (declaredLength > maxBytes) throw new Error('Remote image exceeds the configured size limit');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const value of response) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    total += chunk.byteLength;
    if (total > maxBytes) {
      response.destroy();
      throw new Error('Remote image exceeds the configured size limit');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function readLimitedWebBody(response: globalThis.Response, maxBytes: number): Promise<Buffer> {
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Remote image exceeds the configured size limit');
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error('Remote image exceeds the configured size limit');
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('Remote image exceeds the configured size limit');
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new Error('Remote image request timed out');
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function requestRemoteImageThroughProxy(
  url: URL,
  proxyUrl: string,
  headers?: Record<string, string>,
): Promise<globalThis.Response> {
  try {
    return await outboundFetch(url, {
      method: 'GET',
      headers: { Accept: 'image/png,image/jpeg,image/webp,image/gif', ...headers },
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    }, proxyUrl);
  } catch (error) {
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new Error('Remote image request timed out');
    }
    throw error;
  }
}

async function assertProxySafeRemoteHost(url: URL): Promise<void> {
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || isIP(hostname)) return;
  let addresses: LookupAddress[];
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    // Allow remote-only hostnames to resolve via the outbound proxy (e.g. SOCKS5h).
    return;
  }
  if (addresses.some(record => !isFakeIpBenchmarkAddress(record.address) && isBlockedIpAddress(record.address))) {
    throw new Error('Remote image URL is not allowed');
  }
}

async function downloadImage(
  source: string,
  maxBytes = environment.maxImageBytes,
  headers?: Record<string, string>,
  proxyUrl?: string | null,
): Promise<Buffer> {
  let current = new URL(source);
  const effectiveProxyUrl = proxyUrl?.trim() || getGlobalOutboundProxyUrl();
  for (let redirect = 0; redirect <= 3; redirect += 1) {
    assertSafeRemoteUrl(current);

    if (effectiveProxyUrl && !isLoopbackUrl(current)) {
      await assertProxySafeRemoteHost(current);
      const response = await requestRemoteImageThroughProxy(current, effectiveProxyUrl, headers);
      const status = response.status;
      if (status >= 300 && status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location || redirect === 3) throw new Error('Remote image redirected too many times');
        current = new URL(location, current);
        continue;
      }
      if (status < 200 || status >= 300) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Remote image request failed with HTTP ${status}`);
      }
      const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (contentType && !contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Remote response is not an image (${contentType})`);
      }
      return readLimitedWebBody(response, maxBytes);
    }

    const response = await requestRemoteImage(current, headers);
    const status = response.statusCode || 0;

    if (status >= 300 && status < 400) {
      const header = response.headers.location;
      const location = Array.isArray(header) ? header[0] : header;
      response.resume();
      if (!location || redirect === 3) throw new Error('Remote image redirected too many times');
      current = new URL(location, current);
      continue;
    }
    if (status < 200 || status >= 300) {
      response.resume();
      throw new Error(`Remote image request failed with HTTP ${status}`);
    }

    const header = response.headers['content-type'];
    const contentType = (Array.isArray(header) ? header[0] : header || '').split(';')[0].trim().toLowerCase();
    if (contentType && !contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
      response.resume();
      throw new Error(`Remote response is not an image (${contentType})`);
    }
    return readLimitedBody(response, maxBytes);
  }
  throw new Error('Remote image download failed');
}

const TREND_DOWNLOAD_MAX_BYTES = 8 * 1024 * 1024;
const TREND_OUTPUT_MAX_BYTES = 2 * 1024 * 1024;

export async function downloadRemoteImageDataUri(source: string, referer?: string): Promise<string> {
  // ponytail: 8MB download then 1024px JPEG under 2MB; raise the cap if CDNs serve larger originals.
  const headers: Record<string, string> = {
    Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
    'User-Agent': 'Mozilla/5.0 (compatible; DrawBot/1.0)',
  };
  if (referer && /^https:\/\//i.test(referer)) headers.Referer = referer;
  const input = await downloadImage(source, TREND_DOWNLOAD_MAX_BYTES, headers);
  let jpeg = await sharp(input, { limitInputPixels: 40_000_000, failOn: 'error', animated: false })
    .rotate()
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 80 })
    .toBuffer();
  if (jpeg.length > TREND_OUTPUT_MAX_BYTES) jpeg = await sharp(jpeg).jpeg({ quality: 60 }).toBuffer();
  if (!jpeg.length || jpeg.length > TREND_OUTPUT_MAX_BYTES) throw new Error('Remote image exceeds the configured size limit');
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
}

function decodeDataUrl(source: string): Buffer {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(source);
  if (!match) throw new Error('Invalid or unsupported image data URL');

  const buffer = Buffer.from(match[2].replace(/[\r\n]/g, ''), 'base64');
  if (buffer.length === 0 || buffer.length > environment.maxImageBytes) {
    throw new Error('Image data exceeds the configured size limit');
  }
  return buffer;
}

/** Read provider output using the same size limits and SSRF protection as storage. */
export async function readGeneratedImageBuffer(
  source: string,
  options?: { proxyUrl?: string | null },
): Promise<Buffer> {
  return source.startsWith('data:')
    ? decodeDataUrl(source)
    : downloadImage(source, environment.maxImageBytes, undefined, options?.proxyUrl);
}

// Best effort: running out of storage must not lose a successful paid result.
// Write only a private, attempt-scoped sibling. No DB row points at it until
// both the rendition and thumbnail have been committed by the worker.
async function saveMaster(root: string, name: string, data: Buffer): Promise<string | undefined> {
  let created = false;
  const file = path.join(root, name);
  try {
    const space = await fs.statfs(root);
    if (space.bavail * space.bsize - data.length < 1024 ** 3) {
      logger.warn('Skipped high-resolution master: less than 1 GiB would remain');
      return undefined;
    }
    const handle = await fs.open(file, 'wx', 0o600);
    created = true;
    try {
      await handle.writeFile(data);
    } finally {
      await handle.close();
    }
    return file;
  } catch {
    if (created) await fs.rm(file, { force: true }).catch(() => undefined);
    logger.warn('Unable to store optional high-resolution master');
    return undefined;
  }
}

export class LocalImageStorage implements ImageStorage {
  private readonly root: string;
  private readonly thumbnailRoot: string;

  constructor(root = getUploadDirectory()) {
    this.root = path.resolve(root);
    this.thumbnailRoot = path.join(this.root, 'thumbnails');
  }

  async ensureReady(): Promise<void> {
    await Promise.all([
      fs.mkdir(this.root, { recursive: true }),
      fs.mkdir(this.thumbnailRoot, { recursive: true }),
    ]);
  }

  async save(id: string, result: GenerateResult, requestedSize?: SaveImageOptions): Promise<StoredImage> {
    await this.ensureReady();
    let input = await readGeneratedImageBuffer(result.imageUrl, { proxyUrl: requestedSize?.proxyUrl });

    let metadata = await sharp(input, { limitInputPixels: 100_000_000, failOn: 'error', animated: false }).metadata();
    if (!metadata.format || !ALLOWED_IMAGE_FORMATS.has(metadata.format)) {
      throw new Error('Generated image format is not supported');
    }
    // GIF output must remain byte-for-byte unchanged; raster post-processing would collapse animation into one frame.
    const isGif = metadata.format === 'gif'
      || (input.length >= 6 && (input.subarray(0, 6).toString('ascii') === 'GIF87a' || input.subarray(0, 6).toString('ascii') === 'GIF89a'));

    const initialSwapsAxes = !isGif && typeof metadata.orientation === 'number' && metadata.orientation >= 5 && metadata.orientation <= 8;
    const originalWidth = initialSwapsAxes ? (metadata.height ?? null) : (metadata.width ?? null);
    const originalHeight = initialSwapsAxes ? (metadata.width ?? null) : (metadata.height ?? null);
    const masterInput = requestedSize?.keepMaster && !isGif && !requestedSize.preserveOriginal
      ? { data: input, extension: ORIGINAL_EXTENSIONS[metadata.format] }
      : undefined;
    let upscaled = false;
    let resized = false;
    let cropped = false;
    let padded = false;
    let formatConverted = false;

    // 按请求尺寸保留（4K 或 >=2880px 时至少保留 4096px 上限）；除 preserveOriginal/limitFileSize 外，只要指定目标尺寸即以无白边 cover 模式对齐精确比例/尺寸。
    const baseMaxDimension = storedImageMaxDimension(requestedSize?.width, requestedSize?.height);
    const requestedEdge = Math.max(requestedSize?.width || 0, requestedSize?.height || 0);
    const maxDimension = requestedSize?.resolution === '4k' || requestedEdge >= 2880
      ? Math.max(4096, requestedEdge, baseMaxDimension)
      : baseMaxDimension;
    const rasterOutputFormat: 'png' | 'jpeg' | 'webp' | undefined =
      requestedSize?.outputFormat && requestedSize.outputFormat !== 'gif'
        ? requestedSize.outputFormat
        : undefined;
    const wantsFormatConversion = Boolean(
      !isGif
      && !requestedSize?.limitFileSize
      && !requestedSize?.preserveOriginal
      && rasterOutputFormat
      && (rasterOutputFormat !== metadata.format || typeof requestedSize?.outputCompression === 'number'),
    );
    const wantsTargetDimensions = Boolean(
      !isGif
      && !requestedSize?.limitFileSize
      && !requestedSize?.preserveOriginal
      && requestedSize?.width
      && requestedSize?.height,
    );
    const wantsUpscale = Boolean(
      wantsTargetDimensions
      && requestedSize?.upscale === true,
    );
    if (wantsFormatConversion || wantsTargetDimensions) {
      const processed = await postProcessGeneratedImage(input, `image/${metadata.format}`, {
        targetWidth: requestedSize?.width,
        targetHeight: requestedSize?.height,
        outputFormat: rasterOutputFormat,
        outputCompression: requestedSize?.outputCompression,
        upscaleIfSmaller: wantsUpscale,
        enforceTargetDimensions: wantsTargetDimensions,
        aspectMismatchMode: requestedSize?.aspectMismatchMode ?? 'cover',
        maxDimension,
      });
      input = processed.buffer;
      upscaled = processed.upscaled;
      resized = processed.resized;
      cropped = processed.cropped;
      padded = processed.padded;
      formatConverted = processed.formatConverted;
      metadata = await sharp(input, { limitInputPixels: 100_000_000, failOn: 'error' }).metadata();
    }
    // Re-encoding a result that already fits only costs time and quality, so keep the provider's bytes.
    const keepOriginal = isGif || (!requestedSize?.limitFileSize
      && (requestedSize?.preserveOriginal === true || (Boolean(metadata.width && metadata.height)
      && Math.max(metadata.width!, metadata.height!) <= maxDimension
      && (metadata.orientation ?? 1) === 1)));
    const transparent = !isGif && requestedSize?.limitFileSize && metadata.hasAlpha
      && !(await sharp(input).stats()).isOpaque;
    const fallbackFormat: 'png' | 'jpeg' | 'webp' = rasterOutputFormat ?? 'png';
    const extension = isGif
      ? 'gif'
      : keepOriginal
        ? ORIGINAL_EXTENSIONS[metadata.format]
        : requestedSize?.limitFileSize
          ? (transparent ? 'png' : 'jpg')
          : ORIGINAL_EXTENSIONS[fallbackFormat];
    let originalName = `${id}.${extension}`;
    const thumbnailName = `${id}.webp`;
    let originalPath = path.join(this.root, originalName);
    let masterPath: string | undefined;
    const thumbnailPath = path.join(this.thumbnailRoot, thumbnailName);
    const token = randomUUID();
    const temporaryOriginal = `${originalPath}.${token}.tmp`;
    const temporaryThumbnail = `${thumbnailPath}.${token}.tmp`;
    const currentSwapsAxes = !isGif && typeof metadata.orientation === 'number' && metadata.orientation >= 5 && metadata.orientation <= 8;
    let outputWidth: number | null = currentSwapsAxes ? (metadata.height ?? originalWidth) : (metadata.width ?? originalWidth);
    let outputHeight: number | null = currentSwapsAxes ? (metadata.width ?? originalHeight) : (metadata.height ?? originalHeight);
    let outputFormat: string | null = isGif ? 'gif' : (metadata.format ?? null);

    try {
      if (!isGif && requestedSize?.limitFileSize) {
        let encoded: { data: Buffer; info: OutputInfo } | undefined;
        // PNG keeps transparency; opaque images use JPEG. Resize only after compression cannot meet the cap.
        for (let dimension = maxDimension; dimension >= 256 && !encoded; dimension = Math.floor(dimension * 0.8)) {
          for (const quality of transparent ? [90] : [92, 85, 75, 65]) {
            const image = sharp(input, { limitInputPixels: 100_000_000, failOn: 'error' })
              .rotate()
              .resize({ width: dimension, height: dimension, fit: 'inside', withoutEnlargement: true });
            const candidate = await (transparent ? image.png({ compressionLevel: 6 }) : image.jpeg({ quality }))
              .toBuffer({ resolveWithObject: true });
            if (candidate.data.length < LIMITED_IMAGE_MAX_BYTES) { encoded = candidate; break; }
          }
        }
        if (!encoded) throw new Error('Unable to compress generated image below 5MB');
        await fs.writeFile(temporaryOriginal, encoded.data);
        outputWidth = encoded.info.width ?? outputWidth;
        outputHeight = encoded.info.height ?? outputHeight;
        outputFormat = encoded.info.format ?? (transparent ? 'png' : 'jpeg');
        resized = resized || outputWidth !== originalWidth || outputHeight !== originalHeight;
        formatConverted = formatConverted || outputFormat !== metadata.format;
      } else if (keepOriginal) {
        await fs.writeFile(temporaryOriginal, input);
      } else {
        const fallbackQuality = typeof requestedSize?.outputCompression === 'number'
          && Number.isFinite(requestedSize.outputCompression)
          ? Math.max(1, Math.min(100, Math.round(requestedSize.outputCompression)))
          : 90;
        let fallbackPipeline = sharp(input, { limitInputPixels: 100_000_000, failOn: 'error' })
          .rotate()
          .resize({ width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true });
        if (fallbackFormat === 'jpeg') {
          fallbackPipeline = fallbackPipeline
            .flatten({ background: '#ffffff' })
            .jpeg({ quality: fallbackQuality, mozjpeg: true });
        } else if (fallbackFormat === 'webp') {
          fallbackPipeline = fallbackPipeline.webp({ quality: fallbackQuality });
        } else {
          // No effort/quality/colours options: sharp treats any of them as a request for a 256-colour palette.
          fallbackPipeline = fallbackPipeline.png({ compressionLevel: 6 });
        }
        const writtenInfo = await fallbackPipeline.toFile(temporaryOriginal);
        outputWidth = writtenInfo.width ?? outputWidth;
        outputHeight = writtenInfo.height ?? outputHeight;
        outputFormat = fallbackFormat;
        resized = resized || outputWidth !== originalWidth || outputHeight !== originalHeight;
        formatConverted = formatConverted || outputFormat !== metadata.format;
      }
      // Decode frame 0 from the in-memory input: libvips can keep a file it read open, which blocks rename on Windows.
      await sharp(input, { limitInputPixels: 100_000_000, failOn: 'error', animated: false })
        .rotate()
        .resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toFile(temporaryThumbnail);
      if (masterInput && originalWidth && originalHeight && outputWidth && outputHeight
        && originalWidth * originalHeight > outputWidth * outputHeight) {
        const marked = id + '-hd-' + masterInput.extension + '.' + extension;
        const master = imageMaster(PUBLIC_PREFIX + marked, id);
        if (master) masterPath = await saveMaster(this.root, master.name, masterInput.data);
        if (masterPath) {
          originalName = marked;
          originalPath = path.join(this.root, marked);
        }
      }
      await fs.rename(temporaryOriginal, originalPath);
      await fs.rename(temporaryThumbnail, thumbnailPath);
    } catch (error) {
      await Promise.allSettled([
        ...(masterPath ? [fs.rm(masterPath, { force: true, maxRetries: 3, retryDelay: 100 })] : []),
        fs.rm(temporaryOriginal, { force: true, maxRetries: 3, retryDelay: 100 }),
        fs.rm(temporaryThumbnail, { force: true, maxRetries: 3, retryDelay: 100 }),
        fs.rm(originalPath, { force: true, maxRetries: 3, retryDelay: 100 }),
        fs.rm(thumbnailPath, { force: true, maxRetries: 3, retryDelay: 100 }),
      ]);
      throw error;
    }

    return attachStoredImageMetadata(
      {
        imageUrl: `${PUBLIC_PREFIX}${originalName}`,
        thumbnailUrl: `${PUBLIC_PREFIX}thumbnails/${thumbnailName}`,
      },
      {
        originalWidth,
        originalHeight,
        outputWidth,
        outputHeight,
        upscaled,
        resized,
        cropped,
        padded,
        formatConverted,
        outputFormat,
      },
    );
  }

  async saveStudyReference(id: string, source: string): Promise<string | null> {
    let temporary = '';
    try {
      const input = await readGeneratedImageBuffer(source);
      await this.ensureReady();
      const directory = path.join(this.root, 'study-references');
      await fs.mkdir(directory, { recursive: true });
      const target = path.join(directory, `${id}.webp`);
      temporary = `${target}.${randomUUID()}.tmp`;
      await sharp(input, { limitInputPixels: 25_000_000, failOn: 'error' })
        .rotate()
        .resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 75 })
        .toFile(temporary);
      await fs.rename(temporary, target);
      return `${PUBLIC_PREFIX}study-references/${id}.webp`;
    } catch (error) {
      if (temporary) await fs.rm(temporary, { force: true }).catch(() => undefined);
      logger.warn(`Unable to keep study reference for ${id}: ${String(error)}`);
      return null;
    }
  }

  async remove(urls: Array<string | null | undefined>): Promise<StorageRemovalResult> {
    const targets = [...new Set(urls.flatMap(url => {
      if (!url?.startsWith(PUBLIC_PREFIX)) return [];
      let relativePath: string;
      try {
        relativePath = decodeURIComponent(url.slice(PUBLIC_PREFIX.length));
      } catch {
        return [];
      }
      const target = path.resolve(this.root, relativePath);
      const rootPrefix = `${this.root}${path.sep}`;
      return target.startsWith(rootPrefix) ? [target] : [];
    }))];
    const removals = await Promise.allSettled(targets.map(async target => {
      if (!await removeStoredFile(this.root, target)) {
        throw new Error('Refusing media deletion outside the real storage directory');
      }
    }));
    const failedPaths: string[] = [];
    removals.forEach((result, index) => {
      if (result.status === 'rejected') {
        const target = targets[index];
        failedPaths.push(target);
        logger.warn(`Unable to remove stored image ${target}: ${String(result.reason)}`);
      }
    });
    return { failedPaths };
  }
}

let localStorage: LocalImageStorage | undefined;
let localStorageRoot: string | undefined;

export function getImageStorage(rootOverride?: string): LocalImageStorage {
  const root = path.resolve(rootOverride || getUploadDirectory());
  if (!localStorage || localStorageRoot !== root) {
    localStorage = new LocalImageStorage(root);
    localStorageRoot = root;
  }
  return localStorage;
}
