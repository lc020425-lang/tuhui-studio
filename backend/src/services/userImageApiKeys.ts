import { prisma } from '../utils/prisma';
import { withDatabaseRetry } from '../utils/databaseRetry';
import { decryptApiKey, encryptApiKey, maskApiKey } from '../utils/apiKeyCrypto';
import { HttpError } from '../utils/httpError';
import { isCustomProviderName } from './aiProviders/customOpenAICompatible';

function parseKeys(value: string): Record<string, string> {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid user image API keys');
  return Object.fromEntries(Object.entries(parsed).filter(([provider, key]) => isCustomProviderName(provider) && typeof key === 'string'));
}

const keyContext = (userId: string, provider: string, origin?: string) => `user:${userId}:${provider}${origin ? `@${origin}` : ''}`;
const BOUND_KEY_PREFIX = 'origin:v1:';

function storedKey(value: string): { encrypted: string; origin?: string } {
  if (!value.startsWith(BOUND_KEY_PREFIX)) return { encrypted: value };
  const [, , encodedOrigin, ...encrypted] = value.split(':');
  const origin = Buffer.from(encodedOrigin, 'base64url').toString('utf8');
  if (new URL(origin).origin !== origin || !encrypted.length) throw new Error('Invalid image API key origin binding');
  return { encrypted: encrypted.join(':'), origin };
}

export function decryptUserImageApiKey(value: string, userId: string, provider: string): string {
  const key = storedKey(value);
  return decryptApiKey(key.encrypted, keyContext(userId, provider, key.origin));
}

export function encryptUserImageApiKey(value: string, userId: string, provider: string, baseUrl: string): string {
  const origin = new URL(baseUrl).origin;
  const encrypted = encryptApiKey(value, keyContext(userId, provider, origin));
  return `${BOUND_KEY_PREFIX}${Buffer.from(origin).toString('base64url')}:${encrypted}`;
}

export async function getUserImageApiKey(userId: string, provider: string, baseUrl?: string | null): Promise<string> {
  const user = await withDatabaseRetry('Load user image API key', () => prisma.user.findUnique({
    where: { id: userId }, select: { imageApiKeys: true },
  }));
  const encrypted = user ? parseKeys(user.imageApiKeys)[provider] : '';
  if (!encrypted) return '';
  const key = storedKey(encrypted);
  if (key.origin && baseUrl && key.origin !== new URL(baseUrl).origin) {
    throw new HttpError(400, '生图接口地址已切换，请联系管理员更换该分组的 Sub2API Key');
  }
  return decryptUserImageApiKey(encrypted, userId, provider);
}

export type ImageExecution = 'server';

/** Normalize older account rows to the platform's server-only execution policy. */
export function normalizeImageExecution(_value: unknown): ImageExecution {
  return 'server';
}

export async function listUserImageApiKeys(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { imageApiKeys: true } });
  if (!user) throw new HttpError(404, 'User not found');
  const keys = parseKeys(user.imageApiKeys);
  const configs = await prisma.apiConfig.findMany({ where: { apiProtocol: 'openai-images' }, select: {
    provider: true, displayName: true, baseUrl: true, isActive: true,
  } });
  return configs.filter(config => isCustomProviderName(config.provider)).map(config => {
    const value = keys[config.provider];
    const origin = value ? storedKey(value).origin : undefined;
    return {
      ...config,
      configured: Boolean(value),
      needsReplacement: Boolean(origin && config.baseUrl && origin !== new URL(config.baseUrl).origin),
      maskedApiKey: value ? maskApiKey(decryptUserImageApiKey(value, userId, config.provider)) : '',
    };
  });
}

export async function saveUserImageApiKey(userId: string, provider: string, apiKey: string): Promise<void> {
  if (!isCustomProviderName(provider)) throw new HttpError(400, 'Unsupported user image provider');
  await prisma.$transaction(async tx => {
    // Lock the account so simultaneous edits to different groups do not overwrite each other.
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const user = await tx.user.findUnique({ where: { id: userId }, select: { imageApiKeys: true } });
    if (!user) throw new HttpError(404, 'User not found');
    const config = await tx.apiConfig.findUnique({ where: { provider }, select: { apiProtocol: true, baseUrl: true } });
    if (!config || config.apiProtocol !== 'openai-images') throw new HttpError(400, '该模型分组不支持用户专用生图 Key');
    if (apiKey) {
      let url: URL;
      try { url = new URL(config.baseUrl || ''); } catch { throw new HttpError(400, '生图接口需要合法的 HTTP(S) API 地址'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new HttpError(400, '生图接口需要不含凭据或查询参数的 HTTP(S) API 地址');
      }
    }
    const keys = parseKeys(user.imageApiKeys);
    if (apiKey) keys[provider] = encryptUserImageApiKey(apiKey, userId, provider, config.baseUrl!);
    else delete keys[provider];
    await tx.user.update({ where: { id: userId }, data: { imageApiKeys: JSON.stringify(keys) } });
  });
}
