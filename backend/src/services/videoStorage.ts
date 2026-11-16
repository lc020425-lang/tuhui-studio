import path from 'path';
import { removeStoredFile } from './storagePathGuard';
import { promises as fs } from 'fs';
import { promises as dns } from 'dns';
import type { LookupAddress } from 'dns';
import { isIP } from 'net';
import http, { IncomingMessage } from 'http';
import https from 'https';
import { randomUUID } from 'crypto';
import { environment } from '../config/environment';
import { logger } from '../utils/logger';
import { VideoDownloadHttpError, VideoArchiveSourceError } from './videoArchivePolicy';

const PUBLIC_PREFIX = '/videos/';
let configuredVideoUploadDir: string | null = null;

export interface StoredVideo {
  videoUrl: string;
}

export function setVideoUploadDirectory(directory: string | null | undefined): void {
  const trimmed = directory?.trim();
  configuredVideoUploadDir = trimmed ? path.resolve(trimmed) : null;
}

export function getVideoUploadDirectory(): string {
  if (configuredVideoUploadDir) return configuredVideoUploadDir;
  return path.resolve(process.env.VIDEO_UPLOAD_DIR || './videos');
}

export function videoStorageDirectoryForRecord(directory = getVideoUploadDirectory()): string {
  const absolute = path.resolve(directory);
  const relative = path.relative(path.resolve('.'), absolute);
  if (!relative) return '.';
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) return `.${path.sep}${relative}`;
  return absolute;
}

function localVideoPath(root: string, publicUrl: string): string | null {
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

async function containsVideo(root: string, publicUrl: string): Promise<boolean> {
  const target = localVideoPath(root, publicUrl);
  if (!target) return false;
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export async function resolveVideoStorageDirectory(
  recordedDirectory: string | null | undefined,
  publicUrl: string,
): Promise<string> {
  const activeDirectory = getVideoUploadDirectory();
  if (!recordedDirectory?.trim()) return activeDirectory;
  const recorded = path.resolve(recordedDirectory);
  if (recorded === activeDirectory || await containsVideo(recorded, publicUrl)) return recorded;
  if (await containsVideo(activeDirectory, publicUrl)) return activeDirectory;
  return recorded;
}

function isBlockedIpv4(address: string): boolean {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return true;
  const [first, second, third] = octets;
  return first === 0 || first === 10 || first === 127
    || (first === 100 && second >= 64 && second <= 127)
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 0 && third === 0)
    || (first === 192 && second === 0 && third === 2)
    || (first === 192 && second === 168)
    || (first === 198 && (second === 18 || second === 19))
    || (first === 198 && second === 51 && third === 100)
    || (first === 203 && second === 0 && third === 113)
    || first >= 224;
}

function mappedIpv4Address(address: string): string | undefined {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (dotted) return dotted[1];
  const hexadecimal = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (!hexadecimal) return undefined;
  const high = Number.parseInt(hexadecimal[1], 16);
  const low = Number.parseInt(hexadecimal[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function isBlockedIpAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, '');
  const version = isIP(normalized);
  if (version === 4) return isBlockedIpv4(normalized);
  if (version !== 6) return true;
  const mapped = mappedIpv4Address(normalized);
  if (mapped) return isBlockedIpv4(mapped);
  return normalized === '::1' || normalized === '::' || normalized.startsWith('fc')
    || normalized.startsWith('fd') || normalized.startsWith('fe') || normalized.startsWith('ff');
}

export interface SaveRemoteVideoOptions {
  headers?: Record<string, string>;
  allowPrivateHosts?: boolean;
  trustedOrigin?: string;
}

function assertSafeRemoteUrl(url: URL, allowPrivateHosts = false): void {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Remote video URL is not allowed');
  }
  if (allowPrivateHosts) return;
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || (isIP(hostname) && isBlockedIpAddress(hostname))) {
    throw new Error('Remote video URL is not allowed');
  }
}

