import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { getApiConfigEncryptionSecret } from '../config/environment';

const PREFIX = 'enc:v1';
type ApiConfigSecretField = 'apiKey' | 'proxyUrl';

function encryptionKey(): Buffer {
  return createHash('sha256')
    .update(getApiConfigEncryptionSecret(), 'utf8')
    .digest();
}

export function isEncryptedApiKey(value: string): boolean {
  return value.startsWith(`${PREFIX}:`);
}

export function isEncryptedProxyUrl(value: string): boolean {
  return isEncryptedApiKey(value);
}

function additionalAuthenticatedData(provider: string, field: ApiConfigSecretField): Buffer {
  return Buffer.from(`ApiConfig.${field}:v1:${provider.toLowerCase()}`, 'utf8');
}

function encryptApiConfigSecret(value: string, provider: string, field: ApiConfigSecretField): string {
  if (!value) return value;

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv, { authTagLength: 16 });
  cipher.setAAD(additionalAuthenticatedData(provider, field));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [PREFIX, iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join(':');
}

function decryptApiConfigSecret(value: string, provider: string, field: ApiConfigSecretField): string {
  if (!value || !isEncryptedApiKey(value)) return value;

  const parts = value.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') {
    throw new Error('Unsupported API key encryption format');
  }

  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey(),
      Buffer.from(parts[2], 'base64url'),
      { authTagLength: 16 },
    );
    decipher.setAAD(additionalAuthenticatedData(provider, field));
    decipher.setAuthTag(Buffer.from(parts[3], 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(parts[4], 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    const label = field === 'apiKey' ? 'an API key' : 'a proxy URL';
    throw new Error(`Unable to decrypt ${label}; verify API_CONFIG_ENCRYPTION_KEY`);
  }
}

export function encryptApiKey(value: string, provider: string): string {
  return encryptApiConfigSecret(value, provider, 'apiKey');
}

export function decryptApiKey(value: string, provider: string): string {
  return decryptApiConfigSecret(value, provider, 'apiKey');
}

export function encryptProxyUrl(value: string, provider: string): string {
  return encryptApiConfigSecret(value, provider, 'proxyUrl');
}

export function decryptProxyUrl(value: string, provider: string): string {
  return decryptApiConfigSecret(value, provider, 'proxyUrl');
}

export function maskApiKey(value: string): string {
  if (!value) return '';
  if (value.length <= 8) return '*'.repeat(8);
  const edge = value.length <= 12 ? 2 : 4;
  return `${value.slice(0, edge)}${'*'.repeat(8)}${value.slice(-edge)}`;
}

export async function migrateApiConfigSecrets(prisma: PrismaClient): Promise<{ apiKeys: number; proxyUrls: number }> {
  const configs = await prisma.apiConfig.findMany({
    select: { id: true, provider: true, apiKey: true, proxyUrl: true },
  });
  let apiKeys = 0;
  let proxyUrls = 0;
  const updates = configs.flatMap(config => {
    const data: { apiKey?: string; proxyUrl?: string } = {};

    if (config.apiKey) {
      if (isEncryptedApiKey(config.apiKey)) {
        decryptApiKey(config.apiKey, config.provider);
      } else {
        data.apiKey = encryptApiKey(config.apiKey, config.provider);
        apiKeys += 1;
      }
    }

    if (config.proxyUrl) {
      if (isEncryptedProxyUrl(config.proxyUrl)) {
        decryptProxyUrl(config.proxyUrl, config.provider);
      } else {
        data.proxyUrl = encryptProxyUrl(config.proxyUrl, config.provider);
        proxyUrls += 1;
      }
    }

    return Object.keys(data).length > 0
      ? [prisma.apiConfig.update({ where: { id: config.id }, data })]
      : [];
  });

  if (updates.length > 0) await prisma.$transaction(updates);
  return { apiKeys, proxyUrls };
}

export async function migrateApiKeys(prisma: PrismaClient): Promise<number> {
  return (await migrateApiConfigSecrets(prisma)).apiKeys;
}
