import dns from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { Agent } from 'undici';
import { HttpError } from './httpError';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NATIVE_FETCH = globalThis.fetch;

export function isBlockedIpv4(address: string): boolean {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return true;
  }
  const [first, second, third] = octets;
  return first === 0
    || first === 10
    || first === 127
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

function expandIpv6Hextets(address: string): number[] | null {
  const withoutZone = address.split('%')[0].toLowerCase().replace(/^\[|\]$/g, '');
  const parts = withoutZone.split('::');
  if (parts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.includes('.')) {
        if (index !== tokens.length - 1) return null;
        const octets = token.split('.').map(Number);
        if (octets.length !== 4 || octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  const head = parseSegment(parts[0]);
  const tail = parts.length === 2 ? parseSegment(parts[1]) : [];
  if (!head || !tail) return null;

  if (parts.length === 1) {
    return head.length === 8 ? head : null;
  }
  const missing = 8 - (head.length + tail.length);
  if (missing < 1) return null;
  return [...head, ...Array<number>(missing).fill(0), ...tail];
}

function ipv4FromHextets(high: number, low: number): string {
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

export function isFakeIpBenchmarkAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const version = isIP(normalized);
  if (version === 4) {
    const [first, second] = normalized.split('.').map(Number);
    return first === 198 && (second === 18 || second === 19);
  }
  if (version === 6) {
    const hextets = expandIpv6Hextets(normalized);
    if (!hextets) return false;
    return hextets[0] === 0x2001 && hextets[1] === 0x0002 && hextets[2] === 0x0000;
  }
  return false;
}

export function isBlockedIpAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const version = isIP(normalized);
  if (version === 4) return isBlockedIpv4(normalized);
  if (version !== 6) return true;

  const hextets = expandIpv6Hextets(normalized);
  if (!hextets) return true;

  const isAllZeroPrefix = (count: number) => hextets.slice(0, count).every(value => value === 0);

  // Unspecified (::) and loopback (::1)
  if (isAllZeroPrefix(7) && (hextets[7] === 0 || hextets[7] === 1)) return true;

  // IPv4-compatible IPv6 (::a.b.c.d / ::xxxx:xxxx)
  if (isAllZeroPrefix(6)) return isBlockedIpv4(ipv4FromHextets(hextets[6], hextets[7]));

  // IPv4-mapped IPv6 (::ffff:a.b.c.d)
  if (isAllZeroPrefix(5) && hextets[5] === 0xffff) return isBlockedIpv4(ipv4FromHextets(hextets[6], hextets[7]));

  // IPv4-translated IPv6 (::ffff:0:a.b.c.d)
  if (isAllZeroPrefix(4) && hextets[4] === 0xffff && hextets[5] === 0) {
    return isBlockedIpv4(ipv4FromHextets(hextets[6], hextets[7]));
  }

  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
  if (hextets[0] === 0x0064 && hextets[1] === 0xff9b) {
    if (hextets[2] === 0 && hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0) {
      return isBlockedIpv4(ipv4FromHextets(hextets[6], hextets[7]));
    }
    if (hextets[2] === 0x0001) return true;
  }

  // 6to4 (2002::/16) embeds IPv4 in hextets 1..2
  if (hextets[0] === 0x2002) {
    return isBlockedIpv4(ipv4FromHextets(hextets[1], hextets[2]));
  }

  // Teredo (2001::/32), Benchmarking (2001:2::/48), ORCHID (2001:10::/28), ORCHIDv2 (2001:20::/28)
  if (hextets[0] === 0x2001 && hextets[1] === 0x0000) return true;
  if (hextets[0] === 0x2001 && hextets[1] === 0x0002 && hextets[2] === 0x0000) return true;
  if (hextets[0] === 0x2001 && ((hextets[1] & 0xfff0) === 0x0010 || (hextets[1] & 0xfff0) === 0x0020)) return true;

  // Discard (100::/64), documentation (2001:db8::/32), unique local (fc00::/7),
  // link-local (fe80::/10), site-local (fec0::/10), multicast (ff00::/8)
  if (hextets[0] === 0x0100 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0) return true;
  if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) return true;
  if ((hextets[0] & 0xfe00) === 0xfc00) return true;
  if ((hextets[0] & 0xffc0) === 0xfe80) return true;
  if ((hextets[0] & 0xffc0) === 0xfec0) return true;
  if ((hextets[0] & 0xff00) === 0xff00) return true;

  return false;
}

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.lan',
  '.corp',
  '.home',
  '.intranet',
  '.nip.io',
  '.sslip.io',
  '.xip.io',
  '.localtest.me',
  '.lvh.me',
  '.vcap.me',
];

