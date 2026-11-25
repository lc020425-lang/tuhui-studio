import { prisma } from '../utils/prisma';
import { HttpError } from '../utils/httpError';
import { subscribeQueueChannel, withControlRedis } from '../queue/redis';
import { logger } from '../utils/logger';
import {
  decryptSiteConfigSecret,
  encryptSiteConfigSecret,
} from '../utils/siteConfigSecret';
import {
  composeProxyUrl,
  isSupportedProxyUrl,
  outboundFetch,
  setGlobalOutboundProxyUrl,
} from './aiProviders/proxyFetch';

export const OUTBOUND_PROXY_KEYS = {
  url: 'outbound_proxy_url',
  username: 'outbound_proxy_username',
  password: 'outbound_proxy_password',
  enabled: 'outbound_proxy_enabled',
} as const;

export interface OutboundProxyPublicConfig {
  url: string;
  username: string;
  enabled: boolean;
  passwordConfigured: boolean;
}

export interface OutboundProxyUpdate {
  url?: string;
  username?: string;
  password?: string;
  enabled?: boolean;
  clearPassword?: boolean;
}

export interface OutboundProxyTestResult {
  ok: boolean;
  status: number | null;
  egressIp: string | null;
  error: string | null;
}

const TEST_URL = 'https://api.ipify.org?format=json';
export const OUTBOUND_PROXY_CHANNEL = 'generation:outbound-proxy';

export function subscribeOutboundProxy(onReload: () => void): Promise<() => Promise<void>> {
  return subscribeQueueChannel(OUTBOUND_PROXY_CHANNEL, message => {
    if (message === 'reload') onReload();
  }, onReload);
}

function siteMap(records: Array<{ key: string; value: string }>): Map<string, string> {
  return new Map(records.map(record => [record.key, record.value]));
}

function parseEnabled(value: string | undefined, url: string): boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return Boolean(url);
}

export function publicOutboundProxy(values: Map<string, string>): OutboundProxyPublicConfig {
  const url = (values.get(OUTBOUND_PROXY_KEYS.url) || '').trim();
  const username = (values.get(OUTBOUND_PROXY_KEYS.username) || '').trim();
  const password = decryptSiteConfigSecret(
    values.get(OUTBOUND_PROXY_KEYS.password) || '',
    OUTBOUND_PROXY_KEYS.password,
  );
  return {
    url,
    username,
    enabled: parseEnabled(values.get(OUTBOUND_PROXY_KEYS.enabled), url),
    passwordConfigured: Boolean(password),
  };
}

export function composedOutboundProxyUrl(values: Map<string, string>): string | null {
  const config = publicOutboundProxy(values);
  if (!config.enabled || !config.url) return null;
  if (!isSupportedProxyUrl(config.url)) return null;
  const password = decryptSiteConfigSecret(
    values.get(OUTBOUND_PROXY_KEYS.password) || '',
    OUTBOUND_PROXY_KEYS.password,
  );
  return composeProxyUrl(config.url, config.username, password);
}

export async function loadOutboundProxyValues(): Promise<Map<string, string>> {
  const records = await prisma.siteConfig.findMany({
    where: { key: { in: Object.values(OUTBOUND_PROXY_KEYS) } },
  });
  return siteMap(records);
}

export async function getOutboundProxyConfig(): Promise<OutboundProxyPublicConfig> {
  return publicOutboundProxy(await loadOutboundProxyValues());
}

/**
 * Loads the persisted outbound proxy configuration without probing external
 * hosts or mutating database state. Used by periodic worker refreshes and
 * per-attempt hooks so transient external probe errors cannot silently disable
 * the administrator's proxy.
 */
export async function syncOutboundProxyFromDatabase(): Promise<string | null> {
  const values = await loadOutboundProxyValues();
  const composed = composedOutboundProxyUrl(values);
  setGlobalOutboundProxyUrl(composed);
  return composed;
}

