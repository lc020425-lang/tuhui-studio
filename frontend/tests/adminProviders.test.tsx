import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImageModelPreset } from '../src/api';
import type { ProviderRow } from '../src/components/admin/providerModels';
import { MAX_PROVIDER_MODELS, defaultApiProtocol, defaultCapabilities, defaultImagePreset, imagePresetsForSave, inferImageQuality, modelNameMatchesGroup, providerBelongsToGroup, toggleProviderModel } from '../src/components/admin/providerModels';

const api = vi.hoisted(() => ({
  test: vi.fn(), testNew: vi.fn(), testBuiltIn: vi.fn(), syncConfig: vi.fn(), sync: vi.fn(), importModel: vi.fn(), success: vi.fn(),
  providers: vi.fn(), config: vi.fn(), languageProviders: vi.fn(), legacyLanguage: vi.fn(),
  upsert: vi.fn(), updateCustom: vi.fn(), createCustom: vi.fn(), verifySearch: vi.fn(),
}));
vi.mock('../src/api', async original => ({
  ...await original<typeof ActualApi>(),
  testCustomProviderConnection: api.test, testNewCustomProviderConnection: api.testNew,
  testProviderConnection: api.testBuiltIn, verifyProviderWebSearch: api.verifySearch,
  getSub2ApiSyncConfig: api.syncConfig, syncSub2ApiModels: api.sync, importSub2ApiModel: api.importModel,
  getAdminProviders: api.providers, getSiteConfig: api.config, getAdminLanguageProviders: api.languageProviders,
  getAdminLanguageModel: api.legacyLanguage, upsertProvider: api.upsert,
  updateCustomProvider: api.updateCustom, createCustomProvider: api.createCustom,
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: api.success } }));
import { ProviderEditor } from '../src/components/admin/ProviderEditor';
import { ProvidersTab } from '../src/components/admin/ProvidersTab';
import { Sub2ApiSection } from '../src/components/admin/Sub2ApiSection';

const provider = (overrides: Partial<ProviderRow> = {}): ProviderRow => ({ provider: 'custom-gateway', kind: 'custom', displayName: 'Gateway', apiKey: '', apiKeyConfigured: true, apiKeyHint: 'sk-f********ture', baseUrl: 'https://example.test/v1', isActive: true, apiProtocol: 'openai-images', models: ['gpt-image-1'], capabilities: { 'gpt-image-1': defaultCapabilities('image') }, ...overrides });
const squarePreset = (): ImageModelPreset => ({ sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'medium' });
const expandModel = (model: string) => fireEvent.click(screen.getByRole('button', { name: `展开 ${model} 出图参数` }));
async function openProvider(name = 'Gateway') {
  const heading = await screen.findByRole('heading', { name });
  fireEvent.click(within(heading).getByRole('button', { name }));
}
const backendError = (message: string) => Object.assign(new Error('HTTP 503'), { response: { data: { error: message } } });
afterEach(cleanup);
beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true); api.test.mockReset(); api.testNew.mockReset(); api.testBuiltIn.mockReset();
  api.importModel.mockReset(); api.syncConfig.mockReset();
  api.providers.mockReset().mockResolvedValue([]); api.config.mockReset().mockResolvedValue({});
  api.languageProviders.mockReset().mockResolvedValue({ providers: [], defaultModel: '', models: [], labels: {} });
  api.legacyLanguage.mockReset().mockResolvedValue({ group: 'language', apiKey: '', apiKeyConfigured: false, model: '', models: [], baseUrl: '', apiProtocol: 'openai-messages', protocols: {} });
  api.upsert.mockReset().mockResolvedValue({}); api.updateCustom.mockReset().mockResolvedValue({}); api.createCustom.mockReset().mockResolvedValue({});
});

