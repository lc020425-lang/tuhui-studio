import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Allocate/migrate a fresh, checked SQLite fixture before any real Prisma/config import.
const fixture = await vi.hoisted(async () => (await import('./databaseFixture')).allocateDatabaseFixture());

import path from 'node:path';
import { prisma } from '../src/utils/prisma';
import { encryptApiKey } from '../src/utils/apiKeyCrypto';
import {
  encryptSiteConfigSecret, MULTIMODAL_MODEL_KEYS, TEXT_MODEL_KEYS,
  VISION_LANGUAGE_MODEL_KEYS, TEXT_LANGUAGE_MODEL_KEYS, SUB2API_MODEL_SYNC_KEYS,
} from '../src/utils/siteConfigSecret';
import { loadLanguageModelConfig, resolveLanguageModel, selectLanguageModel } from '../src/services/languageModelConfig';
import { requestLanguageChat } from '../src/services/languageClient';
import { withAiConcurrencyLimit } from '../src/services/aiConcurrency';
import { createDefaultPlanningAdapter } from '../src/creation/planner';
import { HttpError } from '../src/utils/httpError';
import type { PlanningSnapshot } from '../src/creation/types';

// Keep loader, database, declared capability parser and credential decryption real.
// Only the paid request and scheduling boundary are mocked.
vi.mock('../src/services/languageClient', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/languageClient')>(),
  requestLanguageChat: vi.fn(),
}));
vi.mock('../src/services/aiConcurrency', () => ({ withAiConcurrencyLimit: vi.fn() }));

