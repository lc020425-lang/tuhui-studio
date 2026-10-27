import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImageModelPreset } from '../src/api';
import type { ProviderRow } from '../src/components/admin/providerModels';
import { defaultApiProtocol, defaultCapabilities, defaultImagePreset, imagePresetsForSave, providerBelongsToGroup, toggleProviderModel } from '../src/components/admin/providerModels';

const api = vi.hoisted(() => ({
  test: vi.fn(), testNew: vi.fn(), testBuiltIn: vi.fn(), syncConfig: vi.fn(), sync: vi.fn(), importModel: vi.fn(), success: vi.fn(),
  providers: vi.fn(), config: vi.fn(), languageProviders: vi.fn(), legacyLanguage: vi.fn(),
  upsert: vi.fn(), updateCustom: vi.fn(), createCustom: vi.fn(),
}));
vi.mock('../src/api', async original => ({
  ...await original<typeof ActualApi>(),
  testCustomProviderConnection: api.test, testNewCustomProviderConnection: api.testNew,
  testProviderConnection: api.testBuiltIn,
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
const openPreset = (model = 'gpt-image-1') => screen.getByRole('group', { name: model + ' 出图预设' });
const editorNamed = (name: string) => within(screen.getByRole('heading', { name, level: 3 }).closest('section')!);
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
  it('offers supplier configuration without a model routing tab', async () => {
    render(<ProvidersTab />);
    await waitFor(() => expect(api.providers).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '模型路由', exact: true })).toBeNull();
    for (const label of ['Sub2API', '语言模型', '绘图模型', '视频模型']) expect(screen.getByRole('button', { name: label, exact: true })).toBeInTheDocument();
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

  it('saves credentials and existing image capabilities alongside the editing controls', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const initial = provider({ proxyConfigured: true, capabilities: { 'gpt-image-1': { ...defaultCapabilities('image'), imageToImage: true, strength: true } } });
    render(<ProviderEditor initial={initial} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    for (const name of ['文生图', '真实图生图', '强度参数']) {
      expect(screen.queryByRole('checkbox', { name })).toBeNull();
    }
    expect(screen.getByText(/已选模型/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '清除已保存的代理' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', clearProxyUrl: true, proxyUrl: '', capabilities: initial.capabilities })));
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
    fireEvent.click(screen.getByRole('checkbox', { name: '图生视频' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '关键帧' }));
    fireEvent.click(screen.getByRole('button', { name: '添加到视频模型' }));
    await waitFor(() => expect(api.importModel).toHaveBeenCalledWith(expect.objectContaining({ bindingId: 'binding-9', group: 'video', apiProtocol: 'grok-video', imageToVideo: true, keyframes: true })));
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
    expect(save.mock.calls[0][0].imagePresets['gpt-image-1']).toMatchObject({ quality: 'medium', sizes: { '1:1': { width: 1024, height: 1024 } } });
  });

  it('prunes removed models on save without mutating existing presets or credentials', async () => {
    const initial = provider({ models: ['gpt-image-1', 'flux-image'], imagePresets: { 'gpt-image-1': squarePreset(), 'flux-image': squarePreset(), obsolete: squarePreset() }, apiKey: 'keep-key', proxyUrl: 'keep-proxy' });
    const original = structuredClone(initial);
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={initial} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '移除模型 gpt-image-1' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ models: ['flux-image'], imagePresets: { 'flux-image': squarePreset() }, apiKey: 'keep-key', proxyUrl: 'keep-proxy' })));
    expect(initial).toEqual(original);
  });

  it.each(['video', 'language'] as const)('hides advanced image fields in %s and preserves existing presets and media capabilities', async group => {
    const initial = provider({ models: ['mixed'], apiProtocol: defaultApiProtocol(group), capabilities: { mixed: { ...defaultCapabilities(group), textToImage: true } }, imagePresets: { mixed: squarePreset() } });
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={initial} group={group} onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByText('出图预设')).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    if (group === 'video') {
      fireEvent.click(screen.getByRole('checkbox', { name: '关键帧' }));
      fireEvent.click(screen.getByRole('checkbox', { name: '图生视频' }));
      expect(screen.getByRole('checkbox', { name: '关键帧' })).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: '关键帧' })).not.toBeChecked();
    } else fireEvent.click(screen.getByRole('checkbox', { name: '看图' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      imagePresets: initial.imagePresets,
      capabilities: { mixed: expect.objectContaining(group === 'video' ? { textToImage: true, imageToVideo: false, keyframes: false } : { textToImage: true, multimodal: false }) },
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
    fireEvent.click(await screen.findByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.upsert).toHaveBeenCalledWith('openai', {
      apiKey: '', isActive: true, models: ['gpt-image-1'], baseUrl: initial.baseUrl,
      imagePresets: { 'gpt-image-1': defaultImagePreset(initial, 'gpt-image-1') },
    }));
  });

  it('forwards the chosen defaults to custom provider updates', async () => {
    api.providers.mockResolvedValue([provider({ imagePresets: { 'gpt-image-1': squarePreset() }, proxyConfigured: true })]);
    render(<ProvidersTab />); await screen.findByRole('heading', { name: 'Gateway' });
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认清晰度' }), { target: { value: '2k' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'gpt-image-1 默认画质' }), { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' })); await waitFor(() => expect(api.updateCustom).toHaveBeenCalledOnce());
    expect(api.updateCustom.mock.calls[0][1].imagePresets['gpt-image-1']).toMatchObject({ quality: 'high', sizes: { '1:1': { width: 2048, height: 2048 } } });
  });

  it('includes defaults when creating a custom image provider', async () => {
    render(<ProvidersTab />);
    fireEvent.click(screen.getByRole('button', { name: '新增绘图 API 供应商' }));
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
    fireEvent.click(await screen.findByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.updateCustom).toHaveBeenCalledOnce());
    expect(api.updateCustom.mock.calls[0][1]).not.toHaveProperty('imagePresets');
  });

  it('retains image edits, credentials, and video/language drafts when switching tabs and saving another group', async () => {
    api.providers.mockResolvedValue([provider()]);
    render(<ProvidersTab />);
    await screen.findByRole('heading', { name: 'Gateway' });
    const image = editorNamed('Gateway');
    openPreset();
    fireEvent.change(image.getByLabelText('API Key'), { target: { value: 'image-draft-key' } });
    fireEvent.change(image.getByRole('combobox', { name: 'gpt-image-1 默认清晰度' }), { target: { value: '2k' } });
    fireEvent.change(image.getByRole('combobox', { name: 'gpt-image-1 默认画质' }), { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: '视频模型', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '新增视频 API 供应商' }));
    const video = editorNamed('自定义供应商');
    fireEvent.change(video.getByLabelText('供应商名称'), { target: { value: 'Video draft' } });
    fireEvent.change(video.getByLabelText('API Key'), { target: { value: 'video-draft-key' } });
    fireEvent.change(video.getByLabelText('API 协议'), { target: { value: 'grok-video' } });
    fireEvent.change(video.getByPlaceholderText('手动添加模型 ID（保留完整前缀）'), { target: { value: 'grok-imagine-video' } });
    fireEvent.click(video.getByRole('button', { name: '添加模型' }));
    fireEvent.click(video.getByRole('checkbox', { name: '关键帧' }));
    fireEvent.click(screen.getByRole('button', { name: '语言模型', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '新增语言供应商' }));
    const language = editorNamed('自定义供应商');
    fireEvent.change(language.getByLabelText('供应商名称'), { target: { value: 'Language draft' } });
    fireEvent.change(language.getByLabelText('API Key'), { target: { value: 'language-draft-key' } });
    fireEvent.change(language.getByLabelText('API 协议'), { target: { value: 'anthropic-messages' } });
    fireEvent.change(language.getByPlaceholderText('手动添加模型 ID（保留完整前缀）'), { target: { value: 'claude-text' } });
    fireEvent.click(language.getByRole('button', { name: '添加模型' }));
    fireEvent.click(language.getByRole('checkbox', { name: '看图' }));
    fireEvent.click(screen.getByRole('button', { name: '绘图模型', exact: true }));
    expect(image.getByLabelText('API Key')).toHaveValue('image-draft-key');
    expect(image.getByRole('combobox', { name: 'gpt-image-1 默认清晰度' })).toHaveValue('2k');
    expect(image.getByRole('combobox', { name: 'gpt-image-1 默认画质' })).toHaveValue('high');
    fireEvent.click(image.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.updateCustom).toHaveBeenCalledOnce());
    await waitFor(() => expect(api.providers).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: '视频模型', exact: true }));
    expect(video.getByLabelText('API Key')).toHaveValue('video-draft-key');
    expect(video.getByRole('combobox', { name: 'API 协议' })).toHaveValue('grok-video');
    expect(video.getByRole('checkbox', { name: '关键帧' })).toBeChecked();
    expect(video.queryByText('出图预设')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '语言模型', exact: true }));
    expect(language.getByLabelText('API Key')).toHaveValue('language-draft-key');
    expect(language.getByRole('combobox', { name: 'API 协议' })).toHaveValue('anthropic-messages');
    expect(language.getByRole('checkbox', { name: '看图' })).not.toBeChecked();
    expect(language.queryByText('出图预设')).toBeNull();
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
  it.each(['image', 'video', 'language'] as const)('prefills a hidden saved key and explicitly clears or replaces a %s provider key', async group => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ apiKey: 'saved-fixture-key', apiProtocol: group === 'language' ? 'openai-messages' : group === 'video' ? 'grok-video' : 'openai-images' })} group={group} onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    const input = screen.getByLabelText('API Key');
    expect(input).toHaveValue('saved-fixture-key');
    expect(input).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: '显示 API Key' }));
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveValue('saved-fixture-key');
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
  it('preserves a saved key when the field is blank and reloads the saved value after saving', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const props = { group: 'image' as const, onSave: save, onDelete: vi.fn(), onSaved: vi.fn() };
    const initial = provider({ kind: 'built-in', provider: 'openai', apiKey: 'saved-fixture-key' });
    const { rerender } = render(<ProviderEditor initial={initial} {...props} />);
    const input = screen.getByLabelText('API Key');
    expect(input).toHaveValue('saved-fixture-key');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', clearApiKey: false })));
    await waitFor(() => expect(input).toBeEnabled());
    rerender(<ProviderEditor initial={{ ...initial }} {...props} />);
    expect(input).toHaveValue('saved-fixture-key');
    expect(input).toHaveAttribute('type', 'password');
  });
  it('keeps a legacy API key intact while the API is awaiting deployment', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ apiKey: 'sk-f********ture', apiKeyConfigured: undefined, apiKeyHint: undefined })} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    expect(screen.getByLabelText('API Key')).toHaveAttribute('placeholder', '已配置（sk-f********ture），留空保持不变');
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'sk-f********ture' })));
    await waitFor(() => expect(screen.getByLabelText('API Key')).toBeEnabled());
    fireEvent.click(screen.getByRole('checkbox', { name: '清除已保存的 API Key' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ apiKey: '', clearApiKey: true })));
  });
  it.each(['custom', 'built-in'] as const)('includes explicit clearing in the real %s save payload', async kind => {
    const initial = provider({ kind, provider: kind === 'custom' ? 'custom-gateway' : 'openai' });
    api.providers.mockResolvedValue([initial]);
    render(<ProvidersTab />);
    fireEvent.click(screen.getByRole('button', { name: '绘图模型', exact: true }));
    const clear = await screen.findByRole('checkbox', { name: '清除已保存的 API Key' });
    fireEvent.click(clear);
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(kind === 'custom' ? api.updateCustom : api.upsert).toHaveBeenCalledWith(initial.provider, expect.objectContaining({ apiKey: '', clearApiKey: true })));
  });
});