describe('provider and Sub2API capabilities retained by the extracted modules', () => {
  it('filters one channel list by capability instead of splitting providers into model-type tabs', async () => {
    render(<ProvidersTab />);
    await waitFor(() => expect(api.providers).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '模型路由', exact: true })).toBeNull();
    for (const label of ['全部', '语言模型', '绘图模型', '视频模型']) expect(screen.getByRole('button', { name: label, exact: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新增通道' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /默认通道/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /导入与迁移/ })).toBeNull();
  });
  it('removing a model from one media group preserves the other group and credentials', () => {
    const initial = provider({ models: ['mixed'], capabilities: { mixed: { ...defaultCapabilities('image'), textToVideo: true, imageToVideo: true, keyframes: true } }, imagePresets: { mixed: squarePreset() }, apiKey: 'keep-key', proxyUrl: 'keep-proxy' });
    const original = structuredClone(initial);
    const next = toggleProviderModel(initial, 'mixed', 'image');
    expect(next.models).toEqual(['mixed']);
    expect(next.capabilities?.mixed).toMatchObject({ textToImage: false, imageToImage: false, strength: false, textToVideo: true, keyframes: true });
    expect(providerBelongsToGroup(next, 'video')).toBe(true);
    expect(providerBelongsToGroup(next, 'image')).toBe(false);
    expect(next.apiKey).toBe('keep-key'); expect(next.proxyUrl).toBe('keep-proxy');
    expect(next.imagePresets).toEqual(initial.imagePresets);
    const removed = toggleProviderModel(next, 'mixed', 'video');
    expect(removed.models).toEqual([]); expect(removed.imagePresets).toEqual({});
    expect(next.imagePresets).toHaveProperty('mixed');
    expect(initial).toEqual(original);
  });

  it('discovery invalidates on changed credentials and shows backend errors with retry', async () => {
    let resolve!: (data: { models: string[] }) => void;
    api.test.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    render(<ProviderEditor initial={provider()} group="image" onSave={vi.fn()} onDelete={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'new-key' } });
    await act(async () => { resolve({ models: ['stale-image-model'] }); });
    expect(screen.queryByText('stale-image-model')).toBeNull();
    expect(screen.getByRole('button', { name: '测试连接' })).toBeEnabled();
    api.test.mockRejectedValueOnce(backendError('Provider secret rejected'));
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Provider secret rejected');
    api.test.mockResolvedValueOnce({ models: ['gpt-image-2', 'gpt-image-3', 'sora-video'] });
    fireEvent.click(screen.getByRole('button', { name: '重试连接测试' }));
    await screen.findByText('gpt-image-2');
    expect(screen.queryByText('sora-video')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '全选可导入' }));
    fireEvent.click(screen.getByRole('button', { name: '导入已勾选模型 (2)' }));
    expect(screen.getByRole('button', { name: '移除模型 gpt-image-2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '移除模型 gpt-image-3' })).toBeInTheDocument();
  });

  it('saves credentials and derives image capabilities from the protocol', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const initial = provider({ proxyConfigured: true, capabilities: { 'gpt-image-1': { ...defaultCapabilities('image'), imageToImage: true, strength: true } } });
    render(<ProviderEditor initial={initial} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    for (const name of ['图生图', '强度（需图生图）', '蒙版（需图生图 + OpenAI Images 协议）']) {
      expect(screen.queryByRole('checkbox', { name })).toBeNull();
    }
    expect(screen.getByText(/已选模型/)).toBeInTheDocument();
    expect(screen.getByText(/文生图 · 图生图 · 强度 · 蒙版改图/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '清除已保存的代理' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: '', clearProxyUrl: true, proxyUrl: '',
      capabilities: { 'gpt-image-1': { textToImage: true, imageToImage: true, strength: true, maskEditing: true, textToVideo: false, imageToVideo: false, keyframes: false } },
    })));
  });

  it('language deletion has a visible recoverable backend error instead of an unhandled rejection', async () => {
    const remove = vi.fn().mockRejectedValueOnce(backendError('Language provider is in use')).mockResolvedValueOnce(undefined);
    render(<ProviderEditor initial={provider({ apiProtocol: 'openai-messages' })} group="language" onSave={vi.fn()} onDelete={remove} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '删除 Gateway 配置' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Language provider is in use');
    fireEvent.click(screen.getByRole('button', { name: '重试供应商删除' }));
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('Sub2API sync retains warnings and imports the selected video binding with the suggested protocol', async () => {
    api.syncConfig.mockResolvedValue({ baseUrl: 'https://sub.test', userId: 7, adminKey: '', adminKeyConfigured: true, models: [], catalog: [] });
    api.sync.mockResolvedValue({ activeKeyCount: 2, failedKeyCount: 1, models: ['grok-imagine-video'], catalog: [{ id: 'binding-9', keyName: 'runtime-9', model: 'grok-imagine-video', suggestedGroup: 'video' }], warnings: ['runtime-8 unavailable'] });
    api.importModel.mockResolvedValue({ group: 'video', model: 'grok-imagine-video' });
    const imported = vi.fn();
    render(<Sub2ApiSection onImported={imported} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '同步模型目录' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '同步模型目录' }));
    const candidate = await screen.findByRole('button', { name: /grok-imagine-video runtime-9/ });
    expect(screen.getByRole('alert')).toHaveTextContent('runtime-8 unavailable');
    fireEvent.click(candidate);
    expect(screen.getByRole('combobox', { name: '调用协议' })).toHaveValue('grok-video');
    expect(screen.queryByRole('checkbox', { name: '图生视频' })).toBeNull();
    expect(screen.getByText(/能力按协议自动启用：文生视频 · 图生视频/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '添加到视频模型' }));
    await waitFor(() => expect(api.importModel).toHaveBeenCalledWith(expect.objectContaining({ bindingId: 'binding-9', group: 'video', apiProtocol: 'grok-video', textToVideo: true, imageToVideo: true, keyframes: false })));
    expect(imported).toHaveBeenCalledOnce();
    expect(api.sync).toHaveBeenCalledWith({ baseUrl: 'https://sub.test', apiKey: '', userId: 7 });
  });
});