const provider = 'custom-capability-fixture';
const model = 'fixture-vision-looking-name';
const selection = `${provider}::${model}`;
const key = 'fixture-only-image-capability-key';
const baseUrl = 'https://capability-fixture.invalid/v1';
const image = { mime: 'image/png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff]) };
const proposed = {
  summary: 'Fixture text plan',
  directions: [{
    title: 'Plain main image', palette: 'Observed colors', background: 'White', lighting: 'Soft',
    composition: 'Centered', purpose: 'Product listing', prompt: 'Preserve the visible product.', risks: ['No rear view supplied.'],
  }],
  warnings: [], conflicts: [],
};

function snapshot(selected = selection): PlanningSnapshot {
  const [selectedProvider, ...modelParts] = selected.split('::');
  const reference = { assetVersionId: 'fixture-version', role: 'product-subject' as const, description: 'Authoritative subject' };
  return {
    schemaVersion: 1, schemeId: 'fixture-scheme', inputRevision: 1,
    project: { id: 'fixture-project', sku: 'FIXTURE', name: 'Fixture product', revision: 1, productRules: {} },
    platform: { id: 'fixture-platform', name: 'Fixture platform', rulesVersion: 1, rules: { mandatory: ['White background'] } },
    inputs: { requirements: 'Plan a product listing.', productFacts: 'Visible shape and colors only.', modelSelection: selected, references: [reference], skill: null },
    materials: [{
      ...reference, referenceId: 'fixture-reference', assetId: 'fixture-asset', name: 'Fixture subject',
      mime: image.mime, bytes: image.bytes.length, width: 1, height: 1, checksum: 'fixture-checksum',
      contentPath: '/api/assets/content/fixture-version', previewPath: '/api/assets/preview/fixture-version', projectId: null,
    }],
    skill: null, precedence: ['platform', 'product-facts', 'requirements', 'skill'],
    model: { selection: selected, provider: selectedProvider, model: modelParts.join('::') },
  };
}

async function apiConfig(capabilities: Record<string, unknown>, configuredModel = model) {
  return prisma.apiConfig.create({ data: {
    provider, displayName: 'Capability fixture',
    models: JSON.stringify([configuredModel]), capabilities: JSON.stringify(capabilities),
    apiKey: encryptApiKey(key, provider), baseUrl, apiProtocol: 'openai-messages', isActive: true,
  } });
}

async function siteModel(keys: { apiKey: string; baseUrl: string; model: string }, configuredModel: string) {
  await prisma.siteConfig.createMany({ data: [
    { key: keys.apiKey, value: encryptSiteConfigSecret(key, keys.apiKey) },
    { key: keys.baseUrl, value: baseUrl },
    { key: keys.model, value: configuredModel },
  ] });
}

async function rejectBeforeFee(selected = selection) {
  const adapter = createDefaultPlanningAdapter();
  const catalog = await adapter.catalog();
  const error: unknown = await adapter.prepare(selected)
    .then(prepared => prepared.execute(snapshot(selected), [image]))
    .then(() => undefined, cause => cause);
  expect({ listed: catalog.map(entry => entry.selection), requests: vi.mocked(requestLanguageChat).mock.calls.length })
    .toEqual({ listed: [], requests: 0 });
  expect(error).toBeInstanceOf(HttpError);
  expect(error).toMatchObject({ statusCode: 400 });
  expect(JSON.stringify(catalog)).not.toContain(key);
  expect(JSON.stringify(catalog)).not.toContain(baseUrl);
  if (error instanceof HttpError) {
    expect(`${error.message}\n${error.stack}\n${JSON.stringify(error)}`).not.toContain(key);
    expect(`${error.message}\n${error.stack}\n${JSON.stringify(error)}`).not.toContain(baseUrl);
  }
}

beforeAll(async () => {
  expect(process.env.DATABASE_URL).toBe(fixture.databaseUrl);
  const databases = await prisma.$queryRaw<Array<{ name: string; file: string }>>`PRAGMA database_list`;
  expect(path.resolve(databases.find(database => database.name === 'main')!.file))
    .toBe(path.resolve(fixture.databaseUrl.slice('file:'.length)));
});

beforeEach(async () => {
  // Only the newly allocated, verified fixture is touched; never an application database.
  await prisma.apiConfig.deleteMany();
  await prisma.siteConfig.deleteMany();
  vi.clearAllMocks();
  vi.mocked(withAiConcurrencyLimit).mockImplementation(async <T>(work: () => Promise<T>) => work());
  vi.mocked(requestLanguageChat).mockResolvedValue({ ok: true, status: 200, content: JSON.stringify(proposed), payload: {} });
});

afterAll(() => prisma.$disconnect());

describe('real ApiConfig image-capability regression', () => {
  it('rejects text:true/multimodal:false before any fee without removing the model from existing language consumers', async () => {
    await apiConfig({ [model]: { text: true, multimodal: false } });
    const config = await loadLanguageModelConfig('language');
    expect(config.models).toContain(selection);
    expect(selectLanguageModel(config, model)).toBe(selection);
    expect(resolveLanguageModel(config, selection)).toMatchObject({ selection, provider, model, apiKey: key, baseUrl });
    await rejectBeforeFee();
    expect(config.bindings[selection].supportsImages).toBe(false);
  });

  it('admits explicitly multimodal:true regardless of a text-looking model name, keeping metadata and keys out of public objects', async () => {
    const declaredModel = 'fixture-plain-chat-name';
    const declaredSelection = `${provider}::${declaredModel}`;
    await apiConfig({ [declaredModel]: { text: true, multimodal: true } }, declaredModel);
    const config = await loadLanguageModelConfig('language');
    expect(config.bindings[declaredSelection].supportsImages).toBe(true);
    const adapter = createDefaultPlanningAdapter();
    expect(await adapter.catalog()).toEqual([
      { selection: declaredSelection, provider, model: declaredModel, label: `Capability fixture / ${declaredModel}` },
    ]);
    const prepared = await adapter.prepare(declaredSelection);
    expect(Object.keys(prepared).sort()).toEqual(['execute', 'model', 'provider', 'selection']);
    expect(JSON.stringify(prepared)).not.toMatch(/apiKey|baseUrl|supportsImages/);
    expect(JSON.stringify(prepared)).not.toContain(key);
    expect(await prepared.execute(snapshot(declaredSelection), [image])).toEqual(proposed);
    expect(requestLanguageChat).toHaveBeenCalledTimes(1);
    const request = vi.mocked(requestLanguageChat).mock.calls[0][0];
    expect(request).toMatchObject({ apiKey: key, baseUrl, model: declaredModel, jsonMode: false });
    expect(JSON.stringify(request.messages)).not.toContain(key);
    expect(JSON.stringify(request.messages)).not.toContain(baseUrl);
    expect(JSON.stringify(request.messages)).toContain(`data:image/png;base64,${image.bytes.toString('base64')}`);
  });

  it('rejects image-unclassified text models instead of inferring vision from protocol or model name', async () => {
    await apiConfig({ [model]: { text: true } });
    const config = await loadLanguageModelConfig();
    expect(config.bindings[selection]).toBeDefined();
    expect(config.bindings[selection].supportsImages).toBeUndefined();
    await rejectBeforeFee();
  });

  it('preserves explicit per-model false even when the group marker declares multimodal:true', async () => {
    await apiConfig({ __group: { multimodal: true }, [model]: { text: true, multimodal: false } });
    await rejectBeforeFee();
    expect((await loadLanguageModelConfig()).bindings[selection].supportsImages).toBe(false);
  });

  it('preserves explicit per-model true even when the group marker declares multimodal:false', async () => {
    await apiConfig({ __group: { text: true, multimodal: false }, [model]: { text: true, multimodal: true } });
    expect((await loadLanguageModelConfig()).bindings[selection].supportsImages).toBe(true);
    expect(await createDefaultPlanningAdapter().catalog()).toHaveLength(1);
  });

  it.each([
    { name: 'group-only marker', capabilities: { __group: { multimodal: true } } },
    { name: 'group marker plus a text-only model declaration', capabilities: { __group: { multimodal: true }, [model]: { text: true } } },
  ])('does not inherit image support from a $name', async ({ capabilities }) => {
    await apiConfig(capabilities);
    const config = await loadLanguageModelConfig();
    expect(config.models).toContain(selection);
    expect(selectLanguageModel(config, model)).toBe(selection);
    expect(config.bindings[selection].supportsImages).toBeUndefined();
    await rejectBeforeFee();
  });

  it('leaves group-classified language models image-unclassified when only text is declared', async () => {
    await apiConfig({ __group: { text: true } });
    expect((await loadLanguageModelConfig()).models).toContain(selection);
    await rejectBeforeFee();
    expect((await loadLanguageModelConfig()).bindings[selection].supportsImages).toBeUndefined();
  });

  it.each([
    { name: 'string', multimodal: 'true' }, { name: 'number', multimodal: 1 },
    { name: 'null', multimodal: null }, { name: 'object', multimodal: {} }, { name: 'array', multimodal: [] },
  ])('does not coerce invalid per-model image declarations or replace them with the group default: $name', async ({ multimodal }) => {
    await apiConfig({ __group: { multimodal: true }, [model]: { text: true, multimodal } });
    await rejectBeforeFee();
    expect((await loadLanguageModelConfig()).bindings[selection].supportsImages).toBeUndefined();
  });

  it('does not advertise inactive explicitly image-capable providers', async () => {
    const row = await apiConfig({ [model]: { text: true, multimodal: true } });
    await prisma.apiConfig.update({ where: { id: row.id }, data: { isActive: false } });
    await rejectBeforeFee();
  });

  it('requires preparation to recheck capability changed after a catalog lookup', async () => {
    const row = await apiConfig({ [model]: { text: true, multimodal: true } });
    const adapter = createDefaultPlanningAdapter();
    expect(await adapter.catalog()).toHaveLength(1);
    await prisma.apiConfig.update({ where: { id: row.id }, data: { capabilities: JSON.stringify({ [model]: { text: true, multimodal: false } }) } });
    await expect(adapter.prepare(selection)).rejects.toMatchObject({ statusCode: 400 });
    expect(requestLanguageChat).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'explicit false', declaration: { text: true, multimodal: false } },
    { name: 'removed classification', declaration: { text: true } },
  ])('rejects a queued true → $name capability change using the real configuration re-read', async ({ declaration }) => {
    const row = await apiConfig({ [model]: { text: true, multimodal: true } });
    let release!: () => void;
    vi.mocked(withAiConcurrencyLimit).mockImplementation(<T>(work: () => Promise<T>) => new Promise<T>((resolve, reject) => {
      release = () => { void work().then(resolve, reject); };
    }));
    const prepared = await createDefaultPlanningAdapter().prepare(selection);
    let hookCalls = 0;
    const pending = prepared.execute(snapshot(), [image], async () => { hookCalls += 1; });
    expect(requestLanguageChat).not.toHaveBeenCalled();
    expect(hookCalls).toBe(0);
    await prisma.apiConfig.update({ where: { id: row.id }, data: { capabilities: JSON.stringify({ __group: { multimodal: true }, [model]: declaration }) } });
    release();
    const error: unknown = await pending.then(() => undefined, cause => cause);
    expect({ requests: vi.mocked(requestLanguageChat).mock.calls.length, hookCalls }).toEqual({ requests: 0, hookCalls: 0 });
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ statusCode: 502 });
    expect(JSON.stringify(error)).not.toContain(key);
    expect(JSON.stringify(error)).not.toContain(baseUrl);
    expect(await createDefaultPlanningAdapter().catalog()).toEqual([]);
  });
});