type LookupCallback =
  | ((error: NodeJS.ErrnoException | null, address: string, family: number) => void)
  | ((error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void);

const safeLookup = ((hostname: string, options: unknown, callback: LookupCallback) => {
  const lookupOptions = options as { family?: number; all?: boolean } | null;
  const requestedAll = lookupOptions?.all === true;
  const requestedFamily = lookupOptions?.family ?? 0;
  void dns.lookup(hostname, { all: true, verbatim: true }).then(addresses => {
    if (addresses.length === 0 || addresses.some(result => isBlockedIpAddress(result.address))) {
      const error = new Error('Remote video URL is not allowed');
      if (requestedAll) (callback as (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(error, []);
      else (callback as (error: NodeJS.ErrnoException | null, address: string, family: number) => void)(error, '', 0);
      return;
    }
    if (requestedAll) {
      const matching = requestedFamily ? addresses.filter(result => result.family === requestedFamily) : addresses;
      (callback as (error: null, addresses: LookupAddress[]) => void)(null, matching.length > 0 ? matching : addresses);
      return;
    }
    const selected = (requestedFamily ? addresses.find(result => result.family === requestedFamily) : undefined) ?? addresses[0];
    (callback as (error: null, address: string, family: number) => void)(null, selected.address, selected.family);
  }).catch(error => {
    if (requestedAll) (callback as (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(error, []);
    else (callback as (error: NodeJS.ErrnoException | null, address: string, family: number) => void)(error, '', 0);
  });
}) as NonNullable<http.RequestOptions['lookup']>;

function requestRemoteVideo(url: URL, headers: Record<string, string> = {}, allowPrivateHosts = false, signal?: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const request = client.get({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      headers: {
        Accept: 'video/mp4,video/webm,video/quicktime,application/octet-stream',
        ...headers,
      },
      lookup: allowPrivateHosts ? undefined : safeLookup,
      agent: false,
      signal,
    }, resolve);
    request.setTimeout(120_000, () => request.destroy(new Error('Remote video request timed out')));
    request.on('error', reject);
  });
}

async function openRemoteVideo(
  source: string,
  options: SaveRemoteVideoOptions = {},
): Promise<{ response: IncomingMessage; finalUrl: URL; contentType: string }> {
  // One deadline across DNS, redirects and the response stream, shorter than
  // the archive lease. A slow trickle must not keep the sweep busy forever.
  const signal = AbortSignal.timeout(120_000);
  let current = new URL(source);
  const trustedOrigin = options.trustedOrigin ? new URL(options.trustedOrigin).origin : undefined;
  for (let redirect = 0; redirect <= 3; redirect += 1) {
    const trusted = current.origin === trustedOrigin;
    const allowPrivateHosts = trusted && options.allowPrivateHosts === true;
    assertSafeRemoteUrl(current, allowPrivateHosts);
    if (!trusted && current.protocol !== 'https:') {
      throw new Error('External video URL must use HTTPS');
    }
    const response = await requestRemoteVideo(current, trusted ? options.headers : undefined, allowPrivateHosts, signal);
    const status = response.statusCode || 0;
    if (status >= 300 && status < 400) {
      const header = response.headers.location;
      const location = Array.isArray(header) ? header[0] : header;
      response.resume();
      if (!location || redirect === 3) throw new Error('Remote video redirected too many times');
      current = new URL(location, current);
      continue;
    }
    if (status < 200 || status >= 300) {
      response.resume();
      throw new VideoDownloadHttpError(status);
    }
    const header = response.headers['content-type'];
    const contentType = (Array.isArray(header) ? header[0] : header || '').split(';')[0].trim().toLowerCase();
    if (contentType && !contentType.startsWith('video/') && !['application/octet-stream', 'binary/octet-stream', 'application/mp4'].includes(contentType)) {
      response.resume();
      throw new VideoArchiveSourceError('Remote response is not a video');
    }
    return { response, finalUrl: current, contentType };
  }
  throw new Error('Remote video download failed');
}

function videoExtension(contentType: string, finalUrl: URL): 'mp4' | 'webm' | 'mov' {
  if (contentType.includes('webm')) return 'webm';
  if (contentType.includes('quicktime')) return 'mov';
  const extension = path.extname(finalUrl.pathname).toLowerCase();
  if (extension === '.webm') return 'webm';
  if (extension === '.mov') return 'mov';
  return 'mp4';
}

export class LocalVideoStorage {
  private readonly root: string;

  constructor(root = getVideoUploadDirectory()) {
    this.root = path.resolve(root);
  }

  async ensureReady(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
  }

  async save(id: string, sourceUrl: string, options: SaveRemoteVideoOptions = {}): Promise<StoredVideo> {
    await this.ensureReady();
    const { response, finalUrl, contentType } = await openRemoteVideo(sourceUrl, options);
    const declaredLength = Number(response.headers['content-length'] || 0);
    if (declaredLength > environment.maxVideoBytes) {
      response.destroy();
      throw new VideoArchiveSourceError('Remote video exceeds the configured size limit');
    }
    const extension = videoExtension(contentType, finalUrl);
    const target = path.join(this.root, `${id}.${extension}`);
    const temporary = `${target}.${randomUUID()}.tmp`;
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    let total = 0;
    try {
      handle = await fs.open(temporary, 'wx');
      for await (const value of response) {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        total += chunk.byteLength;
        if (total > environment.maxVideoBytes) {
          response.destroy();
          throw new VideoArchiveSourceError('Remote video exceeds the configured size limit');
        }
        await handle.write(chunk);
      }
      if (total === 0) throw new Error('Remote video response was empty');
      await handle.close();
      handle = undefined;
      await fs.rename(temporary, target);
    } catch (error) {
      await handle?.close().catch(closeError => {
        logger.warn('Failed to close video file handle:', closeError);
      });
      await fs.rm(temporary, { force: true, maxRetries: 3, retryDelay: 100 });
      throw error;
    }
    return { videoUrl: `${PUBLIC_PREFIX}${id}.${extension}` };
  }

  async remove(publicUrl: string): Promise<boolean> {
    const target = localVideoPath(this.root, publicUrl);
    if (!target) return false;
    try {
      return await removeStoredFile(this.root, target);
    } catch {
      return false;
    }
  }
}

export function getVideoStorage(rootOverride?: string): LocalVideoStorage {
  return new LocalVideoStorage(rootOverride || getVideoUploadDirectory());
}
