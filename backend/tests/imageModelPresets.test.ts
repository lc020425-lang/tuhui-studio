import type * as ActualEnvironment from '../src/config/environment';
import type * as ActualSiteConfigSecret from '../src/utils/siteConfigSecret';
import type * as ActualModelRouting from '../src/services/modelRouting';
import type { Router } from 'express';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import ts from 'typescript';

const mocks = vi.hoisted(() => ({
  listModels: vi.fn(), builtInCaps: vi.fn(), catalog: vi.fn(), routingSettings: vi.fn(),
  db: {
    admin: { findUnique: vi.fn() },
    apiConfig: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
    siteConfig: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock('../src/utils/prisma', () => ({ prisma: mocks.db }));
vi.mock('../src/config/environment', async original => ({
  ...await original<typeof ActualEnvironment>(), getJwtSecret: () => 'provider-key-test-secret',
}));
vi.mock('../src/utils/apiKeyCrypto', () => ({
  encryptApiKey: (value: string) => `enc:${value}`, decryptApiKey: (value: string) => value.replace(/^enc:/, ''),
  maskApiKey: () => 'masked', decryptProxyUrl: () => '', encryptProxyUrl: () => '',
}));
vi.mock('../src/utils/siteConfigSecret', async importOriginal => ({
  ...await importOriginal<typeof ActualSiteConfigSecret>(),
  decryptSiteConfigSecret: (value: string) => value,
}));
vi.mock('../src/services/languageClient', () => ({ normalizeLanguageApiProtocol: (value: string) => value }));
vi.mock('../src/services/languageModelConfig', () => ({ loadLanguageModelConfig: vi.fn() }));
vi.mock('../src/services/modelRouting', async original => ({ ...await original<typeof ActualModelRouting>(), logicalCatalog: mocks.catalog, loadModelRoutingSettings: mocks.routingSettings, syncLogicalModelsSafely: vi.fn() }));
vi.mock('../src/services/sub2apiModelSync', () => ({ syncSub2ApiModels: vi.fn() }));
vi.mock('../src/services/aiProviders', async () => {
  const custom = await import('../src/services/aiProviders/customOpenAICompatible');
  return {
    ...custom,
    supportedProviderNames: ['openai', 'grok', 'gemini', 'doubao', 'aicat'],
    normalizeProviderName: (value: string) => value.trim().toLowerCase(),
    isSupportedProvider: (value: string) => ['openai', 'grok', 'gemini', 'doubao', 'aicat'].includes(value),
    resolveProviderApiKey: (_provider: string, key: string) => key,
    getProvider: () => ({ listModels: mocks.listModels, getModelCapabilities: mocks.builtInCaps }),
  };
});

import { configRouter } from '../src/routes/config';
import { CustomOpenAICompatibleProvider } from '../src/services/aiProviders/customOpenAICompatible';
import { SUB2API_MODEL_SYNC_KEYS } from '../src/utils/siteConfigSecret';
import {
  imageAspectRatios, imageModelPresetsKey, imageOutputOptions, loadImageModelPresets, modelQualityCapability,
  IMAGE_SCALE_SIZES, inferImageQuality, inferImageScale, isCustomImageAspectRatio, resolveCustomImageModelPreset, resolveImageModelPreset, resolveUserImageModelPreset, validateImageModelPresets,
  validateUserImageOutputChoices,
} from '../src/services/imageModelPresets';
import type { ImageModelPresets } from '../src/services/imageModelPresets';

type Row = Record<string, unknown>;
let state: { apiConfig: Row[]; siteConfig: Row[] };
let events: string[];
let failWrite: string | undefined;
const model = 'same-image-model';
const square = { sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'high', strength: 0.6 };
const landscape = { sizes: { '16:9': { width: 2048, height: 1152 } }, quality: 'low' };
const customBody = (imagePresets?: unknown, models = [model]) => ({
  displayName: 'Preset test provider', apiKey: 'fixture-key', isActive: true,
  models, baseUrl: 'https://provider.invalid/v1', apiProtocol: 'openai-images',
  capabilities: Object.fromEntries(models.map(name => [name, { textToImage: true, imageToImage: true, strength: true }])),
  ...(imagePresets === undefined ? {} : { imagePresets }),
});
const builtInBody = (imagePresets?: unknown, models = [model]) => ({
  apiKey: 'fixture-key', isActive: true, models,
  ...(imagePresets === undefined ? {} : { imagePresets }),
});

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return value.some((entry: Row) => matches(row, entry));
    if (value && typeof value === 'object') {
      if ('in' in value) return value.in.includes(row[key]);
      if ('startsWith' in value) return row[key]?.startsWith(value.startsWith);
    }
    return row[key] === value;
  });
}

function operation(table: keyof typeof state, method: string, args: Row = {}) {
  const rows = state[table];
  const row = rows.find(item => matches(item, args.where));
  if (method === 'findUnique') return row ? structuredClone(row) : null;
  if (method === 'findMany') return structuredClone(rows.filter(item => matches(item, args.where)));
  events.push(`${table}.${method}`);
  if (failWrite === `${table}.${method}`) throw new Error('Injected preset persistence failure');
  if (method === 'deleteMany') {
    state[table] = rows.filter(item => !matches(item, args.where));
    return { count: rows.length - state[table].length };
  }
  if (method === 'delete') {
    state[table] = rows.filter(item => item !== row);
    return row;
  }
  if (method === 'update' || (method === 'upsert' && row)) return Object.assign(row!, args.update ?? args.data);
  const created = { id: `fixture-${rows.length}`, displayName: null, capabilities: null, baseUrl: null, proxyUrl: null, ...args.create, ...args.data };
  rows.push(created);
  return created;
}

// Exercise the real router and validators without opening a socket or using a DB.
const adminToken = jwt.sign({ adminId: 'fixture-admin', tokenVersion: 1 }, 'provider-key-test-secret');
function dispatch(router: Router, method: string, url: string, body: Row = {}, token: string | null = adminToken): Promise<{ status: number; body: Record<string, unknown>; headers: Record<string, string> }> {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, body, query: {}, params: {}, headers: token ? { authorization: `Bearer ${token}` } : {} };
    const headers: Record<string, string> = {};
    const res = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; return this; },
      json(value: unknown) { resolve({ status: this.statusCode, body: value as Record<string, unknown>, headers }); return this; },
    };
    (router as unknown as { handle: (r: unknown, s: unknown, next: (err?: Error & { statusCode?: number }) => void) => void }).handle(req, res, (error) => {
      if (error) res.status(error.statusCode || 500).json({ error: error.message });
      else reject(new Error(`No route for ${method} ${url}`));
    });
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.db.admin.findUnique.mockResolvedValue({ id: 'fixture-admin', tokenVersion: 1 });
  mocks.builtInCaps.mockReturnValue({ textToImage: true, imageToImage: true, strength: false, maskEditing: true });
  mocks.catalog.mockResolvedValue([]);
  mocks.routingSettings.mockResolvedValue({ catalogMode: 'mixed' });
  state = { apiConfig: [], siteConfig: [] };
  events = []; failWrite = undefined;
  for (const table of ['apiConfig', 'siteConfig'] as const) {
    for (const [method, mock] of Object.entries(mocks.db[table])) {
      mock.mockImplementation(async (args: Row) => operation(table, method, args));
    }
  }
  mocks.db.$transaction.mockImplementation(async (action: (tx: typeof mocks.db) => Promise<unknown>) => {
    const before = structuredClone(state);
    events.push('begin');
    try { const result = await action(mocks.db); events.push('commit'); return result; }
    catch (error) { state = before; events.push('rollback'); throw error; }
  });
});