export async function applyOutboundProxyFromDatabase(): Promise<string | null> {
  const values = await loadOutboundProxyValues();
  const composed = composedOutboundProxyUrl(values);
  if (!composed) {
    setGlobalOutboundProxyUrl(null);
    return null;
  }

  const probe = await testOutboundProxy();
  if (!probe.ok) {
    // A saved proxy that cannot connect must not silently turn every provider
    // request into "fetch failed". Preserve the URL, but stop routing through it.
    await prisma.siteConfig.upsert({
      where: { key: OUTBOUND_PROXY_KEYS.enabled },
      update: { value: 'false' },
      create: { key: OUTBOUND_PROXY_KEYS.enabled, value: 'false' },
    });
    setGlobalOutboundProxyUrl(null);
    await withControlRedis(client => client.publish(OUTBOUND_PROXY_CHANNEL, 'reload')).catch(() => undefined);
    const publicConfig = publicOutboundProxy(values);
    const savedPassword = decryptSiteConfigSecret(
      values.get(OUTBOUND_PROXY_KEYS.password) || '',
      OUTBOUND_PROXY_KEYS.password,
    );
    const credentials = [publicConfig.username, savedPassword].filter(Boolean);
    const safeError = credentials.reduce(
      (message, credential) => message.split(credential).join('[redacted]'),
      (probe.error || 'unknown').replace(/\/\/(?:[^/?#\s]*:)?[^/?#\s]*@/g, '//'),
    );
    logger.warn(`Global outbound proxy is unreachable and was disabled; requests now connect directly. Last error: ${safeError}`);
    return null;
  }

  setGlobalOutboundProxyUrl(composed);
  return composed;
}

function proxyTargetIdentity(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}:${parsed.port || ''}`;
  } catch {
    return trimmed;
  }
}

function validateProxyUrl(url: string): void {
  if (!url) return;
  if (!isSupportedProxyUrl(url)) {
    throw new HttpError(400, 'proxy URL must be HTTP(S) or SOCKS without a path, query, or fragment');
  }
}

export async function updateOutboundProxy(
  update: OutboundProxyUpdate,
): Promise<OutboundProxyPublicConfig> {
  const current = await loadOutboundProxyValues();
  const currentPublic = publicOutboundProxy(current);
  const url = update.url !== undefined ? update.url.trim() : currentPublic.url;
  const username = update.username !== undefined ? update.username.trim() : currentPublic.username;
  const enabled = update.enabled !== undefined ? update.enabled : currentPublic.enabled;
  validateProxyUrl(url);
  if (enabled && !url) {
    throw new HttpError(400, 'An enabled outbound proxy requires a URL');
  }
  const currentPassword = decryptSiteConfigSecret(
    current.get(OUTBOUND_PROXY_KEYS.password) || '',
    OUTBOUND_PROXY_KEYS.password,
  );
  const proxyHostChanged = Boolean(currentPublic.url)
    && Boolean(url)
    && proxyTargetIdentity(url) !== proxyTargetIdentity(currentPublic.url);
  if (proxyHostChanged && currentPassword && !update.password && !update.clearPassword) {
    throw new HttpError(400, '修改代理地址后请重新输入或清除代理密码');
  }
  if (enabled) {
    const password = update.clearPassword
      ? ''
      : (update.password || currentPassword);
    const probe = await testOutboundProxy({
      url,
      username,
      password,
      enabled: true,
    });
    if (!probe.ok) {
      throw new HttpError(400, '出站代理无法连接，未启用。请先测试连通或改为直连');
    }
  }
  if (username.length > 128) {
    throw new HttpError(400, 'proxy username is too long');
  }
  if (update.password && update.password.length > 256) {
    throw new HttpError(400, 'proxy password is too long');
  }

  let password = currentPassword;
  if (update.clearPassword) password = '';
  else if (update.password) password = update.password;

  const values: Record<string, string> = {
    [OUTBOUND_PROXY_KEYS.url]: url,
    [OUTBOUND_PROXY_KEYS.username]: username,
    [OUTBOUND_PROXY_KEYS.enabled]: enabled ? 'true' : 'false',
    [OUTBOUND_PROXY_KEYS.password]: password
      ? encryptSiteConfigSecret(password, OUTBOUND_PROXY_KEYS.password)
      : '',
  };

  await prisma.$transaction(Object.entries(values).map(([key, value]) => (
    prisma.siteConfig.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    })
  )));

  const next = new Map(Object.entries(values));
  setGlobalOutboundProxyUrl(composedOutboundProxyUrl(next));
  // Publish only invalidation, never credentials. The durable DB value is also
  // periodically reloaded by workers, so a missed pubsub update self-heals.
  await withControlRedis(client => client.publish(OUTBOUND_PROXY_CHANNEL, 'reload')).catch(() => {
    logger.warn('Outbound proxy saved; worker notification unavailable, periodic refresh will retry');
  });
  return publicOutboundProxy(next);
}

export async function clearOutboundProxy(): Promise<OutboundProxyPublicConfig> {
  return updateOutboundProxy({
    url: '',
    username: '',
    enabled: false,
    clearPassword: true,
  });
}

export async function testOutboundProxy(draft?: OutboundProxyUpdate): Promise<OutboundProxyTestResult> {
  const current = await loadOutboundProxyValues();
  let proxyUrl: string | null = composedOutboundProxyUrl(current);
  if (draft) {
    const publicConfig = publicOutboundProxy(current);
    const url = (draft.url ?? publicConfig.url).trim();
    validateProxyUrl(url);
    if (!url) {
      proxyUrl = null;
    } else {
      const savedPassword = decryptSiteConfigSecret(
        current.get(OUTBOUND_PROXY_KEYS.password) || '',
        OUTBOUND_PROXY_KEYS.password,
      );
      const proxyHostChanged = Boolean(publicConfig.url)
        && proxyTargetIdentity(url) !== proxyTargetIdentity(publicConfig.url);
      if (proxyHostChanged && savedPassword && !draft.password && !draft.clearPassword) {
        throw new HttpError(400, '修改代理地址后请重新输入或清除代理密码');
      }
      const password = draft.clearPassword
        ? ''
        : (draft.password || savedPassword);
      proxyUrl = composeProxyUrl(url, draft.username ?? publicConfig.username, password);
    }
  }

  try {
    const requestInit: RequestInit = {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    };
    const response = proxyUrl
      ? await outboundFetch(TEST_URL, requestInit, proxyUrl)
      : await fetch(TEST_URL, requestInit);
    const payload = await response.json().catch(() => null) as { ip?: unknown } | null;
    const egressIp = payload && typeof payload.ip === 'string' ? payload.ip : null;
    return {
      ok: response.ok,
      status: response.status,
      egressIp,
      error: response.ok ? null : `HTTP ${response.status}`,
    };
  } catch {
    return {
      ok: false,
      status: null,
      egressIp: null,
      error: 'Outbound proxy test failed',
    };
  }
}