describe('real legacy configuration classification without changing language selection', () => {
  it.each([
    { name: 'canonical', textKeys: TEXT_MODEL_KEYS, visionKeys: MULTIMODAL_MODEL_KEYS },
    { name: 'deprecated split', textKeys: TEXT_LANGUAGE_MODEL_KEYS, visionKeys: VISION_LANGUAGE_MODEL_KEYS },
  ])('admits explicitly configured $name vision models but not text models', async ({ textKeys, visionKeys }) => {
    await siteModel(textKeys, 'fixture-vision-looking-text');
    await siteModel(visionKeys, 'fixture-explicit-vision');
    const config = await loadLanguageModelConfig();
    const textSelection = 'legacy-text::fixture-vision-looking-text';
    const visionSelection = 'legacy-multimodal::fixture-explicit-vision';
    expect(config.models).toEqual(expect.arrayContaining([textSelection, visionSelection]));
    expect(config.bindings[textSelection].supportsImages).toBe(false);
    expect(config.bindings[visionSelection].supportsImages).toBe(true);
    expect(selectLanguageModel(config, 'fixture-vision-looking-text')).toBe(textSelection);
    expect(resolveLanguageModel(config, textSelection)).toMatchObject({ model: 'fixture-vision-looking-text', apiKey: key });
    expect((await createDefaultPlanningAdapter().catalog()).map(entry => entry.selection)).toEqual([visionSelection]);
    await expect(createDefaultPlanningAdapter().prepare(textSelection)).rejects.toMatchObject({ statusCode: 400 });
    expect(requestLanguageChat).not.toHaveBeenCalled();
  });

  it('does not infer vision capability from an unclassified historical shared model', async () => {
    await siteModel({ apiKey: 'doubao_api_key', baseUrl: 'doubao_base_url', model: 'doubao_model' }, 'fixture-vision-looking-text');
    await rejectBeforeFee('legacy-text::fixture-vision-looking-text');
  });

  it('keeps synced-unclassified bindings usable by existing consumers but rejects them for planning', async () => {
    const synced = 'fixture-synced-vision-looking-model';
    await prisma.siteConfig.createMany({ data: [
      { key: SUB2API_MODEL_SYNC_KEYS.baseUrl, value: 'https://sync-fixture.invalid' },
      { key: SUB2API_MODEL_SYNC_KEYS.bindings, value: encryptSiteConfigSecret(JSON.stringify({ [synced]: key }), SUB2API_MODEL_SYNC_KEYS.bindings) },
    ] });
    const selected = `legacy-sub2api::${synced}`;
    const config = await loadLanguageModelConfig();
    expect(config.bindings[selected]).toBeDefined();
    expect(config.bindings[selected].supportsImages).toBeUndefined();
    expect(selectLanguageModel(config, synced)).toBe(selected);
    expect(resolveLanguageModel(config, selected)).toMatchObject({ model: synced, apiKey: key });
    await rejectBeforeFee(selected);
  });
});