describe('provider-specific image preset admin persistence', () => {
  it('isolates two providers using the same model and exposes tuning only in the admin catalog', async () => {
    const first = await dispatch(configRouter, 'POST', '/admin/custom', customBody({ [model]: square }));
    const second = await dispatch(configRouter, 'POST', '/admin/custom', customBody({ [model]: landscape }));
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.body.provider).not.toBe(second.body.provider);
    expect(await loadImageModelPresets(first.body.provider, [model])).toEqual({ [model]: square });
    expect(await loadImageModelPresets(second.body.provider, [model])).toEqual({ [model]: landscape });
    expect(state.siteConfig.map(row => row.key)).toEqual([
      imageModelPresetsKey(first.body.provider), imageModelPresetsKey(second.body.provider),
    ]);
    const admin = await dispatch(configRouter, 'GET', '/admin/all');
    expect(admin.status).toBe(200);
    expect(admin.body.map((provider: Row) => provider.imagePresets)).toEqual([{ [model]: square }, { [model]: landscape }]);
    expect(admin.body[0].capabilities[model]).not.toHaveProperty('sizes');
    expect(admin.body[0].capabilities[model].strength).toBe(true);
    for (const path of ['/providers', '/providers/image']) {
      const catalog = await dispatch(configRouter, 'GET', path);
      expect(catalog.status).toBe(200);
      expect(catalog.body.map((provider: Row) => provider.aspectRatios)).toEqual([{ [model]: ['1:1'] }, { [model]: ['16:9'] }]);
      const publicJson = JSON.stringify(catalog.body);
      for (const field of ['imagePresets', 'width', 'height', 'quality', '0.6']) expect(publicJson).not.toContain(field);
    }
  });

  it('publishes only the allowed option lists and keeps providers with the same model isolated', async () => {
    const enabled = { ...square, resolution: '1k', resolutions: ['1k', '2k'], qualities: ['low', 'high'] };
    const first = await dispatch(configRouter, 'POST', '/admin/custom', customBody({ [model]: enabled }));
    const second = await dispatch(configRouter, 'POST', '/admin/custom', customBody({ [model]: landscape }));
    expect(first.status).toBe(201); expect(second.status).toBe(201);
    const catalog = await dispatch(configRouter, 'GET', '/providers/image');
    const one = catalog.body.find((item: Row) => item.provider === first.body.provider);
    const two = catalog.body.find((item: Row) => item.provider === second.body.provider);
    expect(one.imageOptions[model]).toEqual({ resolutions: ['1k', '2k'], qualities: ['low', 'high'] });
    expect(two.imageOptions[model]).toEqual({ resolutions: [], qualities: [] });
    expect(JSON.stringify(catalog.body)).not.toContain('fixture-key');
    expect(await loadImageModelPresets(first.body.provider)).toMatchObject({ [model]: enabled });
  });

  it.each(['built-in', 'custom'])('preserves omitted presets, prunes removed models and permits an explicit clear: %s', async kind => {
    const presets = { [model]: square, removed: landscape };
    const created = kind === 'custom'
      ? await dispatch(configRouter, 'POST', '/admin/custom', customBody(presets, [model, 'removed']))
      : await dispatch(configRouter, 'PUT', '/admin/openai', builtInBody(presets, [model, 'removed']));
    expect(created.status).toBe(kind === 'custom' ? 201 : 200);
    const provider = created.body.provider;
    const path = kind === 'custom' ? `/admin/custom/${provider}` : '/admin/openai';
    const body = kind === 'custom' ? customBody : builtInBody;
    expect((await dispatch(configRouter, 'PUT', path, body())).status).toBe(200);
    expect(await loadImageModelPresets(provider, [model])).toEqual({ [model]: square });
    expect((await dispatch(configRouter, 'PUT', path, body({ [model]: landscape }))).status).toBe(200);
    expect(await loadImageModelPresets(provider, [model])).toEqual({ [model]: landscape });
    expect((await dispatch(configRouter, 'PUT', path, body({}))).status).toBe(200);
    expect(await loadImageModelPresets(provider, [model])).toEqual({});
    expect(state.siteConfig).toHaveLength(0);
  });

  it.each(['built-in', 'custom'])('deletes the provider preset without touching other SiteConfig entries: %s', async kind => {
    const created = kind === 'custom'
      ? await dispatch(configRouter, 'POST', '/admin/custom', customBody({ [model]: square }))
      : await dispatch(configRouter, 'PUT', '/admin/openai', builtInBody({ [model]: square }));
    const provider = created.body.provider;
    state.siteConfig.push({ key: 'site_name', value: 'Keep me' });
    const path = kind === 'custom' ? `/admin/custom/${provider}` : '/admin/openai';
    expect((await dispatch(configRouter, 'DELETE', path)).status).toBe(200);
    expect(state.apiConfig).toHaveLength(0);
    expect(state.siteConfig).toEqual([{ key: 'site_name', value: 'Keep me' }]);
  });

  it.each(['built-in', 'custom-create', 'custom-update'])('rolls back apiConfig when preset persistence fails: %s', async kind => {
    let provider = 'openai';
    if (kind === 'custom-update') {
      provider = (await dispatch(configRouter, 'POST', '/admin/custom', customBody({ [model]: square }))).body.provider;
    }
    const before = structuredClone(state);
    failWrite = 'siteConfig.upsert';
    const response = kind === 'built-in'
      ? await dispatch(configRouter, 'PUT', '/admin/openai', builtInBody({ [model]: landscape }))
      : await dispatch(configRouter, kind === 'custom-create' ? 'POST' : 'PUT', kind === 'custom-create' ? '/admin/custom' : `/admin/custom/${provider}`, customBody({ [model]: landscape }));
    expect(response.status).toBe(500);
    expect(state).toEqual(before);
    expect(events[events.length - 1]).toBe('rollback');
  });

  it('prunes removed models atomically when reimporting an existing Sub2API provider', async () => {
    const bindingId = 'a'.repeat(24);
    state.siteConfig.push(
      { key: SUB2API_MODEL_SYNC_KEYS.baseUrl, value: 'https://provider.invalid' },
      { key: SUB2API_MODEL_SYNC_KEYS.catalog, value: JSON.stringify([{ id: bindingId, keyName: 'fixture', model, apiKey: 'fixture-key' }]) },
    );
    const body = { bindingId, group: 'image', apiProtocol: 'openai-images' };
    const first = await dispatch(configRouter, 'POST', '/admin/sub2api/import', body);
    expect(first.status).toBe(200);
    const provider = first.body.provider;
    await dispatch(configRouter, 'PUT', `/admin/custom/${provider}`, customBody({ [model]: square, removed: landscape }, [model, 'removed']));
    expect((await dispatch(configRouter, 'POST', '/admin/sub2api/import', body)).status).toBe(200);
    expect(await loadImageModelPresets(provider, [model])).toEqual({ [model]: square });
    const before = structuredClone(state);
    failWrite = 'siteConfig.upsert';
    expect((await dispatch(configRouter, 'POST', '/admin/sub2api/import', body)).status).toBe(500);
    expect(state).toEqual(before);
  });

  it('returns default ratios for unconfigured models and enforces square-only for DALL-E 2 on built-in and custom channels', async () => {
    expect((await dispatch(configRouter, 'PUT', '/admin/openai', builtInBody(undefined, ['dall-e-2', 'gpt-image-1']))).status).toBe(200);
    expect((await dispatch(configRouter, 'GET', '/providers/image')).body[0].aspectRatios).toEqual({
      'dall-e-2': ['1:1'], 'gpt-image-1': ['1:1', '4:5', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9'],
    });
    expect(imageAspectRatios('custom-any', 'dall-e-2', {})).toEqual(['1:1']);
    expect(imageAspectRatios('custom-any', 'openai/dall-e-2', {})).toEqual(['1:1']);
    expect(imageAspectRatios('custom-any', 'gpt-image-2.6', {})).toEqual(['1:1', '4:5', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9']);
  });

  it('isolates a single provider with orphaned or corrupted image presets so healthy image, video, and admin catalogs still load', async () => {
    const healthy = await dispatch(configRouter, 'POST', '/admin/custom', customBody({ [model]: square }));
    const gemini = await dispatch(configRouter, 'POST', '/admin/custom', customBody({ 'gemini-3.1-flash-image': landscape }, ['gemini-3.1-flash-image']));
    const broken = await dispatch(configRouter, 'POST', '/admin/custom', customBody({ [model]: square }));
    const video = await dispatch(configRouter, 'POST', '/admin/custom', {
      ...customBody(undefined, ['gemini-omni-1.1-flash']),
      apiProtocol: 'gemini-video',
      capabilities: { 'gemini-omni-1.1-flash': { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true } },
    });
    expect([healthy.status, gemini.status, broken.status, video.status]).toEqual([201, 201, 201, 201]);

    // Inject DB drift: stale preview key on gemini + corrupt JSON on broken
    const geminiRow = state.siteConfig.find(row => row.key === imageModelPresetsKey(gemini.body.provider))!;
    geminiRow.value = JSON.stringify({
      'gemini-3.1-flash-image': landscape,
      'gemini-3.1-flash-image-preview': square,
    });
    const brokenRow = state.siteConfig.find(row => row.key === imageModelPresetsKey(broken.body.provider))!;
    brokenRow.value = '{broken-json';

    const allProviders = await dispatch(configRouter, 'GET', '/providers', {}, null);
    expect(allProviders.status).toBe(200);
    expect(allProviders.body).toHaveLength(4);
    expect(allProviders.body.find((p: Row) => p.provider === healthy.body.provider)?.aspectRatios).toEqual({ [model]: ['1:1'] });
    // Surviving configured model preset on drifted provider is salvaged
    expect(allProviders.body.find((p: Row) => p.provider === gemini.body.provider)?.aspectRatios).toEqual({ 'gemini-3.1-flash-image': ['16:9'] });
    // Corrupt JSON provider degrades gracefully to default ratios instead of 500
    expect(allProviders.body.find((p: Row) => p.provider === broken.body.provider)?.aspectRatios?.[model]).toContain('1:1');

    const videoCatalog = await dispatch(configRouter, 'GET', '/providers/video', {}, null);
    expect(videoCatalog.status).toBe(200);
    expect(videoCatalog.body.map((p: Row) => p.provider)).toEqual([video.body.provider]);

    const adminCatalog = await dispatch(configRouter, 'GET', '/admin/all');
    expect(adminCatalog.status).toBe(200);
    expect(adminCatalog.body.find((p: Row) => p.provider === gemini.body.provider)?.presetWarning).toContain('gemini-3.1-flash-image-preview');
    expect(adminCatalog.body.find((p: Row) => p.provider === broken.body.provider)?.presetWarning).toContain('JSON');
    expect(adminCatalog.body.find((p: Row) => p.provider === healthy.body.provider)?.presetWarning).toBeUndefined();
  });
});

const invalidPresets: Array<[string, unknown]> = [
  ['null', null], ['array', []], ['unknown model', { unknown: square }],
  ['empty ratios', { [model]: { ...square, sizes: {} } }],
  ['unknown ratio', { [model]: { ...square, sizes: { '21:9': { width: 2016, height: 864 } } } }],
  ['unknown tuning', { [model]: { ...square, seed: 42 } }],
  ['unknown dimension field', { [model]: { ...square, sizes: { '1:1': { width: 1024, height: 1024, pixels: 12 } } } }],
  ['missing quality', { [model]: { sizes: square.sizes } }],
  ['bad quality', { [model]: { ...square, quality: 'ultra' } }],
  ...[255, 4097, 1024.5, '1024', null].map(value => [`bad width ${value}`, { [model]: { ...square, sizes: { '1:1': { width: value, height: 1024 } } } }] as [string, unknown]),
  ['missing height', { [model]: { ...square, sizes: { '1:1': { width: 1024 } } } }],
  ...[0, 1.01, '0.6', null].map(value => [`bad strength ${value}`, { [model]: { ...square, strength: value } }] as [string, unknown]),
];

describe('image preset validation', () => {
  it.each(invalidPresets)('rejects %s on admin writes and stored reads', async (_label, value) => {
    expect(() => validateImageModelPresets(value, [model])).toThrow();
    const before = structuredClone(state);
    expect((await dispatch(configRouter, 'PUT', '/admin/openai', builtInBody(value))).status).toBe(400);
    expect((await dispatch(configRouter, 'POST', '/admin/custom', customBody(value))).status).toBe(400);
    expect(state).toEqual(before);
    state.siteConfig.push({ key: imageModelPresetsKey('openai'), value: JSON.stringify(value) });
    await expect(loadImageModelPresets('openai', [model])).rejects.toMatchObject({ statusCode: 500 });
  });

  it('rejects invalid custom updates without changing either stored record', async () => {
    const created = await dispatch(configRouter, 'POST', '/admin/custom', customBody({ [model]: square }));
    const before = structuredClone(state);
    expect((await dispatch(configRouter, 'PUT', `/admin/custom/${created.body.provider}`, customBody({ unknown: square }))).status).toBe(400);
    expect(state).toEqual(before);
  });

  it('fails closed for unreadable stored JSON and accepts boundary dimensions/strength', async () => {
    state.siteConfig.push({ key: imageModelPresetsKey('openai'), value: '{broken' });
    await expect(loadImageModelPresets('openai')).rejects.toMatchObject({ statusCode: 500 });
    for (const [strength, sizes] of [
      [0.01, { '1:1': { width: 256, height: 256 } }],
      [1, { '1:1': { width: 4096, height: 4096 }, '16:9': { width: 1792, height: 1024 } }],
    ] as const) {
      const preset = { [model]: { sizes, quality: 'hd', strength } };
      expect(validateImageModelPresets(preset, [model])).toEqual(preset);
    }
    // Reject inverted orientation, square-for-16:9, or >5% aspect distortion
    expect(() => validateImageModelPresets({ [model]: { sizes: { '9:16': { width: 1792, height: 1024 } }, quality: 'hd' } }, [model])).toThrow(/orientation/);
    expect(() => validateImageModelPresets({ [model]: { sizes: { '16:9': { width: 1024, height: 1024 } }, quality: 'hd' } }, [model])).toThrow(/orientation/);
    expect(() => validateImageModelPresets({ [model]: { sizes: { '16:9': { width: 1024, height: 768 } }, quality: 'hd' } }, [model])).toThrow(/deviate/);
  });

  it('rejects disabled ratios and resolves fallback sizes without claiming exact vendor output ratios', () => {
    const presets = validateImageModelPresets({ [model]: square }, [model]);
    expect(() => resolveImageModelPreset('openai', model, '16:9', presets)).toThrow(/not enabled/);
    expect(resolveImageModelPreset('openai', model, '1:1', presets)).toMatchObject({ width: 1024, height: 1024, quality: 'high', strength: 0.6 });
    expect(resolveImageModelPreset('openai', model, '16:9', {})).toMatchObject({ width: 1536, height: 864, quality: 'medium' });
    expect(resolveImageModelPreset('openai', model, '9:16', {})).toMatchObject({ width: 864, height: 1536, quality: 'medium' });
  });

  it('preserves admin custom sizes unless resolution is explicitly overridden, enforces custom Grok 4k cap and customAspectRatio bounds', async () => {
    const customSized = validateImageModelPresets({
      [model]: {
        sizes: { '1:1': { width: 1200, height: 1200 } },
        resolution: '1k',
        resolutions: ['1k', '2k'],
        quality: 'medium',
      },
    }, [model]);
    expect(resolveUserImageModelPreset('custom-a', model, '1:1', undefined, customSized, {})).toMatchObject({ width: 1200, height: 1200 });
    expect(resolveUserImageModelPreset('custom-a', model, '1:1', undefined, customSized, { resolution: '1k' })).toMatchObject({ width: 1200, height: 1200 });
    expect(resolveUserImageModelPreset('custom-a', model, '1:1', undefined, customSized, { resolution: '2k' })).toMatchObject({ width: 2048, height: 2048 });

    // customAspectRatio enforces dall-e-2 square lock and disabled standard ratios, and uses 1:1 area budget at 1k
    expect(() => resolveUserImageModelPreset('custom-a', 'dall-e-2', undefined, '21:9', {}, {})).toThrow(/not enabled/);
    expect(() => resolveUserImageModelPreset('custom-a', model, undefined, '32:18', customSized, {})).toThrow(/not enabled/);
    const full1k = validateImageModelPresets({
      'gpt-image-2': { sizes: IMAGE_SCALE_SIZES['1k'], resolution: '1k', resolutions: ['1k', '2k'], quality: 'medium' },
    }, ['gpt-image-2']);
    expect(resolveUserImageModelPreset('custom-a', 'gpt-image-2', undefined, '1:1', full1k, {})).toMatchObject({ width: 1024, height: 1024 });
    expect(resolveUserImageModelPreset('custom-a', 'gpt-image-2', undefined, '1:1', full1k, { resolution: '1k' })).toMatchObject({ width: 1024, height: 1024 });

    // Custom Grok cannot advertise, save, or resolve 4k
    const grokStale: ImageModelPresets = {
      'grok-imagine-image-quality': { sizes: IMAGE_SCALE_SIZES['1k'], resolution: '1k', resolutions: ['1k', '2k', '4k'], quality: 'medium' },
    };
    expect(imageOutputOptions('grok-imagine-image-quality', grokStale).resolutions).toEqual(['1k', '2k']);
    expect(() => resolveUserImageModelPreset('custom-grok', 'grok-imagine-image-quality', '1:1', undefined, grokStale, { resolution: '4k' })).toThrow(/4K/);
    const saveRes = await dispatch(configRouter, 'POST', '/admin/custom', customBody(grokStale, ['grok-imagine-image-quality']));
    expect(saveRes.status).toBe(400);
  });

  it('uses a named 2K or 4K tier and configured quality when the admin preset is absent', () => {
    expect(inferImageScale('gpt-image-2')).toBe('1k');
    expect(inferImageScale('flux-2k')).toBe('2k');
    expect(inferImageScale('imagen-4k-high')).toBe('4k');
    expect(inferImageQuality('vendor-2k-low')).toBe('low');
    expect(resolveImageModelPreset('custom', 'flux-2k', '1:1', {})).toMatchObject({ width: 2048, height: 2048, quality: 'medium' });
    expect(resolveImageModelPreset('custom', 'vendor-2k-low', '3:4', {})).toMatchObject({ width: 1536, height: 2048, quality: 'low' });
    expect(resolveImageModelPreset('custom', 'vendor-4k-high', '1:1', {})).toMatchObject({ width: 2880, height: 2880, quality: 'high' });
    expect(resolveImageModelPreset('custom', 'vendor-4k-high', '16:9', {})).toEqual({
      ...IMAGE_SCALE_SIZES['4k']['16:9'], quality: 'high', strength: undefined,
    });
    const configured = validateImageModelPresets({
      'gpt-image-2': { quality: 'high', sizes: IMAGE_SCALE_SIZES['2k'] },
    }, ['gpt-image-2']);
    expect(resolveImageModelPreset('custom', 'gpt-image-2', '1:1', configured)).toMatchObject({ width: 2048, height: 2048, quality: 'high' });
  });

  it('derives custom ratio dimensions from model resolution and admin tuning without expanding preset whitelist keys', () => {
    expect(resolveCustomImageModelPreset('gpt-image-2', '21:9', {})).toEqual({ width: 1568, height: 672, quality: 'medium', strength: undefined });
    expect(resolveCustomImageModelPreset('vendor-2k-low', '21:9', {})).toEqual({ width: 3136, height: 1344, quality: 'low', strength: undefined });
    const presets = validateImageModelPresets({ [model]: square }, [model]);
    expect(resolveCustomImageModelPreset(model, '21:9', presets)).toEqual({ width: 1568, height: 672, quality: 'high', strength: 0.6 });
    expect(imageAspectRatios('custom', model, presets)).toEqual(['1:1']);
    expect(() => resolveImageModelPreset('custom', model, '21:9', presets)).toThrow();
    expect(() => resolveCustomImageModelPreset(model, '4:1', presets)).toThrow();
  });

  it('accepts integer component boundaries and keeps custom dimensions aligned and within size and pixel limits', () => {
    for (const ratio of ['1:3', '3:1', '1000:334', '334:1000', '1000:1000', '0003:0001', '5:4', '21:9']) {
      expect(isCustomImageAspectRatio(ratio)).toBe(true);
      for (const size of [256, 1024, 2048, 4096]) {
        const presets = validateImageModelPresets({ [model]: { ...square, sizes: { '1:1': { width: size, height: size } } } }, [model]);
        const { width, height } = resolveCustomImageModelPreset(model, ratio, presets);
        expect(width % 16).toBe(0);
        expect(height % 16).toBe(0);
        expect(width).toBeGreaterThanOrEqual(256);
        expect(height).toBeGreaterThanOrEqual(256);
        expect(width).toBeLessThanOrEqual(3840);
        expect(height).toBeLessThanOrEqual(3840);
        expect(width * height).toBeLessThanOrEqual(8294400);
        expect(width / height).toBeGreaterThanOrEqual(1 / 3);
        expect(width / height).toBeLessThanOrEqual(3);
        const [ratioWidth, ratioHeight] = ratio.split(':').map(Number);
        expect(Math.abs(Math.log((width / height) / (ratioWidth / ratioHeight)))).toBeLessThan(0.04);
      }
    }
    for (const ratio of ['3:1', '1:3']) {
      const dimensions = resolveCustomImageModelPreset(model, ratio, { [model]: landscape });
      expect(dimensions.width / dimensions.height).toBe(ratio === '3:1' ? 3 : 1 / 3);
    }
  });
});

describe('画质由模型能力决定，管理员只能收窄', () => {
  it('offers every supported quality when no administrator list is configured', () => {
    expect(imageOutputOptions('gpt-image-2.5', {})).toEqual({
      resolutions: [], qualities: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(imageOutputOptions('gpt-image-2.6', {})).toEqual({
      resolutions: [], qualities: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(imageOutputOptions('gpt-image-2.6-flare', {})).toEqual({
      resolutions: [], qualities: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(imageOutputOptions('gpt-image-2', {})).toEqual({
      resolutions: [], qualities: ['auto', 'low', 'medium', 'high'],
    });
    expect(imageOutputOptions('chatgpt-image-latest', {}).qualities).toEqual(['auto', 'low', 'medium', 'high']);
  });

  it('keeps unrelated vendors unconstrained instead of inheriting OpenAI tokens', () => {
    expect(modelQualityCapability('dall-e-3')).toBeNull();
    expect(modelQualityCapability('grok-imagine-image-quality')).toBeNull();
    expect(modelQualityCapability('doubao-seedream')).toBeNull();
    expect(imageOutputOptions('dall-e-3', {}).qualities).toEqual([]);
    // No capability means no narrowing, so historical choices keep working.
    expect(() => validateUserImageOutputChoices('dall-e-3', {}, { quality: 'hd' })).not.toThrow();
    expect(() => validateUserImageOutputChoices('grok-imagine-image-quality', {}, { quality: 'medium' })).not.toThrow();
  });

  it('lets the administrator narrow the list and rejects a quality outside it', () => {
    const presets = validateImageModelPresets({
      'gpt-image-2.5': { sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'low', qualities: ['low', 'high'] },
    }, ['gpt-image-2.5']);
    expect(imageOutputOptions('gpt-image-2.5', presets).qualities).toEqual(['low', 'high']);
    expect(() => validateUserImageOutputChoices('gpt-image-2.5', presets, { quality: 'low' })).not.toThrow();
    expect(() => validateUserImageOutputChoices('gpt-image-2.5', presets, { quality: 'high' })).not.toThrow();
    expect(() => validateUserImageOutputChoices('gpt-image-2.5', presets, { quality: 'medium' }))
      .toThrow('该模型的此画质未被启用（可用：low、high）');
    // xhigh is a real capability of 2.5 but the administrator did not enable it.
    expect(() => validateUserImageOutputChoices('gpt-image-2.5', presets, { quality: 'xhigh' }))
      .toThrow('该模型的此画质未被启用（可用：low、high）');
    // Legacy aliases count as the level they map to, so old clients keep working.
    expect(() => validateUserImageOutputChoices('gpt-image-2.5', presets, { quality: 'hd' })).not.toThrow();
  });

  it('never lets an administrator widen what the model supports', () => {
    // Publishing an impossible level is rejected when the preset is saved.
    expect(() => validateImageModelPresets({
      'gpt-image-2': { sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'high', qualities: ['high', 'xhigh'] },
    }, ['gpt-image-2'])).toThrow('模型 gpt-image-2 不支持画质 xhigh');
    // A stale stored config cannot widen the selectable list either.
    const presets: ImageModelPresets = {
      'gpt-image-2': { sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'high', qualities: ['high', 'xhigh'] },
    };
    expect(imageOutputOptions('gpt-image-2', presets).qualities).toEqual(['high']);
    expect(() => validateUserImageOutputChoices('gpt-image-2', presets, { quality: 'xhigh' }))
      .toThrow('模型 gpt-image-2 不支持画质 xhigh（可用：auto、low、medium、high）');
  });

  it('rejects an unsupported quality on an unconfigured gpt-image-2 and an unknown token', () => {
    expect(() => validateUserImageOutputChoices('gpt-image-2', {}, { quality: 'xhigh' }))
      .toThrow('模型 gpt-image-2 不支持画质 xhigh（可用：auto、low、medium、high）');
    expect(() => validateUserImageOutputChoices('gpt-image-2', {}, { quality: 'max' })).toThrow(/不支持画质 max/);
    expect(() => validateUserImageOutputChoices('gpt-image-2', {}, { quality: 'ultra' }))
      .toThrow('Unsupported image quality: ultra');
    expect(() => validateUserImageOutputChoices('gpt-image-2.5', {}, { quality: 'max' })).not.toThrow();
    // Legacy aliases keep working without an administrator list; the provider maps them.
    expect(() => validateUserImageOutputChoices('gpt-image-2', {}, { quality: 'hd' })).not.toThrow();
    expect(() => validateUserImageOutputChoices('gpt-image-2', {}, { quality: 'standard' })).not.toThrow();
  });

  it('falls back to the capability list when the administrator list cannot be intersected', () => {
    // A legacy list of only aliases still narrows to the levels they map to.
    const aliases = validateImageModelPresets({
      'gpt-image-2': { sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'hd', qualities: ['standard', 'hd'] },
    }, ['gpt-image-2']);
    expect(imageOutputOptions('gpt-image-2', aliases).qualities).toEqual(['medium', 'high']);
    // A stale config that only lists an impossible level falls back instead of going empty.
    const stale: ImageModelPresets = {
      'gpt-image-2': { sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'high', qualities: ['xhigh'] },
    };
    expect(imageOutputOptions('gpt-image-2', stale).qualities).toEqual(['auto', 'low', 'medium', 'high']);
  });

  it('keeps the resolution list semantics untouched', () => {
    expect(imageOutputOptions('gpt-image-2', {}).resolutions).toEqual([]);
    const presets = validateImageModelPresets({
      'gpt-image-2': { sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'high', resolutions: ['1k', '2k'] },
    }, ['gpt-image-2']);
    expect(imageOutputOptions('gpt-image-2', presets).resolutions).toEqual(['1k', '2k']);
  });
});

it('type-checks only preset/config/generation source files without emitting a build', () => {
  const files = [
    'services/imageModelPresets.ts', 'routes/config.ts', 'routes/generate.ts',
    'modules/config/router.ts', 'modules/config/validation.ts', 'modules/config/public.http.ts',
    'modules/config/sub2api.http.ts', 'modules/config/language.http.ts',
    'modules/config/providers.http.ts', 'modules/config/providerConfig.service.ts',
    'services/generation.ts', 'services/generationRunner.ts',
  ].map(file => path.resolve(__dirname, '../src', file));
  const configPath = path.resolve(__dirname, '../tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath));
  const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
  const diagnostics = files.flatMap(file => {
    const source = program.getSourceFile(file)!;
    return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
  });
  expect(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: file => file, getCurrentDirectory: () => path.dirname(configPath), getNewLine: () => '\n',
  })).toBe('');
});

describe('provider key preservation and explicit clearing', () => {
  async function savedProvider(kind: string) {
    if (kind === 'built-in') {
      await dispatch(configRouter, 'PUT', '/admin/openai', builtInBody());
      return { provider: 'openai', route: '/admin/openai', body: builtInBody() };
    }
    const body = customBody();
    const created = await dispatch(configRouter, 'POST', '/admin/custom', body);
    return { provider: created.body.provider, route: '/admin/custom/' + created.body.provider, body };
  }
  for (const kind of ['built-in', 'custom']) {
    it.each([['', false, 'enc:fixture-key'], ['masked', false, 'enc:fixture-key'], ['replacement-key', false, 'enc:replacement-key'], ['', true, 'enc:'], ['replacement-key', true, 'enc:']])(
      kind + ' preserves, replaces or explicitly clears its stored key (%s, %s)', async (apiKey, clearApiKey, expected) => {
        const saved = await savedProvider(kind);
        const response = await dispatch(configRouter, 'PUT', saved.route, { ...saved.body, apiKey, clearApiKey, isActive: !clearApiKey });
        expect(response.status).toBe(200);
        expect(state.apiConfig.find(row => row.provider === saved.provider)?.apiKey).toBe(expected);
      },
    );
    it(kind + ' 仅向管理员返回configured和hint且禁止缓存', async () => {
      const saved = await savedProvider(kind);
      const response = await dispatch(configRouter, 'GET', '/admin/all');
      expect(response.body.find((row: Row) => row.provider === saved.provider)).toMatchObject({ apiKey: '', apiKeyConfigured: true, apiKeyHint: 'masked' });
      expect(response.headers['cache-control']).toBe('no-store');
    });
    it(kind + ' tests its saved key when the submitted field is blank', async () => {
      const saved = await savedProvider(kind);
      const list = kind === 'built-in' ? mocks.listModels : vi.spyOn(CustomOpenAICompatibleProvider.prototype, 'listModels');
      list.mockResolvedValue([model]);
      try {
        const response = await dispatch(configRouter, 'POST', saved.route + '/test', { apiKey: '' });
        expect(response.status).toBe(200);
        expect(list).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'fixture-key' }));
      } finally { if (kind === 'custom') list.mockRestore(); }
    });
    it(kind + ' rejects malformed clear flags without writing', async () => {
      const saved = await savedProvider(kind);
      events = [];
      expect((await dispatch(configRouter, 'PUT', saved.route, { ...saved.body, clearApiKey: 'invalid' })).status).toBe(400);
      expect(events).toEqual([]);
    });
  }
  it.each(['', '   '])('拒绝创建没有平台密钥的启用 OpenAI Images 通道：%s', async apiKey => {
    const response = await dispatch(configRouter, 'POST', '/admin/custom', { ...customBody(), apiKey });
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('API key');
    expect(state.apiConfig).toEqual([]);
    expect(events).toEqual([]);
  });
  it('允许保存禁用且无密钥的 Images 通道，但必须配置平台密钥后才能启用', async () => {
    const body = { ...customBody(), apiKey: '', isActive: false };
    const created = await dispatch(configRouter, 'POST', '/admin/custom', body);
    expect(created.status).toBe(201);
    const route = `/admin/custom/${created.body.provider}`;
    const before = structuredClone(state);
    events = [];
    const rejected = await dispatch(configRouter, 'PUT', route, { ...body, isActive: true });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toContain('API key');
    expect(state).toEqual(before);
    expect(events).toEqual([]);
    const enabled = await dispatch(configRouter, 'PUT', route, { ...body, isActive: true, apiKey: 'configured-platform-key' });
    expect(enabled.status).toBe(200);
    expect(state.apiConfig[0]).toMatchObject({ isActive: true, apiKey: 'enc:configured-platform-key' });
  });
  it.each(['built-in', 'custom-images', 'custom-chat'])('启用 %s 通道不能清除平台密钥且保持启用', async kind => {
    const saved = await savedProvider(kind);
    const extra = kind === 'custom-chat' ? { apiProtocol: 'openai-chat' } : {};
    const before = structuredClone(state);
    events = [];
    const response = await dispatch(configRouter, 'PUT', saved.route, { ...saved.body, ...extra, apiKey: '', clearApiKey: true });
    expect(response.status).toBe(400);
    expect(state).toEqual(before);
    expect(events).toEqual([]);
    expect(state.apiConfig.find(row => row.provider === saved.provider)?.apiKey).toBe('enc:fixture-key');
  });
});

describe('provider key access', () => {
  it.each(['/admin/all', '/admin/language-providers'])('requires a current admin session for %s', async route => {
    const userToken = jwt.sign({ userId: 'fixture-user', tokenType: 'user', tokenVersion: 1 }, 'provider-key-test-secret');
    const staleAdminToken = jwt.sign({ adminId: 'fixture-admin', tokenVersion: 0 }, 'provider-key-test-secret');
    for (const token of [null, 'invalid-token', userToken, staleAdminToken]) {
      const response = await dispatch(configRouter, 'GET', route, {}, token);
      expect(response.status).toBe(401);
      expect(response.body).not.toHaveProperty('apiKey');
    }
    expect(mocks.db.apiConfig.findMany).not.toHaveBeenCalled();
  });
  it.each(['/providers', '/providers/image', '/providers/video'])('keeps saved credentials out of the public %s catalog', async route => {
    const video = route === '/providers/video';
    const created = await dispatch(configRouter, 'POST', '/admin/custom', video ? {
      ...customBody(), apiProtocol: 'grok-video',
      capabilities: { [model]: { textToImage: false, imageToImage: false, strength: false, textToVideo: true } },
    } : customBody());
    expect(created.status).toBe(201);
    const response = await dispatch(configRouter, 'GET', route, {}, null);
    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    for (const field of ['apiKey', 'apiKeyHint', 'apiKeyConfigured', 'proxyUrl']) expect(response.body[0]).not.toHaveProperty(field);
    expect(JSON.stringify(response.body)).not.toContain('fixture-key');
  });
});

describe('language channel key metadata', () => {
  it('uses the same blank-field and explicit-clear contract for language channels', async () => {
    const body = { ...customBody(), apiProtocol: 'openai-messages', capabilities: { [model]: { textToImage: false, imageToImage: false, strength: false, text: true } } };
    const created = await dispatch(configRouter, 'POST', '/admin/custom', body);
    expect(created.status).toBe(201);
    const route = '/admin/custom/' + created.body.provider;
    expect((await dispatch(configRouter, 'PUT', route, { ...body, apiKey: '' })).status).toBe(200);
    const before = await dispatch(configRouter, 'GET', '/admin/language-providers');
    expect(before.body.providers[0]).toMatchObject({ apiKey: '', apiKeyConfigured: true, apiKeyHint: 'masked' });
    expect(JSON.stringify(before.body)).not.toContain('fixture-key');
    expect(before.headers['cache-control']).toBe('no-store');
    expect((await dispatch(configRouter, 'PUT', route, { ...body, apiKey: '', clearApiKey: true, isActive: false })).status).toBe(200);
    const after = await dispatch(configRouter, 'GET', '/admin/language-providers');
    expect(after.body.providers[0]).toMatchObject({ apiKey: '', apiKeyConfigured: false, apiKeyHint: '' });
  });
});

describe('image editing capability configuration', () => {
  it.each([undefined, false, true])('preserves stored mask semantics (%s) in admin and public catalogs', async maskEditing => {
    const capability = { textToImage: true, imageToImage: true, strength: false, ...(maskEditing === undefined ? {} : { maskEditing }) };
    const created = await dispatch(configRouter, 'POST', '/admin/custom', { ...customBody(), capabilities: { [model]: capability } });
    expect(created.status).toBe(201);
    expect(JSON.parse(state.apiConfig[0].capabilities)[model]).toMatchObject(capability);
    if (maskEditing === undefined) expect(JSON.parse(state.apiConfig[0].capabilities)[model]).not.toHaveProperty('maskEditing');
    const catalog = await dispatch(configRouter, 'GET', '/providers/image');
    expect(catalog.body[0].capabilities[model]).toMatchObject({ imageToImage: true, maskEditing: maskEditing !== false });
    const admin = await dispatch(configRouter, 'GET', '/admin/all');
    expect(admin.body[0].capabilities[model]).toMatchObject(capability);
  });
  it('leaves three text-only custom models unavailable for reference and mask editing', async () => {
    const models = ['grok-a', 'grok-b', 'grok-c'];
    const capabilities = Object.fromEntries(models.map(name => [name, { textToImage: true, imageToImage: false, strength: false, maskEditing: false }]));
    expect((await dispatch(configRouter, 'POST', '/admin/custom', { ...customBody(undefined, models), capabilities })).status).toBe(201);
    const catalog = await dispatch(configRouter, 'GET', '/providers/image');
    for (const name of models) expect(catalog.body[0].capabilities[name]).toMatchObject({ imageToImage: false, maskEditing: false });
  });
  it.each(['doubao', 'gemini', 'aicat'])('does not infer built-in %s mask support from its stored protocol', async provider => {
    mocks.builtInCaps.mockReturnValue({ textToImage: true, imageToImage: true, strength: false, maskEditing: false });
    state.apiConfig.push({ provider, isActive: true, models: JSON.stringify([model]), capabilities: null, apiProtocol: 'openai-images' });
    const catalog = await dispatch(configRouter, 'GET', '/providers/image');
    expect(catalog.body[0].capabilities[model].maskEditing).toBe(false);
  });
  it.each([
    ['openai-images', false, false, true], ['openai-chat', true, false, true], ['gemini', true, false, true],
    ['openai-images', false, true, false], ['openai-images', true, false, 'yes'],
  ])('rejects invalid custom capability combinations (%s, %s, %s, %s) before writing', async (apiProtocol, imageToImage, strength, maskEditing) => {
    const response = await dispatch(configRouter, 'POST', '/admin/custom', { ...customBody(), apiProtocol, capabilities: { [model]: { textToImage: true, imageToImage, strength, maskEditing } } });
    expect(response.status).toBe(400);
    expect(events).toEqual([]);
  });
  it.each([false, true])('does not publish retired logical mask catalog entries (%s)', async enabled => {
    const flags = { textToImage: true, imageToImage: true, strength: false, maskEditing: enabled };
    mocks.catalog.mockResolvedValue([{ slug: 'logical-mask', name: '蒙版模型', description: '', flags, candidates: [{ provider: 'custom-mask-test', upstreamModel: model, apiProtocol: 'openai-images', flags }] }]);
    const response = await dispatch(configRouter, 'GET', '/providers/image');
    expect(response.status).toBe(200);
    expect(response.body.some((entry: { provider: string }) => entry.provider === 'logical')).toBe(false);
    expect(mocks.catalog).not.toHaveBeenCalled();
  });
  it.each([
    ['openai-images', true, true, true, 200], ['openai-images', false, false, false, 200],
    ['openai-images', false, false, true, 400], ['openai-chat', true, false, true, 400], ['openai-images', false, true, false, 400],
  ])('validates Sub2API image flags (%s, %s, %s, %s)', async (apiProtocol, imageToImage, strength, maskEditing, status) => {
    const bindingId = 'c'.repeat(24);
    state.siteConfig.push({ key: SUB2API_MODEL_SYNC_KEYS.baseUrl, value: 'https://provider.invalid' }, { key: SUB2API_MODEL_SYNC_KEYS.catalog, value: JSON.stringify([{ id: bindingId, keyName: 'mock', model, apiKey: 'fixture-key' }]) });
    const response = await dispatch(configRouter, 'POST', '/admin/sub2api/import', { bindingId, group: 'image', apiProtocol, imageToImage, strength, maskEditing });
    expect(response.status).toBe(status);
    if (status === 200) expect(JSON.parse(state.apiConfig[0].capabilities)[model]).toMatchObject({ imageToImage, strength, maskEditing });
    else expect(events).toEqual([]);
  });
});


describe('public deployment profile', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each(['personal', 'team'])('returns only display fields alongside public site settings in %s mode', async edition => {
    vi.stubEnv('APP_EDITION', edition);
    vi.stubEnv('ADMIN_USERNAME', 'private-owner-name');
    vi.stubEnv('TEAM_NAME', '商品设计组');
    vi.stubEnv('REGISTER_EMAIL_DOMAIN', '');
    state.siteConfig.push({ key: 'site_name', value: '图绘' }, { key: 'imgbb_api_key', value: 'private-fixture-value' });
    const response = await dispatch(configRouter, 'GET', '/site', {}, null);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({ site_name: '图绘', app_edition: edition, edition_label: edition === 'personal' ? '个人版' : '团队版', team_name: edition === 'team' ? '商品设计组' : '', register_email_domain: '' });
    expect(mocks.db.admin.findUnique).not.toHaveBeenCalled();
  });
});