describe('per-model image presets', () => {
  it('shows simple defaults directly and saves a tier and quality without altering other models', async () => {
    const initial = provider({ models: ['gpt-image-1', 'flux-image'], imagePresets: { 'gpt-image-1': squarePreset(), 'flux-image': squarePreset() } });
    const original = structuredClone(initial); const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={initial} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByRole('spinbutton', { name: /宽度|高度/ })).toBeNull();
    expect(document.querySelector('details')).toBeNull();
    expandModel('gpt-image-1');
    expandModel('flux-image');
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认清晰度' }), { target: { value: '2k' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认画质' }), { target: { value: 'high' } });
    expect(screen.getByRole('combobox', { name: 'flux-image 默认清晰度' })).toHaveValue('1k');
    fireEvent.click(screen.getByRole('button', { name: '保存配置' })); await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].imagePresets['gpt-image-1']).toMatchObject({ quality: 'high', sizes: { '1:1': { width: 2048, height: 2048 } } });
    expect(save.mock.calls[0][0].imagePresets['flux-image']).toEqual(squarePreset()); expect(initial).toEqual(original);
  });
  it('saves multiple enabled options per model without granting them to another model', async () => {
    const initial = provider({ models: ['gpt-image-1', 'flux-image'], imagePresets: { 'gpt-image-1': squarePreset(), 'flux-image': squarePreset() } });
    const original = structuredClone(initial); const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={initial} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expandModel('gpt-image-1');
    for (const value of ['1K', '2K']) fireEvent.click(screen.getByRole('checkbox', { name: 'gpt-image-1 开放清晰度 ' + value }));
    for (const value of ['low', 'high']) fireEvent.click(screen.getByRole('checkbox', { name: 'gpt-image-1 开放画质 ' + value }));
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认画质' }), { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].imagePresets['gpt-image-1']).toMatchObject({ resolutions: ['1k', '2k'], qualities: ['low', 'high'], resolution: '1k', quality: 'high', applyQuality: true });
    expect(save.mock.calls[0][0].imagePresets['flux-image']).toEqual(squarePreset());
    expect(initial).toEqual(original);
  });
  it('selects an enabled default when its previous default is unchecked', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ imagePresets: { 'gpt-image-1': squarePreset() } })} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expandModel('gpt-image-1');
    for (const value of ['1K', '2K']) fireEvent.click(screen.getByRole('checkbox', { name: 'gpt-image-1 开放清晰度 ' + value }));
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认清晰度' }), { target: { value: '2k' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'gpt-image-1 开放清晰度 2K' }));
    expect(screen.getByRole('combobox', { name: 'gpt-image-1 默认清晰度' })).toHaveValue('1k');
    for (const value of ['low', 'high']) fireEvent.click(screen.getByRole('checkbox', { name: 'gpt-image-1 开放画质 ' + value }));
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认画质' }), { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'gpt-image-1 开放画质 high' }));
    expect(screen.getByRole('combobox', { name: 'gpt-image-1 默认画质' })).toHaveValue('low');
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].imagePresets['gpt-image-1']).toMatchObject({ resolutions: ['1k'], qualities: ['low'], resolution: '1k', quality: 'low', sizes: { '1:1': { width: 1024, height: 1024 } } });
  });

  it('keeps existing custom dimensions and strength when only default quality changes', async () => {
    const custom: ImageModelPreset = { sizes: { '1:1': { width: 1280, height: 1280 } }, quality: 'standard', strength: 0.6 };
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ imagePresets: { 'gpt-image-1': custom } })} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expandModel('gpt-image-1');
    expect(screen.getByRole('combobox', { name: 'gpt-image-1 默认清晰度' })).toHaveValue('existing');
    expect(screen.getByRole('combobox', { name: 'gpt-image-1 默认画质' })).toHaveValue('standard');
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认画质' }), { target: { value: 'low' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' })); await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].imagePresets['gpt-image-1']).toEqual({ ...custom, quality: 'low', applyQuality: true });
  });
  it('saves defaults for newly selected models without asking for per-ratio dimensions', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider()} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '保存配置' })); await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].imagePresets['gpt-image-1']).toMatchObject({ quality: 'auto', sizes: { '1:1': { width: 1024, height: 1024 } } });
  });

  it('matches Codex image models as image-only, caps models at 100, and pre-enables 1K/2K/4K + auto quality on Codex presets', () => {
    expect(MAX_PROVIDER_MODELS).toBe(100);
    for (const codexModel of ['codex-gpt-image-2', 'plus-codex-gpt-image-2', 'team-codex-gpt-image-2', 'pro-codex-gpt-image-2']) {
      expect(modelNameMatchesGroup(codexModel, 'image')).toBe(true);
      expect(modelNameMatchesGroup(codexModel, 'language')).toBe(false);
      expect(modelNameMatchesGroup(codexModel, 'video')).toBe(false);
      expect(inferImageQuality(codexModel)).toBe('auto');
      const preset = defaultImagePreset(provider({ kind: 'custom', provider: 'custom-chatgpt2api' }), codexModel);
      expect(preset).toMatchObject({
        resolution: '1k',
        resolutions: ['1k', '2k', '4k'],
        quality: 'auto',
      });
    }
    expect(modelNameMatchesGroup('gpt-image-2.6-flare', 'image')).toBe(true);
    expect(modelNameMatchesGroup('gpt-image-2.6-flare', 'language')).toBe(false);
    expect(modelNameMatchesGroup('gpt-5.6', 'language')).toBe(true);
    expect(modelNameMatchesGroup('gpt-5.6', 'image')).toBe(false);
    expect(modelNameMatchesGroup('auto', 'language')).toBe(true);
    expect(modelNameMatchesGroup('sora-video', 'language')).toBe(false);

    render(<ProviderEditor initial={provider()} group="image" onSave={vi.fn()} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByText(/ChatGPT2API 的绘图模型/)).toBeInTheDocument();
  });

  it('filters quality checkboxes by model family, blocks 4K on custom Grok, toggles aspect ratios, and clears stale resolution when unchecked', async () => {
    const builtInOpenAI = defaultImagePreset(provider({ kind: 'built-in', provider: 'openai' }), 'gpt-image-1');
    expect(builtInOpenAI.sizes).toEqual({
      '1:1': { width: 1024, height: 1024 },
      '3:2': { width: 1536, height: 1024 },
      '2:3': { width: 1024, height: 1536 },
    });
    const customGpt = defaultImagePreset(provider({ kind: 'custom', provider: 'custom-gpt' }), 'openai/gpt-image-2.5');
    expect(Object.keys(customGpt.sizes)).toHaveLength(8);
    const nativeGpt2 = defaultImagePreset(provider({ kind: 'built-in', provider: 'openai' }), 'gpt-image-2');
    expect(nativeGpt2.sizes['4:5']).toBeDefined();
    const nativeCodex = defaultImagePreset(provider({ kind: 'built-in', provider: 'openai' }), 'codex-gpt-image-2');
    expect(nativeCodex.sizes['4:5']).toBeDefined();

    const save = vi.fn().mockResolvedValue(undefined);
    const initial = provider({
      models: ['gpt-image-1', 'openai/gpt-image-2.5', 'grok-imagine-image', 'flux-image'],
      capabilities: {
        'gpt-image-1': defaultCapabilities('image'),
        'openai/gpt-image-2.5': defaultCapabilities('image'),
        'grok-imagine-image': defaultCapabilities('image'),
        'flux-image': defaultCapabilities('image'),
      },
    });
    render(<ProviderEditor initial={initial} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);

    expandModel('gpt-image-1');
    expect(screen.queryByRole('checkbox', { name: 'gpt-image-1 开放画质 xhigh' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'gpt-image-1 开放画质 max' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'gpt-image-1 开放画质 auto' })).toBeInTheDocument();

    expandModel('openai/gpt-image-2.5');
    expect(screen.getByRole('checkbox', { name: 'openai/gpt-image-2.5 开放画质 xhigh' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'openai/gpt-image-2.5 开放画质 max' })).toBeInTheDocument();

    expandModel('flux-image');
    expect(screen.queryByRole('checkbox', { name: 'flux-image 开放画质 auto' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'flux-image 开放画质 xhigh' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'flux-image 开放画质 hd' })).toBeInTheDocument();

    expandModel('grok-imagine-image');
    expect(screen.getByRole('checkbox', { name: 'grok-imagine-image 开放清晰度 4K' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'grok-imagine-image 开放清晰度 2K' })).toBeEnabled();

    // Toggle aspect ratio off on gpt-image-1 and clear resolutions to ensure preset.resolution is removed
    fireEvent.click(screen.getByRole('checkbox', { name: 'gpt-image-1 开放比例 16:9' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'gpt-image-1 开放清晰度 2K' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'gpt-image-1 开放清晰度 2K' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const savedGpt = save.mock.calls[0][0].imagePresets['gpt-image-1'];
    expect(savedGpt.sizes).not.toHaveProperty('16:9');
    expect(savedGpt.resolutions).toEqual([]);
    expect(savedGpt.resolution).toBeUndefined();
  });

  it('prunes removed models on save without mutating existing presets or credentials', async () => {
    const initial = provider({ models: ['gpt-image-1', 'flux-image'], imagePresets: { 'gpt-image-1': squarePreset(), 'flux-image': squarePreset(), obsolete: squarePreset() }, apiKey: 'keep-key', proxyUrl: 'keep-proxy' });
    const original = structuredClone(initial);
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={initial} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '移除模型 gpt-image-1' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ models: ['flux-image'], imagePresets: { 'flux-image': squarePreset() }, apiKey: '', proxyUrl: 'keep-proxy' })));
    expect(initial).toEqual(original);
  });

  it.each(['video', 'language'] as const)('derives %s capabilities from the protocol and keeps image presets untouched', async group => {
    const initial = provider({ models: ['mixed'], apiProtocol: defaultApiProtocol(group), capabilities: { mixed: { ...defaultCapabilities(group), textToImage: true } }, imagePresets: { mixed: squarePreset() } });
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={initial} group={group} onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByText('出图预设')).toBeNull();
    if (group === 'video') expect(screen.queryByRole('spinbutton')).toBeNull();
    else expect(screen.getByRole('spinbutton', { name: 'mixed 最大工具调用次数' })).toHaveValue(null);
    if (group === 'video') {
      for (const label of ['文生视频', '图生视频', '关键帧']) expect(screen.queryByRole('checkbox', { name: label })).toBeNull();
      expect(screen.getByText(/文生视频 · 图生视频 · 首尾帧 · 多图参考/)).toBeInTheDocument();
    } else {
      expect(screen.getByRole('checkbox', { name: 'mixed 文本' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'mixed 多模态' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'mixed 原生联网搜索' })).not.toBeChecked();
      expect(screen.getByText('未验证')).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      imagePresets: initial.imagePresets,
      capabilities: { mixed: group === 'video'
        ? { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true, keyframes: false }
        : { textToImage: true, imageToImage: false, strength: false, text: true, multimodal: true, streaming: false, structuredOutput: false, nativeWebSearch: false } },
    })));
    expect(imagePresetsForSave({ ...initial, imagePresets: undefined }, group)).toBeUndefined();
  });

  it('keeps Gemini proxy requirements and blank saved credentials while saving presets', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ provider: 'gemini', kind: 'built-in', displayName: 'Gemini', models: ['gemini-image'], proxyConfigured: true })} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    api.testBuiltIn.mockResolvedValue({ models: ['gemini-image'] });
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    await waitFor(() => expect(api.testBuiltIn).toHaveBeenCalledWith('gemini', expect.objectContaining({ apiKey: '', proxyUrl: undefined, clearProxyUrl: undefined })));
    await waitFor(() => expect(screen.getByRole('button', { name: '保存配置' })).toBeEnabled());
    fireEvent.click(screen.getByRole('checkbox', { name: '清除已保存的代理' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('启用 Gemini 前请配置 HTTP 代理');
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: '清除已保存的代理' }));
    fireEvent.click(screen.getByRole('button', { name: '重试供应商保存' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', proxyUrl: '', clearProxyUrl: false, imagePresets: { 'gemini-image': defaultImagePreset(provider(), 'gemini-image') } })));
  });
});

