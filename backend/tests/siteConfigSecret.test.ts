import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decryptSiteConfigSecret, encryptSiteConfigSecret, migrateSiteConfigSecrets,
  TEXT_MODEL_KEYS, MULTIMODAL_MODEL_KEYS, IMAGE_HOSTING_KEYS, SUB2API_MODEL_SYNC_KEYS, WEB_SEARCH_KEYS,
} from '../src/utils/siteConfigSecret';

const testSecret = 'unit-test-site-config-encryption-key-at-least-32-characters';

/**
 * The platform database is PostgreSQL now, so this unit test no longer spins up a
 * throwaway SQLite file. The migration logic only needs key/value storage plus
 * upsert semantics, which this in-memory double provides deterministically.
 */
class InMemorySiteConfigDatabase {
  private rows = new Map<string, string>();

  siteConfig = {
    deleteMany: async () => {
      const count = this.rows.size;
      this.rows.clear();
      return { count };
    },
    create: async ({ data }: { data: { key: string; value: string } }) => {
      this.rows.set(data.key, data.value);
      return { id: data.key, updatedAt: new Date(), ...data };
    },
    findMany: async () => [...this.rows].map(([key, value]) => ({ id: key, key, value, updatedAt: new Date() })),
    upsert: async ({ where, update, create }: {
      where: { key: string };
      update: { value: string };
      create: { key: string; value: string };
    }) => {
      const key = where.key;
      if (this.rows.has(key)) this.rows.set(key, update.value);
      else this.rows.set(create.key, create.value);
      return { id: key, key, value: this.rows.get(key)!, updatedAt: new Date() };
    },
  };

  $transaction = async <T>(action: (transaction: this) => Promise<T>): Promise<T> => action(this);
  $disconnect = async (): Promise<void> => undefined;
}

const database = new InMemorySiteConfigDatabase() as unknown as PrismaClient;

beforeEach(async () => {
  vi.stubEnv('API_CONFIG_ENCRYPTION_KEY', testSecret);
  await database.siteConfig.deleteMany();
});
afterEach(() => vi.unstubAllEnvs());

async function values() {
  return Object.fromEntries((await database.siteConfig.findMany()).map(row => [row.key, row.value]));
}

