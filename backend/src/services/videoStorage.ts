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
import { isBlockedIpAddress, isFakeIpBenchmarkAddress } from '../utils/safeRemoteUrl';
import { getGlobalOutboundProxyUrl, isLoopbackUrl, outboundFetch } from './aiProviders/proxyFetch';

const PUBLIC_PREFIX = '/videos/';
const VIDEO_IDLE_TIMEOUT_MS = 120_000;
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

export interface SaveRemoteVideoOptions {
  headers?: Record<string, string>;
  allowPrivateHosts?: boolean;
  trustedOrigin?: string;
  proxyUrl?: string | null;
}

function assertSafeRemoteUrl(url: URL, allowPrivateHosts = false): void {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Remote video URL is not allowed');
  }
  if (allowPrivateHosts) return;
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname
    || hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
    || (isIP(hostname) && isBlockedIpAddress(hostname))
  ) {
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

function requestRemoteVideo(url: URL, headers: Record<string, string> = {}, allowPrivateHosts = false): Promise<IncomingMessage> {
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
    }, resolve);
    request.setTimeout(120_000, () => request.destroy(new Error('Remote video request timed out')));
    request.on('error', reject);
  });
}

interface OpenedRemoteVideo {
  chunks: AsyncIterable<Buffer | Uint8Array | string>;
  declaredLength: number;
  abort: () => void;
  finalUrl: URL;
  contentType: string;
}

function shouldUseProxyForVideoUrl(url: URL, allowPrivateHosts: boolean, effectiveProxyUrl: string | null): boolean {
  if (!effectiveProxyUrl || isLoopbackUrl(url)) return false;
  if (allowPrivateHosts) {
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (isIP(host) && isBlockedIpAddress(host)) return false;
  }
  return true;
}

function isAllowedVideoContentType(contentType: string): boolean {
  return !contentType
    || contentType.startsWith('video/')
    || ['application/octet-stream', 'binary/octet-stream', 'application/mp4'].includes(contentType);
}

async function assertProxySafeVideoHost(url: URL, allowPrivateHosts: boolean): Promise<void> {
  if (allowPrivateHosts) return;
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || isIP(hostname)) return;
  let addresses: LookupAddress[];
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    return;
  }
  if (addresses.some(record => !isFakeIpBenchmarkAddress(record.address) && isBlockedIpAddress(record.address))) {
    throw new Error('Remote video URL is not allowed');
  }
}

function isSuspiciousNonVideoPrefix(prefix: Buffer): boolean {
  const sample = prefix.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
  return sample.startsWith('<!doctype')
    || sample.startsWith('<html')
    || sample.startsWith('<svg')
    || sample.startsWith('<script')
    || sample.startsWith('<?xml')
    || sample.startsWith('{"error"')
    || sample.startsWith('{"message"');
}