describe('ProvidersTab image preset payloads and independent drafts', () => {
  it('includes native image defaults in built-in upsert payloads', async () => {
    const initial = provider({ provider: 'openai', displayName: 'OpenAI', kind: 'built-in' });
    api.providers.mockResolvedValue([initial]);
    render(<ProvidersTab />);
    await openProvider('OpenAI');
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.upsert).toHaveBeenCalledWith('openai', {
      apiKey: '', isActive: true, models: ['gpt-image-1'], baseUrl: initial.baseUrl,
      capabilities: { 'gpt-image-1': { textToImage: true, imageToImage: true, strength: true, maskEditing: true, textToVideo: false, imageToVideo: false, keyframes: false } },
      capabilityVerification: {},
      imagePresets: { 'gpt-image-1': defaultImagePreset(initial, 'gpt-image-1') },
    }));
  });

  it('forwards the chosen defaults to custom provider updates', async () => {
    api.providers.mockResolvedValue([provider({ imagePresets: { 'gpt-image-1': squarePreset() }, proxyConfigured: true })]);
    render(<ProvidersTab />); await openProvider('Gateway');
    expandModel('gpt-image-1');
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认清晰度' }), { target: { value: '2k' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认画质' }), { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' })); await waitFor(() => expect(api.updateCustom).toHaveBeenCalledOnce());
    expect(api.updateCustom.mock.calls[0][1].imagePresets['gpt-image-1']).toMatchObject({ quality: 'high', sizes: { '1:1': { width: 2048, height: 2048 } } });
  });

  it('includes defaults when creating a custom image provider', async () => {
    render(<ProvidersTab />);
    fireEvent.click(screen.getByRole('button', { name: '新增通道' }));
    fireEvent.change(screen.getByLabelText('供应商名称'), { target: { value: 'New gateway' } });
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'new-key' } });
    fireEvent.change(screen.getByLabelText('Base URL (必填)'), { target: { value: 'https://new.test/v1' } });
    fireEvent.change(screen.getByPlaceholderText('手动添加模型 ID（保留完整前缀）'), { target: { value: 'flux-image' } });
    fireEvent.click(screen.getByRole('button', { name: '添加模型' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.createCustom).toHaveBeenCalledWith(expect.objectContaining({ displayName: 'New gateway', apiKey: 'new-key', models: ['flux-image'], imagePresets: { 'flux-image': defaultImagePreset(provider(), 'flux-image') } })));
  });

  it.each(['video', 'language'] as const)('omits missing image presets in %s update payloads rather than clearing them', async group => {
    const initial = provider({ models: ['other-model'], apiProtocol: defaultApiProtocol(group), capabilities: { 'other-model': defaultCapabilities(group) } });
    api.providers.mockResolvedValue([initial]);
    api.languageProviders.mockResolvedValue({ providers: [initial], defaultModel: '', models: [], labels: {} });
    render(<ProvidersTab />);
    fireEvent.click(screen.getByRole('button', { name: group === 'video' ? '视频模型' : '语言模型', exact: true }));
    await openProvider('Gateway');
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.updateCustom).toHaveBeenCalledOnce());
    expect(api.updateCustom.mock.calls[0][1]).not.toHaveProperty('imagePresets');
  });

  it('edits one channel at a time in a drawer and leaves the other channels untouched', async () => {
    const second = provider({ provider: 'custom-video', displayName: 'Second gateway', models: ['grok-imagine-video'], apiProtocol: 'grok-video', capabilities: { 'grok-imagine-video': defaultCapabilities('video') }, imagePresets: undefined });
    api.providers.mockResolvedValue([provider(), second]);
    render(<ProvidersTab />);
    await openProvider('Gateway');
    expect(screen.getByRole('dialog', { name: '编辑通道 Gateway' })).toBeInTheDocument();
    expandModel('gpt-image-1');
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'image-draft-key' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认清晰度' }), { target: { value: '2k' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认画质' }), { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.updateCustom).toHaveBeenCalledOnce());
    expect(api.updateCustom.mock.calls[0][0]).toBe('custom-gateway');
    expect(api.updateCustom.mock.calls[0][1]).toMatchObject({ apiKey: 'image-draft-key' });
    expect(api.updateCustom.mock.calls[0][1].imagePresets['gpt-image-1']).toMatchObject({ quality: 'high', sizes: { '1:1': { width: 2048, height: 2048 } } });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('heading', { name: 'Second gateway' })).toBeInTheDocument();
    expect(api.updateCustom).toHaveBeenCalledTimes(1);
  });
});