describe('site configuration secrets', () => {
  it('matches existing seed and frontend configuration names', () => {
    expect(TEXT_MODEL_KEYS.apiKey).toBe('text_model_api_key');
    expect(TEXT_MODEL_KEYS.model).toBe('text_model_id');
    expect(TEXT_MODEL_KEYS.models).toBe('text_model_ids');
    expect(MULTIMODAL_MODEL_KEYS.apiKey).toBe('multimodal_model_api_key');
    expect(IMAGE_HOSTING_KEYS.apiKey).toBe('imgbb_api_key');
    expect(IMAGE_HOSTING_KEYS.clearApiKey).toBe('clear_imgbb_api_key');
    expect(WEB_SEARCH_KEYS.provider).toBe('web_search_provider');
    expect(WEB_SEARCH_KEYS.apiKey).toBe('web_search_api_key');
    expect(WEB_SEARCH_KEYS.clearApiKey).toBe('clear_web_search_api_key');
  });

  it('round-trips secrets with fresh authenticated ciphertext', () => {
    const first = encryptSiteConfigSecret('private-key-for-test', TEXT_MODEL_KEYS.apiKey);
    const second = encryptSiteConfigSecret('private-key-for-test', TEXT_MODEL_KEYS.apiKey);
    expect(first).not.toContain('private-key-for-test');
    expect(first).not.toBe(second);
    expect(decryptSiteConfigSecret(first, TEXT_MODEL_KEYS.apiKey)).toBe('private-key-for-test');
  });

  it('binds ciphertext to its configuration key', () => {
    const encrypted = encryptSiteConfigSecret('key-for-test', TEXT_MODEL_KEYS.apiKey);
    expect(() => decryptSiteConfigSecret(encrypted, IMAGE_HOSTING_KEYS.apiKey)).toThrow();
  });

  it('fails closed on the wrong master key and altered ciphertext', () => {
    const encrypted = encryptSiteConfigSecret('key-for-test', TEXT_MODEL_KEYS.apiKey);
    vi.stubEnv('API_CONFIG_ENCRYPTION_KEY', 'different-unit-test-encryption-key-with-32-characters');
    expect(() => decryptSiteConfigSecret(encrypted, TEXT_MODEL_KEYS.apiKey)).toThrow();
    vi.stubEnv('API_CONFIG_ENCRYPTION_KEY', testSecret);
    const parts = encrypted.split(':');
    parts[parts.length - 1] = (parts.at(-1)!.startsWith('A') ? 'B' : 'A') + parts.at(-1)!.slice(1);
    expect(() => decryptSiteConfigSecret(parts.join(':'), TEXT_MODEL_KEYS.apiKey)).toThrow();
  });

  it.each(['enc:v2:unsupported', 'enc:v1:broken', 'enc:v1:AA:AA:AA'])('rejects malformed or unknown ciphertext: %s', value => {
    expect(() => decryptSiteConfigSecret(value, TEXT_MODEL_KEYS.apiKey)).toThrow();
  });

  it('preserves empty values and supports plaintext only for legacy migration', () => {
    expect(encryptSiteConfigSecret('', TEXT_MODEL_KEYS.apiKey)).toBe('');
    expect(decryptSiteConfigSecret('', TEXT_MODEL_KEYS.apiKey)).toBe('');
    expect(decryptSiteConfigSecret('legacy-plain-key', TEXT_MODEL_KEYS.apiKey)).toBe('legacy-plain-key');
  });

  it('migrates legacy split models and all sensitive fields without rewriting public settings', async () => {
    const legacyKey = encryptSiteConfigSecret('legacy-model-key', 'doubao_text_api_key');
    for (const [key, value] of Object.entries({
      site_name: 'Existing site', doubao_text_api_key: legacyKey, doubao_text_model: 'model-text',
      doubao_text_base_url: 'https://models.example/v1', doubao_vision_api_key: 'vision-key',
      doubao_vision_model: 'model-vision', imgbb_api_key: 'image-host-key', outbound_proxy_password: 'proxy-password',
      web_search_api_key: 'tavily-admin-key',
      [SUB2API_MODEL_SYNC_KEYS.catalog]: '[{"apiKey":"catalog-key"}]',
    })) await database.siteConfig.create({ data: { key, value } });
    expect(await migrateSiteConfigSecrets(database)).toBeGreaterThan(0);
    const stored = await values();
    expect(stored.site_name).toBe('Existing site');
    expect(stored.doubao_text_api_key).toBe(legacyKey);
    expect(stored[TEXT_MODEL_KEYS.model]).toBe('model-text');
    expect(stored[TEXT_MODEL_KEYS.models]).toBe('["model-text"]');
    expect(stored[MULTIMODAL_MODEL_KEYS.model]).toBe('model-vision');
    expect(decryptSiteConfigSecret(stored[TEXT_MODEL_KEYS.apiKey], TEXT_MODEL_KEYS.apiKey)).toBe('legacy-model-key');
    expect(decryptSiteConfigSecret(stored[MULTIMODAL_MODEL_KEYS.apiKey], MULTIMODAL_MODEL_KEYS.apiKey)).toBe('vision-key');
    for (const key of ['imgbb_api_key', 'outbound_proxy_password', 'web_search_api_key', SUB2API_MODEL_SYNC_KEYS.catalog]) {
      expect(stored[key]).toMatch(/^enc:/);
    }
    expect(await migrateSiteConfigSecrets(database)).toBe(0);
    expect(await values()).toEqual(stored);
  });

  it('does not overwrite existing or explicitly cleared destination settings', async () => {
    for (const [key, value] of Object.entries({ doubao_api_key: 'old-key', [TEXT_MODEL_KEYS.apiKey]: '', [TEXT_MODEL_KEYS.model]: 'selected-model' })) {
      await database.siteConfig.create({ data: { key, value } });
    }
    await migrateSiteConfigSecrets(database);
    const stored = await values();
    expect(stored[TEXT_MODEL_KEYS.apiKey]).toBe('');
    expect(stored[TEXT_MODEL_KEYS.model]).toBe('selected-model');
  });

  it('leaves the database unchanged if existing ciphertext cannot be authenticated', async () => {
    await database.siteConfig.create({ data: { key: 'doubao_api_key', value: 'plain-key-to-migrate' } });
    await database.siteConfig.create({ data: { key: 'imgbb_api_key', value: 'enc:v2:unsupported' } });
    const before = await values();
    await expect(migrateSiteConfigSecrets(database)).rejects.toThrow();
    expect(await values()).toEqual(before);
  });
});
