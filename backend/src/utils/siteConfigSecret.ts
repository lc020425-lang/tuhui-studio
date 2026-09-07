import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { getApiConfigEncryptionSecret } from '../config/environment';

const PREFIX = 'enc:site:v1';
const LEGACY_DOUBAO_API_KEY = 'doubao_api_key';
const LEGACY_DOUBAO_MODEL = 'doubao_model';
const LEGACY_DOUBAO_BASE_URL = 'doubao_base_url';

/** Canonical, vendor-neutral language model configuration keys. */
export const TEXT_MODEL_KEYS = {
  apiKey: 'text_model_api_key',
  model: 'text_model_id',
  models: 'text_model_ids',
  baseUrl: 'text_model_base_url',
  clearApiKey: 'clear_text_model_api_key',
} as const;

export const MULTIMODAL_MODEL_KEYS = {
  apiKey: 'multimodal_model_api_key',
  model: 'multimodal_model_id',
  models: 'multimodal_model_ids',
  baseUrl: 'multimodal_model_base_url',
  clearApiKey: 'clear_multimodal_model_api_key',
} as const;

/** Per-model language API protocol map for the merged language group. */
export const LANGUAGE_MODEL_PROTOCOL_KEYS = {
  protocol: 'language_model_api_protocol',
  protocols: 'language_model_api_protocols',
  defaultBinding: 'language_model_default_binding',
} as const;

/** Deprecated split keys retained for rolling upgrades and old clients. */
export const TEXT_LANGUAGE_MODEL_KEYS = {
  apiKey: 'doubao_text_api_key',
  model: 'doubao_text_model',
  baseUrl: 'doubao_text_base_url',
  clearApiKey: 'clear_doubao_text_api_key',
} as const;

export const VISION_LANGUAGE_MODEL_KEYS = {
  apiKey: 'doubao_vision_api_key',
  model: 'doubao_vision_model',
  baseUrl: 'doubao_vision_base_url',
  clearApiKey: 'clear_doubao_vision_api_key',
} as const;

export const IMAGE_HOSTING_KEYS = {
  apiKey: 'imgbb_api_key',
  clearApiKey: 'clear_imgbb_api_key',
} as const;

export const OUTBOUND_PROXY_SECRET_KEYS = {
  password: 'outbound_proxy_password',
} as const;

export const SUB2API_MODEL_SYNC_KEYS = {
  baseUrl: 'sub2api_model_sync_base_url',
  adminKey: 'sub2api_model_sync_admin_key',
  userId: 'sub2api_model_sync_user_id',
  models: 'sub2api_model_sync_models',
  bindings: 'sub2api_model_sync_bindings',
  catalog: 'sub2api_model_sync_catalog',
} as const;

/** Read-only administrator catalog. Deliberately separate from legacy invocation bindings. */
export const SUB2API_CATALOG_KEYS = {
  baseUrl: 'sub2api_catalog_base_url',
  adminKey: 'sub2api_catalog_admin_key',
  catalog: 'sub2api_catalog_entries',
  metadata: 'sub2api_catalog_metadata',
} as const;

export const SUB2API_INVOCATION_KEY = 'sub2api_invocation_bindings';
export const SUB2API_IMPORT_REGISTRY_KEY = 'sub2api_import_registry';

const SITE_CONFIG_SECRET_KEYS = [
  SUB2API_INVOCATION_KEY,
  SUB2API_IMPORT_REGISTRY_KEY,
  SUB2API_CATALOG_KEYS.adminKey,
  SUB2API_CATALOG_KEYS.catalog,
  LEGACY_DOUBAO_API_KEY,
  TEXT_MODEL_KEYS.apiKey,
  MULTIMODAL_MODEL_KEYS.apiKey,
  TEXT_LANGUAGE_MODEL_KEYS.apiKey,
  VISION_LANGUAGE_MODEL_KEYS.apiKey,
  IMAGE_HOSTING_KEYS.apiKey,
  OUTBOUND_PROXY_SECRET_KEYS.password,
  SUB2API_MODEL_SYNC_KEYS.adminKey,
  SUB2API_MODEL_SYNC_KEYS.bindings,
  SUB2API_MODEL_SYNC_KEYS.catalog,
] as const;

function encryptionKey(): Buffer {
  return createHash('sha256').update(getApiConfigEncryptionSecret(), 'utf8').digest();
}