describe('provider key preservation controls', () => {
  it('requires a platform key for a new active Images provider after removing personal keys', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ provider: '', apiKey: '', apiKeyConfigured: false })} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByText('共享 API Key（选填）')).not.toBeInTheDocument();
    expect(screen.queryByText('用户专用 Key 在账户消耗中配置')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('启用供应商前请填写 API Key');
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'platform-fixture-key' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'platform-fixture-key' })));
  });
  it.each(['image', 'video', 'language'] as const)('不回填已保存的 %s 密钥且仅显式清除或替换', async group => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ apiKey: 'saved-fixture-key', apiProtocol: group === 'language' ? 'openai-messages' : group === 'video' ? 'grok-video' : 'openai-images' })} group={group} onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    const input = screen.getByLabelText('API Key');
    expect(input).toHaveValue('');
    expect(document.body.innerHTML).not.toContain('saved-fixture-key');
    expect(input).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: '显示 API Key' }));
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveValue('');
    expect(document.body.innerHTML).not.toContain('saved-fixture-key');
    fireEvent.click(screen.getByRole('button', { name: '隐藏 API Key' }));
    expect(input).toHaveAttribute('type', 'password');
    expect(screen.queryByText('用户专用 Key 在账户消耗中配置')).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'replacement-key' } });
    const clear = screen.getByRole('checkbox', { name: '清除已保存的 API Key' });
    fireEvent.click(clear);
    expect(input).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', clearApiKey: true })));
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: 'new-key' } });
    expect(clear).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ apiKey: 'new-key', clearApiKey: false })));
  });
  it('密钥留空保存沿用服务器旧值且刷新后仍不回填', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const props = { group: 'image' as const, onSave: save, onDelete: vi.fn(), onSaved: vi.fn() };
    const initial = provider({ kind: 'built-in', provider: 'openai', apiKey: 'saved-fixture-key' });
    const { rerender } = render(<ProviderEditor initial={initial} {...props} />);
    const input = screen.getByLabelText('API Key');
    expect(input).toHaveValue('');
    expect(document.body.innerHTML).not.toContain('saved-fixture-key');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '' })));
    expect(save.mock.calls[0][0].clearApiKey).not.toBe(true);
    await waitFor(() => expect(input).toBeEnabled());
    rerender(<ProviderEditor initial={{ ...initial }} {...props} />);
    expect(input).toHaveValue('');
    expect(document.body.innerHTML).not.toContain('saved-fixture-key');
    expect(input).toHaveAttribute('type', 'password');
  });
  it('仅使用configured与hint表示已保存密钥且不把掩码当密钥回传', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ apiKey: '', apiKeyConfigured: true, apiKeyHint: 'sk-f********ture' })} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    expect(screen.getByLabelText('API Key')).toHaveAttribute('placeholder', '已配置（sk-f********ture），留空保持不变');
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '' })));
    expect(JSON.stringify(save.mock.calls)).not.toContain('saved-fixture-key');
    await waitFor(() => expect(screen.getByLabelText('API Key')).toBeEnabled());
    fireEvent.click(screen.getByRole('checkbox', { name: '清除已保存的 API Key' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ apiKey: '', clearApiKey: true })));
  });
  it.each(['custom', 'built-in'] as const)('includes explicit clearing in the real %s save payload', async kind => {
    const initial = provider({ kind, provider: kind === 'custom' ? 'custom-gateway' : 'openai', displayName: kind === 'custom' ? 'Gateway' : 'OpenAI' });
    api.providers.mockResolvedValue([initial]);
    render(<ProvidersTab />);
    fireEvent.click(screen.getByRole('button', { name: '绘图模型', exact: true }));
    await openProvider(initial.displayName!);
    const clear = await screen.findByRole('checkbox', { name: '清除已保存的 API Key' });
    fireEvent.click(clear);
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(kind === 'custom' ? api.updateCustom : api.upsert).toHaveBeenCalledWith(initial.provider, expect.objectContaining({ apiKey: '', clearApiKey: true })));
  });
});