describe('explicit image editing controls', () => {
  const imageLabel = '图生图';
  const strengthLabel = '强度（需图生图）';
  const maskLabel = '蒙版（需图生图 + OpenAI Images 协议）';
  const warning = '仅在确认上游支持 /v1/images/edits 时开启；开启后工作台参考图、蒙版改图会使用该模型';
  it('defaults new image models to all editing capabilities off', () => {
    expect(defaultCapabilities('image')).toMatchObject({ imageToImage: false, strength: false, maskEditing: false });
    const next = toggleProviderModel(provider({ models: [], capabilities: {} }), 'new-image', 'image');
    expect(next.capabilities?.['new-image']).toMatchObject({ imageToImage: false, strength: false, maskEditing: false });
  });
  it('saves explicitly enabled capabilities through the real provider payload', async () => {
    api.providers.mockResolvedValue([provider()]);
    render(<ProvidersTab />);
    fireEvent.click(screen.getByRole('button', { name: '绘图模型', exact: true }));
    const image = await screen.findByRole('checkbox', { name: imageLabel, exact: true });
    expect(image).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: strengthLabel })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: maskLabel })).toBeDisabled();
    fireEvent.click(image);
    expect(screen.getByRole('checkbox', { name: maskLabel })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: strengthLabel }));
    fireEvent.click(screen.getByRole('checkbox', { name: maskLabel }));
    expect(screen.getByText(warning)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '测试图生图' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.updateCustom).toHaveBeenCalledWith('custom-gateway', expect.objectContaining({ capabilities: expect.objectContaining({ 'gpt-image-1': expect.objectContaining({ imageToImage: true, strength: true, maskEditing: true }) }) })));
  });
  it('clears masks on protocol changes and dependent flags when image editing is disabled', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ProviderEditor initial={provider({ capabilities: { 'gpt-image-1': { ...defaultCapabilities('image'), imageToImage: true, strength: true, maskEditing: true } } })} group="image" onSave={save} onDelete={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'API 协议' }), { target: { value: 'openai-chat' } });
    expect(screen.getByRole('checkbox', { name: maskLabel })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: maskLabel })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: imageLabel, exact: true }));
    expect(screen.getByRole('checkbox', { name: strengthLabel })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: strengthLabel })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ apiProtocol: 'openai-chat', capabilities: { 'gpt-image-1': expect.objectContaining({ imageToImage: false, strength: false, maskEditing: false }) } })));
  });
  it('shows the existing implicit mask capability for legacy image-editing channels', () => {
    render(<ProviderEditor initial={provider({ capabilities: { 'gpt-image-1': { textToImage: true, imageToImage: true, strength: false } } })} group="image" onSave={vi.fn()} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByRole('checkbox', { name: maskLabel })).toBeChecked();
  });
  it('does not show editable capability checkboxes for built-in providers', () => {
    render(<ProviderEditor initial={provider({ kind: 'built-in', provider: 'openai' })} group="image" onSave={vi.fn()} onDelete={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByRole('checkbox', { name: imageLabel, exact: true })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: maskLabel })).toBeNull();
  });
  it('imports explicit Sub2API editing capabilities and resets them for another candidate', async () => {
    api.syncConfig.mockResolvedValue({ baseUrl: 'https://sub.test', userId: 7, adminKey: '', adminKeyConfigured: true, models: [], catalog: [
      { id: 'binding-a', model: 'image-a', keyName: 'key-a', suggestedGroup: 'image' }, { id: 'binding-b', model: 'image-b', keyName: 'key-b', suggestedGroup: 'image' },
    ] });
    api.importModel.mockResolvedValue({ group: 'image', model: 'image-a' });
    render(<Sub2ApiSection onImported={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /image-a key-a/ }));
    expect(screen.getByRole('checkbox', { name: imageLabel, exact: true })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: maskLabel })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: imageLabel, exact: true }));
    fireEvent.click(screen.getByRole('checkbox', { name: strengthLabel }));
    fireEvent.click(screen.getByRole('checkbox', { name: maskLabel }));
    expect(screen.getByText(warning)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '添加到绘图模型' }));
    await waitFor(() => expect(api.importModel).toHaveBeenCalledWith(expect.objectContaining({ bindingId: 'binding-a', imageToImage: true, strength: true, maskEditing: true })));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '调用协议' })).toBeEnabled());
    fireEvent.change(screen.getByRole('combobox', { name: '调用协议' }), { target: { value: 'openai-chat' } });
    expect(screen.getByRole('checkbox', { name: maskLabel })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: maskLabel })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /image-b key-b/ }));
    for (const label of [imageLabel, strengthLabel, maskLabel]) expect(screen.getByRole('checkbox', { name: label, exact: true })).not.toBeChecked();
  });
});