function additionalAuthenticatedData(key: string): Buffer {
  return Buffer.from(`SiteConfig.value:v1:${key}`, 'utf8');
}

export function isEncryptedSiteConfigSecret(value: string): boolean {
  return value.startsWith(`${PREFIX}:`);
}

export function encryptSiteConfigSecret(value: string, key: string): string {
  if (!value) return value;

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(additionalAuthenticatedData(key));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join(':');
}

export function decryptSiteConfigSecret(value: string, key: string): string {
  if (!value || !isEncryptedSiteConfigSecret(value)) return value;
  const parts = value.split(':');
  if (parts.length !== 6 || parts[0] !== 'enc' || parts[1] !== 'site' || parts[2] !== 'v1') {
    throw new Error('Unsupported site-config secret format');
  }

  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey(),
      Buffer.from(parts[3], 'base64url'),
    );
    decipher.setAAD(additionalAuthenticatedData(key));
    decipher.setAuthTag(Buffer.from(parts[4], 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(parts[5], 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new Error('Unable to decrypt a site-config secret; verify API_CONFIG_ENCRYPTION_KEY');
  }
}

export async function migrateSiteConfigSecrets(prisma: PrismaClient): Promise<number> {
  const keys = [
    ...SITE_CONFIG_SECRET_KEYS,
    LEGACY_DOUBAO_MODEL,
    LEGACY_DOUBAO_BASE_URL,
    TEXT_LANGUAGE_MODEL_KEYS.model,
    TEXT_LANGUAGE_MODEL_KEYS.baseUrl,
    VISION_LANGUAGE_MODEL_KEYS.model,
    VISION_LANGUAGE_MODEL_KEYS.baseUrl,
    TEXT_MODEL_KEYS.model,
    TEXT_MODEL_KEYS.baseUrl,
    MULTIMODAL_MODEL_KEYS.model,
    MULTIMODAL_MODEL_KEYS.baseUrl,
    SUB2API_MODEL_SYNC_KEYS.baseUrl,
    SUB2API_MODEL_SYNC_KEYS.userId,
    SUB2API_MODEL_SYNC_KEYS.models,
  ];
  const configs = await prisma.siteConfig.findMany({ where: { key: { in: keys } } });
  const values = new Map(configs.map(config => [config.key, config.value]));
  const operations: Array<ReturnType<PrismaClient['siteConfig']['upsert']>> = [];
  let migrated = 0;

  const legacyApiKey = values.get(LEGACY_DOUBAO_API_KEY) || '';
  const legacyPlainApiKey = legacyApiKey
    ? decryptSiteConfigSecret(legacyApiKey, LEGACY_DOUBAO_API_KEY)
    : '';

  if (legacyApiKey && !isEncryptedSiteConfigSecret(legacyApiKey)) {
    operations.push(prisma.siteConfig.upsert({
      where: { key: LEGACY_DOUBAO_API_KEY },
      update: { value: encryptSiteConfigSecret(legacyPlainApiKey, LEGACY_DOUBAO_API_KEY) },
      create: { key: LEGACY_DOUBAO_API_KEY, value: encryptSiteConfigSecret(legacyPlainApiKey, LEGACY_DOUBAO_API_KEY) },
    }));
    migrated += 1;
  }

  for (const target of [TEXT_LANGUAGE_MODEL_KEYS.apiKey, VISION_LANGUAGE_MODEL_KEYS.apiKey]) {
    const current = values.get(target) || '';
    if (current) {
      // Validate the authenticated scope and encrypt any old plaintext value.
      const plaintext = decryptSiteConfigSecret(current, target);
      if (!isEncryptedSiteConfigSecret(current)) {
        operations.push(prisma.siteConfig.upsert({
          where: { key: target },
          update: { value: encryptSiteConfigSecret(plaintext, target) },
          create: { key: target, value: encryptSiteConfigSecret(plaintext, target) },
        }));
        migrated += 1;
      }
      continue;
    }
    if (legacyPlainApiKey) {
      operations.push(prisma.siteConfig.upsert({
        where: { key: target },
        update: { value: encryptSiteConfigSecret(legacyPlainApiKey, target) },
        create: { key: target, value: encryptSiteConfigSecret(legacyPlainApiKey, target) },
      }));
      migrated += 1;
    }
  }

  const imageHostingApiKey = values.get(IMAGE_HOSTING_KEYS.apiKey) || '';
  if (imageHostingApiKey) {
    const plaintext = decryptSiteConfigSecret(imageHostingApiKey, IMAGE_HOSTING_KEYS.apiKey);
    if (!isEncryptedSiteConfigSecret(imageHostingApiKey)) {
      operations.push(prisma.siteConfig.upsert({
        where: { key: IMAGE_HOSTING_KEYS.apiKey },
        update: { value: encryptSiteConfigSecret(plaintext, IMAGE_HOSTING_KEYS.apiKey) },
        create: { key: IMAGE_HOSTING_KEYS.apiKey, value: encryptSiteConfigSecret(plaintext, IMAGE_HOSTING_KEYS.apiKey) },
      }));
      migrated += 1;
    }
  }

  const copyLegacyValue = (target: string, legacyKey: string) => {
    if (values.get(target) || !values.get(legacyKey)) return;
    operations.push(prisma.siteConfig.upsert({
      where: { key: target },
      update: { value: values.get(legacyKey)! },
      create: { key: target, value: values.get(legacyKey)! },
    }));
    migrated += 1;
  };

  copyLegacyValue(TEXT_LANGUAGE_MODEL_KEYS.model, LEGACY_DOUBAO_MODEL);
  copyLegacyValue(TEXT_LANGUAGE_MODEL_KEYS.baseUrl, LEGACY_DOUBAO_BASE_URL);
  copyLegacyValue(VISION_LANGUAGE_MODEL_KEYS.baseUrl, LEGACY_DOUBAO_BASE_URL);

  const copyCanonicalSecret = (target: string, sourceKeys: string[]) => {
    const current = values.get(target) || '';
    const sourceKey = sourceKeys.find(key => Boolean(values.get(key)));
    if (current) {
      const plaintext = decryptSiteConfigSecret(current, target);
      if (!isEncryptedSiteConfigSecret(current)) {
        operations.push(prisma.siteConfig.upsert({
          where: { key: target },
          update: { value: encryptSiteConfigSecret(plaintext, target) },
          create: { key: target, value: encryptSiteConfigSecret(plaintext, target) },
        }));
        migrated += 1;
      }
      return;
    }
    if (!sourceKey) return;
    const plaintext = decryptSiteConfigSecret(values.get(sourceKey)!, sourceKey);
    operations.push(prisma.siteConfig.upsert({
      where: { key: target },
      update: { value: encryptSiteConfigSecret(plaintext, target) },
      create: { key: target, value: encryptSiteConfigSecret(plaintext, target) },
    }));
    migrated += 1;
  };

  const copyCanonicalValue = (target: string, sourceKeys: string[]) => {
    if (values.get(target)) return;
    const sourceKey = sourceKeys.find(key => Boolean(values.get(key)));
    if (!sourceKey) return;
    operations.push(prisma.siteConfig.upsert({
      where: { key: target },
      update: { value: values.get(sourceKey)! },
      create: { key: target, value: values.get(sourceKey)! },
    }));
    migrated += 1;
  };

  copyCanonicalSecret(TEXT_MODEL_KEYS.apiKey, [TEXT_LANGUAGE_MODEL_KEYS.apiKey, LEGACY_DOUBAO_API_KEY]);
  copyCanonicalSecret(MULTIMODAL_MODEL_KEYS.apiKey, [VISION_LANGUAGE_MODEL_KEYS.apiKey, LEGACY_DOUBAO_API_KEY]);
  copyCanonicalValue(TEXT_MODEL_KEYS.model, [TEXT_LANGUAGE_MODEL_KEYS.model, LEGACY_DOUBAO_MODEL]);
  copyCanonicalValue(TEXT_MODEL_KEYS.baseUrl, [TEXT_LANGUAGE_MODEL_KEYS.baseUrl, LEGACY_DOUBAO_BASE_URL]);
  copyCanonicalValue(MULTIMODAL_MODEL_KEYS.model, [VISION_LANGUAGE_MODEL_KEYS.model]);
  copyCanonicalValue(MULTIMODAL_MODEL_KEYS.baseUrl, [VISION_LANGUAGE_MODEL_KEYS.baseUrl, LEGACY_DOUBAO_BASE_URL]);

  if (operations.length > 0) await prisma.$transaction(operations);
  return migrated;
}
