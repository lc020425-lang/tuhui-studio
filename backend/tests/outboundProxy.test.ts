import { randomBytes } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const previousEncryptionKey = process.env.API_CONFIG_ENCRYPTION_KEY;
process.env.API_CONFIG_ENCRYPTION_KEY = randomBytes(32).toString('hex');
afterAll(() => {
  if (previousEncryptionKey === undefined) delete process.env.API_CONFIG_ENCRYPTION_KEY;
  else process.env.API_CONFIG_ENCRYPTION_KEY = previousEncryptionKey;
});
import {
  composeProxyUrl,
  isLoopbackUrl,
  isSupportedProxyUrl,
  setGlobalOutboundProxyUrl,
} from '../src/services/aiProviders/proxyFetch';

const records = new Map<string, string>();
vi.mock('../src/utils/prisma', () => ({
  prisma: {
    siteConfig: {
      findMany: vi.fn(async () => [...records.entries()].map(([key, value]) => ({ key, value }))),
      upsert: vi.fn(async ({ where, create, update }: { where: { key: string }; create: { value: string }; update: { value: string } }) => {
        records.set(where.key, update.value ?? create.value);
        return { key: where.key, value: records.get(where.key) };
      }),
    },
    $transaction: vi.fn(async (operations: Array<Promise<unknown>> | ((tx: unknown) => Promise<unknown>)) => (
      typeof operations === 'function' ? operations({}) : Promise.all(operations)
    )),
  },
}));
vi.mock('../src/queue/redis', () => ({
  withControlRedis: vi.fn(async () => undefined),
  subscribeQueueChannel: vi.fn(),
}));

describe('outbound proxy helpers', () => {
  it('accepts socks5h and http proxy URLs without a path', () => {
    expect(isSupportedProxyUrl('socks5h://45.78.68.251:10808')).toBe(true);
    expect(isSupportedProxyUrl('http://127.0.0.1:7890')).toBe(true);
    expect(isSupportedProxyUrl('socks5h://host:1080/path')).toBe(false);
  });

  it('keeps loopback destinations off the proxy', () => {
    expect(isLoopbackUrl('http://127.0.0.1:8787/proxy/codex/v1')).toBe(true);
    expect(isLoopbackUrl('https://api.ipify.org')).toBe(false);
  });

  it('composes username and password into the proxy URL', () => {
    expect(composeProxyUrl('socks5h://45.78.68.251:10808', 'alice', 'secret'))
      .toBe('socks5h://alice:secret@45.78.68.251:10808');
  });
});

describe('unreachable outbound proxy recovery', () => {
  beforeEach(() => {
    records.clear();
    setGlobalOutboundProxyUrl(null);
    vi.restoreAllMocks();
  });

  it('refuses to enable a proxy that cannot connect', async () => {
    const { updateOutboundProxy } = await import('../src/services/outboundProxy');
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('getaddrinfo ENOTFOUND proxy.invalid'));
    await expect(updateOutboundProxy({
      url: 'http://proxy.invalid:8080',
      enabled: true,
    })).rejects.toMatchObject({ statusCode: 400 });
    expect(records.get('outbound_proxy_enabled')).toBeUndefined();
  });

  it('disables a previously saved unreachable proxy instead of black-holing requests', async () => {
    records.set('outbound_proxy_url', 'http://proxy.invalid:8080');
    records.set('outbound_proxy_enabled', 'true');
    const outboundProxy = await import('../src/services/outboundProxy');
    const { getGlobalOutboundProxyUrl } = await import('../src/services/aiProviders/proxyFetch');
    vi.spyOn(outboundProxy, 'testOutboundProxy').mockResolvedValue({
      ok: false,
      status: null,
      egressIp: null,
      error: 'Outbound proxy test failed',
    });

    await expect(outboundProxy.applyOutboundProxyFromDatabase()).resolves.toBeNull();
    expect(records.get('outbound_proxy_enabled')).toBe('false');
    expect(records.get('outbound_proxy_url')).toBe('http://proxy.invalid:8080');
    expect(getGlobalOutboundProxyUrl()).toBeNull();
  });

  it('does not expose saved proxy credentials in the recovery warning', async () => {
    const { encryptSiteConfigSecret } = await import('../src/utils/siteConfigSecret');
    records.set('outbound_proxy_url', 'http://proxy.invalid:8080');
    records.set('outbound_proxy_username', 'proxy-user');
    records.set('outbound_proxy_password', encryptSiteConfigSecret('proxy-secret', 'outbound_proxy_password'));
    records.set('outbound_proxy_enabled', 'true');
    const outboundProxy = await import('../src/services/outboundProxy');
    const { logger } = await import('../src/utils/logger');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    vi.spyOn(outboundProxy, 'testOutboundProxy').mockResolvedValue({
      ok: false,
      status: null,
      egressIp: null,
      error: 'http://proxy-user:proxy-secret@proxy.invalid:8080 failed',
    });

    await outboundProxy.applyOutboundProxyFromDatabase();
    const logged = warn.mock.calls.flat().join('\n');
    expect(logged).not.toContain('proxy-secret');
    expect(logged).not.toContain('proxy-user');
  });

  it('syncOutboundProxyFromDatabase applies saved proxy without probing external hosts or mutating DB', async () => {
    records.set('outbound_proxy_url', 'http://proxy.example.com:8080');
    records.set('outbound_proxy_enabled', 'true');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const outboundProxy = await import('../src/services/outboundProxy');
    const { getGlobalOutboundProxyUrl } = await import('../src/services/aiProviders/proxyFetch');

    await expect(outboundProxy.syncOutboundProxyFromDatabase()).resolves.toBe('http://proxy.example.com:8080/');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(records.get('outbound_proxy_enabled')).toBe('true');
    expect(getGlobalOutboundProxyUrl()).toBe('http://proxy.example.com:8080/');
  });
});