export async function assertSafeRemoteUrl(
  target: URL,
  options: {
    errorMessage?: string;
    lookup?: typeof dns.lookup;
    skipDnsLookup?: boolean;
  } = {},
): Promise<LookupAddress[]> {
  const errorMessage = options.errorMessage || '不允许访问该远程地址';
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new HttpError(400, errorMessage);
  }

  const hostname = target.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    !hostname
    || hostname === 'localhost'
    || BLOCKED_HOST_SUFFIXES.some(suffix => hostname.endsWith(suffix))
  ) {
    throw new HttpError(400, errorMessage);
  }

  const ipVersion = isIP(hostname);
  if (ipVersion) {
    if (isBlockedIpAddress(hostname)) throw new HttpError(400, errorMessage);
    return [{ address: hostname, family: ipVersion }];
  }

  // Reject single-label hostnames (e.g. Docker/K8s internal services like http://redis:6379 or http://metadata)
  if (!hostname.includes('.')) {
    throw new HttpError(400, errorMessage);
  }

  // In outbound-proxy mode, DNS resolution happens on the proxy host; local ISP DNS may be
  // unreachable or poisoned (e.g. GFW fake 2001::/32 or Clash 198.18.x.x), so stop after lexical/IP checks.
  if (options.skipDnsLookup) return [];

  const lookupFn = options.lookup ?? dns.lookup;
  let addresses: LookupAddress[];
  try {
    addresses = await lookupFn(hostname, { all: true, verbatim: true });
  } catch {
    throw new HttpError(502, errorMessage);
  }
  if (!addresses.length || addresses.some(record => isBlockedIpAddress(record.address))) {
    throw new HttpError(400, errorMessage);
  }
  return addresses;
}

export async function readResponseBytesWithLimit(
  response: Response,
  maxBytes: number,
  tooLargeMessage: string,
): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new HttpError(400, tooLargeMessage);
  }

  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new HttpError(400, tooLargeMessage);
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
        throw new HttpError(400, tooLargeMessage);
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return Buffer.concat(chunks, total);
  } finally {
    reader.releaseLock();
  }
}

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  maxRedirects?: number;
  maxBytes: number;
  tooLargeMessage?: string;
  unsafeUrlMessage?: string;
  /** Admin-configured trusted origin allowed to use private/loopback network and receive authHeaderForAllowedOrigin. */
  allowTrustedOrigin?: string;
  authHeaderForTrustedOrigin?: string;
  skipDnsLookup?: boolean;
  fetcher: (url: string, init: RequestInit) => Promise<Response>;
  lookup?: typeof dns.lookup;
}

export async function fetchSafeRemoteBytes(
  initialUrl: string | URL,
  options: SafeFetchOptions,
): Promise<{ response: Response; bytes: Buffer; finalUrl: URL }> {
  const maxRedirects = options.maxRedirects ?? 3;
  const unsafeMessage = options.unsafeUrlMessage || '不允许访问该远程地址';
  const tooLargeMessage = options.tooLargeMessage || '远程响应体积超出限制';

  let current: URL;
  try {
    current = initialUrl instanceof URL ? new URL(initialUrl.toString()) : new URL(initialUrl);
  } catch {
    throw new HttpError(400, unsafeMessage);
  }

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (!['http:', 'https:'].includes(current.protocol) || current.username || current.password) {
      throw new HttpError(400, unsafeMessage);
    }

    const trustedOrigin = Boolean(options.allowTrustedOrigin && current.origin === options.allowTrustedOrigin);
    let resolvedAddresses: LookupAddress[] = [];
    if (!trustedOrigin) {
      resolvedAddresses = await assertSafeRemoteUrl(current, {
        errorMessage: unsafeMessage,
        lookup: options.lookup,
        skipDnsLookup: options.skipDnsLookup,
      });
    }

    const headers: Record<string, string> = { ...(options.headers || {}) };
    delete headers.Authorization;
    delete headers.authorization;
    if (trustedOrigin && options.authHeaderForTrustedOrigin) {
      headers.Authorization = options.authHeaderForTrustedOrigin;
    }

    let pinnedAgent: Agent | null = null;
    if (!trustedOrigin && !options.skipDnsLookup && !options.lookup && resolvedAddresses.length > 0 && globalThis.fetch === NATIVE_FETCH) {
      const pinned = resolvedAddresses;
      pinnedAgent = new Agent({
        headersTimeout: 0,
        bodyTimeout: 0,
        connect: {
          lookup: (_hostname, lookupOpts, callback) => {
            const optsObj = (lookupOpts || {}) as { all?: boolean; family?: number };
            if (optsObj.all) {
              const matched = optsObj.family ? pinned.filter(item => item.family === optsObj.family) : pinned;
              callback(null, matched.length > 0 ? matched : pinned);
              return;
            }
            const chosen = (optsObj.family ? pinned.find(item => item.family === optsObj.family) : undefined) ?? pinned[0];
            callback(null, chosen.address, chosen.family);
          },
        },
      });
    }

    let response: Response;
    try {
      const init: RequestInit & { dispatcher?: Agent } = {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: options.signal,
        ...(pinnedAgent ? { dispatcher: pinnedAgent } : {}),
      };
      response = await options.fetcher(current.toString(), init);

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location')?.trim();
        await response.body?.cancel().catch(() => undefined);
        if (!location || hop >= maxRedirects) {
          throw new HttpError(502, '远程地址重定向无效或次数过多');
        }
        try {
          current = new URL(location, current);
        } catch {
          throw new HttpError(400, unsafeMessage);
        }
        continue;
      }

      const bytes = await readResponseBytesWithLimit(response, options.maxBytes, tooLargeMessage);
      return { response, bytes, finalUrl: current };
    } finally {
      if (pinnedAgent) void pinnedAgent.close().catch(() => undefined);
    }
  }

  throw new HttpError(502, '远程地址重定向次数过多');
}