describe('实际启用的模型能力与安全验证记录', () => {
  it('verifies native search with the saved channel and displays only the server evidence', async () => {
    const verification = { status: 'verified' as const, verifiedAt: '2026-10-30T08:00:00Z', checkedActions: ['web_search'], protocol: 'openai-responses', errorCode: null };
    api.verifySearch.mockResolvedValueOnce({ success: true, model: 'grok-test', verification });
    const initial = provider({ apiProtocol: 'openai-responses', models: ['grok-test'], capabilities: { 'grok-test': { ...defaultCapabilities('language'), nativeWebSearch: true } } });
    render(<ProviderEditor initial={initial} group="language" onSave={vi.fn()} onDelete={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'grok-test 验证原生联网' }));
    await waitFor(() => expect(api.verifySearch).toHaveBeenCalledWith(initial.provider, 'grok-test'));
    expect(await screen.findByText('已验证记录')).toBeInTheDocument();
    expect(screen.getByText('已验证动作：web_search')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'grok-test 流式输出' }));
    expect(screen.getByRole('button', { name: 'grok-test 验证原生联网' })).toBeDisabled();
  });
  it('未知模型别名仅在web_search动作与协议记录匹配时显示已验证联网', () => {
    const initial = provider({
      apiProtocol: 'openai-responses', models: ['merchant-alias'],
      capabilities: { 'merchant-alias': { textToImage: false, imageToImage: false, strength: false, text: true, multimodal: false, nativeWebSearch: true } },
      capabilityVerification: { 'merchant-alias': { status: 'verified', verifiedAt: '2026-10-29T00:00:00Z', checkedActions: ['web_search'], protocol: 'openai-responses', errorCode: null } },
    });
    const props = { group: 'language' as const, onSave: vi.fn(), onDelete: vi.fn(), onSaved: vi.fn() };
    const { rerender } = render(<ProviderEditor initial={initial} {...props} />);
    expect(screen.getByText('已验证记录')).toHaveClass('badge-success');
    expect(screen.getByText(/原生联网已配置且存在 web_search 验证记录/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'merchant-alias 原生联网搜索' })).toBeChecked();
    rerender(<ProviderEditor initial={{ ...initial, capabilityVerification: { 'merchant-alias': { ...initial.capabilityVerification!['merchant-alias'], checkedActions: ['nativeWebSearch'] } } }} {...props} />);
    expect(screen.getByText(/当前不能自动启用原生联网/)).toBeInTheDocument();
    rerender(<ProviderEditor initial={{ ...initial, models: ['gpt-verified-looking'], capabilities: { 'gpt-verified-looking': initial.capabilities!['merchant-alias'] }, capabilityVerification: {} }} {...props} />);
    expect(screen.getByText('未验证')).not.toHaveClass('badge-success');
    expect(screen.getByText(/当前不能自动启用原生联网/)).toBeInTheDocument();
  });
});

