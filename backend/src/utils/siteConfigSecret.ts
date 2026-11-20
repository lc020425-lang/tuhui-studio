import type { PrismaClient } from '@prisma/client';
import { decryptApiKey, encryptApiKey, isEncryptedApiKey } from './apiKeyCrypto';

export const TEXT_MODEL_KEYS = {
  apiKey: 'text_model_api_key', model: 'text_model_id', models: 'text_model_ids',
  baseUrl: 'text_model_base_url', clearApiKey: 'clear_text_model_api_key',
} as const;
export const MULTIMODAL_MODEL_KEYS = {
  apiKey: 'multimodal_model_api_key', model: 'multimodal_model_id', models: 'multimodal_model_ids',
  baseUrl: 'multimodal_model_base_url', clearApiKey: 'clear_multimodal_model_api_key',
} as const;
export const TEXT_LANGUAGE_MODEL_KEYS = {
  apiKey: 'doubao_text_api_key', model: 'doubao_text_model', baseUrl: 'doubao_text_base_url',
} as const;
export const VISION_LANGUAGE_MODEL_KEYS = {
  apiKey: 'doubao_vision_api_key', model: 'doubao_vision_model', baseUrl: 'doubao_vision_base_url',
} as const;
export const IMAGE_HOSTING_KEYS = { apiKey: 'imgbb_api_key', clearApiKey: 'clear_imgbb_api_key' } as const;
export const WEB_SEARCH_KEYS = {
  provider: 'web_search_provider', apiKey: 'web_search_api_key', clearApiKey: 'clear_web_search_api_key',
  baseUrl: 'web_search_base_url',
} as const;
export const LANGUAGE_MODEL_PROTOCOL_KEYS = {
  protocol: 'language_model_api_protocol', protocols: 'language_model_api_protocols',
  defaultBinding: 'language_model_default_binding',
} as const;
export const SUB2API_MODEL_SYNC_KEYS = {
  baseUrl: 'sub2api_base_url', adminKey: 'sub2api_admin_key', userId: 'sub2api_user_id',
  models: 'sub2api_models', bindings: 'sub2api_model_bindings', catalog: 'sub2api_model_catalog',
} as const;

export const SITE_CONFIG_SECRET_KEYS: readonly string[] = Object.freeze([
  'doubao_api_key', TEXT_LANGUAGE_MODEL_KEYS.apiKey, VISION_LANGUAGE_MODEL_KEYS.apiKey,
  TEXT_MODEL_KEYS.apiKey, MULTIMODAL_MODEL_KEYS.apiKey, IMAGE_HOSTING_KEYS.apiKey, WEB_SEARCH_KEYS.apiKey,
  'outbound_proxy_password', SUB2API_MODEL_SYNC_KEYS.adminKey,
  SUB2API_MODEL_SYNC_KEYS.bindings, SUB2API_MODEL_SYNC_KEYS.catalog,
]);

const SECRET_KEYS = new Set<string>(SITE_CONFIG_SECRET_KEYS);

// Reuse the existing authenticated encryption, but isolate each SiteConfig key
// from API-provider credentials and from every other SiteConfig field.
function encryptionContext(key: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new Error('Invalid secret configuration key');
  return `site-config:${key}`;
}

export function encryptSiteConfigSecret(value: string, key: string): string {
  return encryptApiKey(value, encryptionContext(key));
}

export function decryptSiteConfigSecret(value: string, key: string): string {
  const context = encryptionContext(key);
  // Never reinterpret an unknown encrypted format as a legacy plaintext key.
  if (value.startsWith('enc:') && !isEncryptedApiKey(value)) {
    throw new Error('Unsupported site configuration encryption format');
  }
  return decryptApiKey(value, context);
}

/** Atomically backfill absent legacy model settings and encrypt known secrets. */
export async function migrateSiteConfigSecrets(prisma: PrismaClient): Promise<number> {
  return prisma.$transaction(async transaction => {
    const records = await transaction.siteConfig.findMany({ select: { key: true, value: true } });
    const existing = new Map(records.map(record => [record.key, record.value]));
    const values = new Map(existing);

    function copyAbsent(target: string, sources: readonly string[]): void {
      if (values.has(target)) return; // An existing empty string is an intentional value.
      const source = sources.find(key => Boolean(existing.get(key)));
      if (!source) return;
      const value = existing.get(source)!;
      values.set(target, SECRET_KEYS.has(source) ? decryptSiteConfigSecret(value, source) : value);
    }
    copyAbsent(TEXT_MODEL_KEYS.apiKey, [TEXT_LANGUAGE_MODEL_KEYS.apiKey, 'doubao_api_key']);
    copyAbsent(TEXT_MODEL_KEYS.model, [TEXT_LANGUAGE_MODEL_KEYS.model, 'doubao_model']);
    copyAbsent(TEXT_MODEL_KEYS.baseUrl, [TEXT_LANGUAGE_MODEL_KEYS.baseUrl, 'doubao_base_url']);
    copyAbsent(MULTIMODAL_MODEL_KEYS.apiKey, [VISION_LANGUAGE_MODEL_KEYS.apiKey, 'doubao_api_key']);
    copyAbsent(MULTIMODAL_MODEL_KEYS.model, [VISION_LANGUAGE_MODEL_KEYS.model]);
    copyAbsent(MULTIMODAL_MODEL_KEYS.baseUrl, [VISION_LANGUAGE_MODEL_KEYS.baseUrl, 'doubao_base_url']);
    for (const keys of [TEXT_MODEL_KEYS, MULTIMODAL_MODEL_KEYS]) {
      if (!values.has(keys.models) && values.get(keys.model)) {
        values.set(keys.models, JSON.stringify([values.get(keys.model)]));
      }
    }

    // Authenticate all existing ciphertext before issuing any writes. This also
    // prevents a changed master key from silently replacing unreadable secrets.
    for (const key of SECRET_KEYS) {
      const value = values.get(key);
      if (!value) continue;
      if (value.startsWith('enc:')) decryptSiteConfigSecret(value, key);
      else values.set(key, encryptSiteConfigSecret(value, key));
    }
    let count = 0;
    for (const [key, value] of values) {
      if (existing.get(key) === value) continue;
      await transaction.siteConfig.upsert({ where: { key }, update: { value }, create: { key, value } });
      count += 1;
    }
    return count;
  });
}
