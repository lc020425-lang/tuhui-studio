import { connect as tlsConnect } from 'node:tls';
import { Agent, Dispatcher, ProxyAgent } from 'undici';
import { SocksClient, SocksProxy } from 'socks';

export type ProviderFetch = (
  input: string | URL | globalThis.Request,
  init?: RequestInit,
) => Promise<globalThis.Response>;

const agents = new Map<string, Dispatcher>();
const MAX_CACHED_PROXY_AGENTS = 16;
const HTTP_PROTOCOLS = new Set(['http:', 'https:']);
const SOCKS_PROTOCOLS = new Set(['socks:', 'socks5:', 'socks5h:', 'socks4:', 'socks4a:']);
const NATIVE_FETCH = globalThis.fetch;
const DEFAULT_IMAGE_REQUEST_TIMEOUT_SECONDS = 600;
let cachedDirectAgent: Agent | null = null;

function directDispatcher(): Agent {
  if (!cachedDirectAgent) {
    // Disable Undici's 300s default headersTimeout/bodyTimeout so 4K image tasks
    // bounded by IMAGE_REQUEST_TIMEOUT_SECONDS (default 600s) are controlled solely by AbortSignal.
    cachedDirectAgent = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
  }
  return cachedDirectAgent;
}

/** 4K presets routinely take two to five minutes, so one request may run this long. */
export function imageRequestTimeoutSeconds(): number {
  const parsed = Number(process.env.IMAGE_REQUEST_TIMEOUT_SECONDS);
  return Number.isFinite(parsed) && parsed >= 30 && parsed <= 3600
    ? Math.floor(parsed)
    : DEFAULT_IMAGE_REQUEST_TIMEOUT_SECONDS;
}

export function combineAbortSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return externalSignal ? AbortSignal.any([timeoutSignal, externalSignal]) : timeoutSignal;
}

export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function isSupportedProxyUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (HTTP_PROTOCOLS.has(url.protocol) || SOCKS_PROTOCOLS.has(url.protocol))
      && Boolean(url.hostname)
      && (!url.pathname || url.pathname === '/')
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

function isSocksProxyUrl(proxyUrl: string): boolean {
  return SOCKS_PROTOCOLS.has(new URL(proxyUrl).protocol);
}

function httpProxyAgent(proxyUrl: string): ProxyAgent {
  const parsed = new URL(proxyUrl);
  const username = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  parsed.username = '';
  parsed.password = '';

  const token = username || password
    ? `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
    : undefined;
  return new ProxyAgent({ uri: parsed.origin, token, headersTimeout: 0, bodyTimeout: 0 });
}

function socksProxy(proxyUrl: string): SocksProxy {
  const parsed = new URL(proxyUrl);
  const type = parsed.protocol === 'socks4:' || parsed.protocol === 'socks4a:' ? 4 : 5;
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 1080,
    type,
    userId: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
  };
}

function socksAgent(proxyUrl: string): Agent {
  const proxy = socksProxy(proxyUrl);
  return new Agent({
    headersTimeout: 0,
    bodyTimeout: 0,
    connect(options, callback) {
      const destination = {
        host: String(options.servername || options.hostname || options.host || ''),
        port: Number(options.port) || (String(options.protocol) === 'http:' ? 80 : 443),
      };
      void SocksClient.createConnection({
        proxy,
        command: 'connect',
        destination,
      }).then(
        info => {
          const useTls = String(options.protocol) === 'https:' || Number(options.port) === 443;
          if (!useTls) {
            callback(null, info.socket);
            return;
          }
          const tlsSocket = tlsConnect({
            socket: info.socket,
            host: destination.host,
            servername: destination.host,
          });
          callback(null, tlsSocket);
        },
        error => callback(error instanceof Error ? error : new Error(String(error)), null),
      );
    },
  });
}

function proxyDispatcher(proxyUrl: string): Dispatcher {
  const cached = agents.get(proxyUrl);
  if (cached) return cached;
  if (agents.size >= MAX_CACHED_PROXY_AGENTS) {
    const oldestKey = agents.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = agents.get(oldestKey);
      agents.delete(oldestKey);
      void oldest?.close().catch(() => undefined);
    }
  }
  const agent = isSocksProxyUrl(proxyUrl) ? socksAgent(proxyUrl) : httpProxyAgent(proxyUrl);
  agents.set(proxyUrl, agent);
  return agent;
}

export function fetchThroughProxy(
  proxyUrl: string,
  input: Parameters<ProviderFetch>[0],
  init?: RequestInit,
): Promise<globalThis.Response> {
  const dispatcher = proxyDispatcher(proxyUrl);
  return fetch(input, { ...init, dispatcher } as RequestInit & { dispatcher: Dispatcher });
}

export function composeProxyUrl(
  proxyUrl: string,
  username?: string | null,
  password?: string | null,
): string {
  const parsed = new URL(proxyUrl);
  if (username) parsed.username = username;
  if (password) parsed.password = password;
  return parsed.toString();
}

export function requestUrl(input: Parameters<ProviderFetch>[0]): URL | null {
  try {
    if (typeof input === 'string' || input instanceof URL) return new URL(String(input));
    return new URL(input.url);
  } catch {
    return null;
  }
}

export function isLoopbackUrl(input: Parameters<ProviderFetch>[0]): boolean {
  const url = requestUrl(input);
  if (!url) return true;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost'
    || host === '127.0.0.1'
    || host === '::1'
    || host === '0.0.0.0'
    || host.endsWith('.localhost');
}

let globalOutboundProxyUrl: string | null = null;

export function setGlobalOutboundProxyUrl(proxyUrl: string | null | undefined): void {
  const trimmed = proxyUrl?.trim() || '';
  globalOutboundProxyUrl = trimmed && isSupportedProxyUrl(trimmed) ? trimmed : null;
}

export function getGlobalOutboundProxyUrl(): string | null {
  return globalOutboundProxyUrl;
}

export function outboundFetch(
  input: Parameters<ProviderFetch>[0],
  init?: RequestInit,
  overrideProxyUrl?: string | null,
): Promise<globalThis.Response> {
  const proxyUrl = overrideProxyUrl?.trim() || globalOutboundProxyUrl;
  if (!proxyUrl || isLoopbackUrl(input)) {
    if (globalThis.fetch === NATIVE_FETCH && !(init as { dispatcher?: unknown } | undefined)?.dispatcher) {
      return fetch(input, { ...init, dispatcher: directDispatcher() } as RequestInit & { dispatcher: Dispatcher });
    }
    return fetch(input, init);
  }
  return fetchThroughProxy(proxyUrl, input, init);
}