async function openRemoteVideo(
  source: string,
  options: SaveRemoteVideoOptions = {},
): Promise<OpenedRemoteVideo> {
  let current = new URL(source);
  const trustedOrigin = options.trustedOrigin ? new URL(options.trustedOrigin).origin : undefined;
  const effectiveProxyUrl = options.proxyUrl?.trim() || getGlobalOutboundProxyUrl();
  for (let redirect = 0; redirect <= 3; redirect += 1) {
    const trusted = current.origin === trustedOrigin;
    const allowPrivateHosts = trusted && options.allowPrivateHosts === true;
    assertSafeRemoteUrl(current, allowPrivateHosts);
    if (!trusted && current.protocol !== 'https:') {
      throw new Error('External video URL must use HTTPS');
    }

    if (shouldUseProxyForVideoUrl(current, allowPrivateHosts, effectiveProxyUrl)) {
      await assertProxySafeVideoHost(current, allowPrivateHosts);
      const controller = new AbortController();
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const resetTimer = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, VIDEO_IDLE_TIMEOUT_MS);
      };
      const clearTimer = () => {
        if (timer) clearTimeout(timer);
        timer = undefined;
      };
      resetTimer();
      let response: globalThis.Response;
      try {
        response = await outboundFetch(current, {
          method: 'GET',
          headers: {
            Accept: 'video/mp4,video/webm,video/quicktime,application/octet-stream',
            ...(trusted ? options.headers : undefined),
          },
          redirect: 'manual',
          signal: controller.signal,
        }, effectiveProxyUrl!);
      } catch (error) {
        clearTimer();
        if (timedOut || (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name))) {
          throw new Error('Remote video request timed out');
        }
        throw error;
      }

      const status = response.status;
      if (status >= 300 && status < 400) {
        clearTimer();
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location || redirect === 3) throw new Error('Remote video redirected too many times');
        current = new URL(location, current);
        continue;
      }
      if (status < 200 || status >= 300) {
        clearTimer();
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Remote video request failed with HTTP ${status}`);
      }
      const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!isAllowedVideoContentType(contentType)) {
        clearTimer();
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Remote response is not a video (${contentType})`);
      }

      const declaredLength = Number(response.headers.get('content-length') || 0);
      const abort = () => {
        clearTimer();
        controller.abort();
        void response.body?.cancel().catch(() => undefined);
      };
      const chunks: AsyncIterable<Uint8Array> = {
        async *[Symbol.asyncIterator]() {
          if (!response.body) {
            clearTimer();
            return;
          }
          const reader = response.body.getReader();
          try {
            for (;;) {
              resetTimer();
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) yield value;
            }
          } catch (error) {
            if (timedOut || (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name))) {
              throw new Error('Remote video request timed out');
            }
            throw error;
          } finally {
            clearTimer();
            reader.releaseLock();
          }
        },
      };
      return { chunks, declaredLength, abort, finalUrl: current, contentType };
    }

    const response = await requestRemoteVideo(current, trusted ? options.headers : undefined, allowPrivateHosts);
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
      throw new Error(`Remote video request failed with HTTP ${status}`);
    }
    const header = response.headers['content-type'];
    const contentType = (Array.isArray(header) ? header[0] : header || '').split(';')[0].trim().toLowerCase();
    if (!isAllowedVideoContentType(contentType)) {
      response.resume();
      throw new Error(`Remote response is not a video (${contentType})`);
    }
    return {
      chunks: response,
      declaredLength: Number(response.headers['content-length'] || 0),
      abort: () => { response.destroy(); },
      finalUrl: current,
      contentType,
    };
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
    const opened = await openRemoteVideo(sourceUrl, options);
    const { finalUrl, contentType } = opened;
    if (Number.isFinite(opened.declaredLength) && opened.declaredLength > environment.maxVideoBytes) {
      opened.abort();
      throw new Error('Remote video exceeds the configured size limit');
    }
    const extension = videoExtension(contentType, finalUrl);
    const target = path.join(this.root, `${id}.${extension}`);
    const temporary = `${target}.${randomUUID()}.tmp`;
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    let total = 0;
    let headerProbe = Buffer.alloc(0);
    let headerChecked = false;
    try {
      handle = await fs.open(temporary, 'wx');
      for await (const value of opened.chunks) {
        const chunk = Buffer.isBuffer(value)
          ? value
          : value instanceof Uint8Array
            ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            : Buffer.from(value);
        total += chunk.byteLength;
        if (total > environment.maxVideoBytes) {
          opened.abort();
          throw new Error('Remote video exceeds the configured size limit');
        }
        if (!headerChecked) {
          headerProbe = Buffer.concat([headerProbe, chunk.subarray(0, Math.max(0, 64 - headerProbe.length))]);
          if (headerProbe.length >= 16) {
            headerChecked = true;
            if (isSuspiciousNonVideoPrefix(headerProbe)) {
              opened.abort();
              throw new Error('Remote response is not a valid video payload');
            }
          }
        }
        await handle.write(chunk);
      }
      if (!headerChecked && headerProbe.length > 0 && isSuspiciousNonVideoPrefix(headerProbe)) {
        throw new Error('Remote response is not a valid video payload');
      }
      if (total === 0) throw new Error('Remote video response was empty');
      if (Number.isFinite(opened.declaredLength) && opened.declaredLength > 0 && total !== opened.declaredLength) {
        throw new Error('Remote video download was truncated');
      }
      await handle.close();
      handle = undefined;
      await fs.rename(temporary, target);
    } catch (error) {
      opened.abort();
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