describe('protocol-derived image capabilities', () => {
  it('derives editing capabilities from the image protocol when a model is added', () => {
    expect(defaultCapabilities('image')).toMatchObject({ imageToImage: false, strength: false, maskEditing: false });
    const images = toggleProviderModel(provider({ models: [], capabilities: {} }), 'new-image', 'image');
    expect(images.capabilities?.['new-image']).toMatchObject({ textToImage: true, imageToImage: true, strength: true, maskEditing: true });
    const chat = toggleProviderModel(provider({ models: [], capabilities: {}, apiProtocol: 'openai-chat' }), 'new-image', 'image');
    expect(chat.capabilities?.['new-image']).toMatchObject({ textToImage: true, imageToImage: false, strength: false, maskEditing: false });
  });
  it('saves protocol-derived capabilities through the real provider payload', async () => {
    api.providers.mockResolvedValue([provider()]);
    render(<ProvidersTab />);
    fireEvent.click(screen.getByRole('button', { name: '绘图模型', exact: true }));
    await openProvider('Gateway');
    expect(screen.queryByRole('checkbox', { name: '图生图' })).toBeNull();
    expect(screen.getByText(/文生图 · 图生图 · 强度 · 蒙版改图/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.updateCustom).toHaveBeenCalledWith('custom-gateway', expect.objectContaining({
      capabilities: { 'gpt-image-1': { textToImage: true, imageToImage: true, strength: true, maskEditing: true, textToVideo: false, imageToVideo: false, keyframes: false } },
    })));
  });
  it('re-derives capabilities when the protocol changes', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ capabilities: { 'gpt-image-1': { ...defaultCapabilities('image'), imageToImage: true, strength: true, maskEditing: true } } })} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'API 协议' }), { target: { value: 'openai-chat' } });
    expect(screen.getByText(/图像与视频动作受 API 协议约束：文生图$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      apiProtocol: 'openai-chat',
      capabilities: { 'gpt-image-1': { textToImage: true, imageToImage: false, strength: false, maskEditing: false, textToVideo: false, imageToVideo: false, keyframes: false } },
    })));
  });
  it('does not offer capability checkboxes for built-in providers either', () => {
    render(<ProviderEditor initial={provider({ kind: 'built-in', provider: 'openai' })} group="image" onSave={vi.fn()} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByRole('checkbox', { name: '图生图' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: '蒙版（需图生图 + OpenAI Images 协议）' })).toBeNull();
  });
  it('imports Sub2API candidates with protocol-derived capabilities', async () => {
    api.syncConfig.mockResolvedValue({ baseUrl: 'https://sub.test', userId: 7, adminKey: '', adminKeyConfigured: true, models: [], catalog: [
      { id: 'binding-a', model: 'image-a', keyName: 'key-a', suggestedGroup: 'image' }, { id: 'binding-b', model: 'image-b', keyName: 'key-b', suggestedGroup: 'image' },
    ] });
    api.importModel.mockResolvedValue({ group: 'image', model: 'image-a' });
    render(<Sub2ApiSection onImported={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /image-a key-a/ }));
    expect(screen.queryByRole('checkbox', { name: '图生图' })).toBeNull();
    expect(screen.getByText(/能力按协议自动启用：文生图 · 图生图 · 强度 · 蒙版改图/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '添加到绘图模型' }));
    await waitFor(() => expect(api.importModel).toHaveBeenCalledWith(expect.objectContaining({ bindingId: 'binding-a', imageToImage: true, strength: true, maskEditing: true })));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '调用协议' })).toBeEnabled());
    fireEvent.change(screen.getByRole('combobox', { name: '调用协议' }), { target: { value: 'openai-chat' } });
    expect(screen.getByText(/能力按协议自动启用：文生图$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '添加到绘图模型' }));
    await waitFor(() => expect(api.importModel).toHaveBeenLastCalledWith(expect.objectContaining({ apiProtocol: 'openai-chat', imageToImage: false, strength: false, maskEditing: false })));
  });
});
