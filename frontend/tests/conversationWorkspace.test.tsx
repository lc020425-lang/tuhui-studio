import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGenerateStore, useUserStore } from '../src/store';
import { handOffAsset } from '../src/services/assetHandoff';
const api = vi.hoisted(() => ({ providers: vi.fn(), videoProviders: vi.fn(), config: vi.fn(), generate: vi.fn(), status: vi.fn(), scenes: vi.fn(), skills: vi.fn(), profile: vi.fn(), lookup: vi.fn(), promptOptions: vi.fn() }));
vi.mock('../src/api', async original => ({ ...await original<typeof ActualApi>(), getImageModelProviders: api.providers, getVideoModelProviders: api.videoProviders, getPublicSiteConfig: api.config, generate: api.generate, getGenerateStatus: api.status, getAgentSkills: api.skills, getCurrentUser: api.profile, getGenerationByIdempotencyKey: api.lookup, getPromptOptions: api.promptOptions }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
import { WorkspacePage } from '../src/pages/WorkspacePage';
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useUserStore.getState().setAuth('conversation-token', 'conversation-user');
  useUserStore.getState().applyProfile('conversation-token', { id: 'conversation-owner', username: 'conversation-user', permissions });
  useGenerateStore.getState().createTask('对话测试');
  useGenerateStore.getState().setParams({ prompt: '一只坐在窗边的猫', productName: '保温杯 A102', creationMode: 'hero', outputResolution: undefined, outputQuality: undefined, outputBackground: undefined, outputInputFidelity: undefined, outputModeration: undefined, provider: 'test', model: 'image', count: 1, aspectRatio: '1:1', customAspectRatio: undefined });
  sessionStorage.setItem('ai-draw-hello-seen:conversation-user', '1');
  api.providers.mockResolvedValue([{ provider: 'test', label: '测试渠道', models: ['image'], aspectRatios: { image: ['1:1', '16:9'] }, imageOptions: { image: { resolutions: ['1k', '2k', '4k'], qualities: ['low', 'medium', 'high'] } }, capabilities: { image: { textToImage: true, imageToImage: true, strength: false } } }]);
  api.videoProviders.mockResolvedValue([]);
  api.config.mockResolvedValue({}); api.skills.mockResolvedValue([]); api.generate.mockResolvedValue({ id: 'conversation-image', pending: true });
  api.status.mockResolvedValue({ id: 'conversation-image', status: 'running', phase: 'generate', imageUrl: '' });
  api.profile.mockResolvedValue({ id: 'conversation-owner', username: 'conversation-user', permissions });
  api.promptOptions.mockResolvedValue({ scenes: {}, categories: {}, styles: {}, productUnderstanding: { enabled: false, available: false } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useUserStore.getState().logout(); });
async function ready() {
  render(<MemoryRouter><WorkspacePage /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled());
}
describe('GPT 电商工坊聚焦与双引擎分治', () => {
  it('removes the redundant 对话生图 tab and routes Gemini channels to Gemini 创意工坊', async () => {
    api.providers.mockResolvedValue([
      { provider: 'custom-gemini', label: 'Gemini', apiProtocol: 'gemini', models: ['gemini-nano-banana-2.1'], aspectRatios: { 'gemini-nano-banana-2.1': ['1:1'] }, capabilities: { 'gemini-nano-banana-2.1': { textToImage: true, imageToImage: true, strength: false } } },
      { provider: 'custom-gpt', label: 'gpt新生图', apiProtocol: 'openai-images', models: ['gpt-image-2.6'], aspectRatios: { 'gpt-image-2.6': ['1:1', '3:4'] }, imageOptions: { 'gpt-image-2.6': { resolutions: ['1k', '2k', '4k'], qualities: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] } }, capabilities: { 'gpt-image-2.6': { textToImage: true, imageToImage: true, strength: false } } },
    ]);
    useGenerateStore.getState().setParams({ provider: '', model: '' });
    await ready();
    expect(screen.queryByRole('group', { name: '商品出图方式' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '对话生图', exact: true })).not.toBeInTheDocument();
    const modelSelect = screen.getByRole('combobox', { name: '模型与供应商' });
    const optionTexts = within(modelSelect).getAllByRole('option').map(o => o.textContent);
    expect(optionTexts.some(t => t?.includes('gpt-image-2.6'))).toBe(true);
    expect(optionTexts.some(t => t?.includes('gemini-nano-banana'))).toBe(false);
    expect(screen.getByRole('link', { name: /前往 Gemini 创意工坊/ })).toHaveAttribute('href', '/gemini-studio');
  });

  it('applies GPT e-commerce presets to configure transparent PNG, high fidelity, and xhigh quality', async () => {
    api.providers.mockResolvedValue([
      { provider: 'custom-gpt', label: 'gpt新生图', apiProtocol: 'openai-images', models: ['gpt-image-2.6'], aspectRatios: { 'gpt-image-2.6': ['1:1', '3:4'] }, imageOptions: { 'gpt-image-2.6': { resolutions: ['1k', '2k', '4k'], qualities: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] } }, capabilities: { 'gpt-image-2.6': { textToImage: true, imageToImage: true, strength: false } } },
    ]);
    useGenerateStore.getState().setParams({ provider: 'custom-gpt', model: 'gpt-image-2.6', prompt: '陶瓷保温杯' });
    await ready();
    const strip = screen.getByRole('group', { name: 'GPT 电商快捷场景' });
    const cutoutBtn = within(strip).getByRole('button', { name: /透明底免抠素材/ });
    fireEvent.click(cutoutBtn);
    expect(cutoutBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('GPT-Image 原生')).toBeInTheDocument();
    expect(useGenerateStore.getState().params).toMatchObject({
      prompt: '陶瓷保温杯',
      outputBackground: 'transparent',
      outputFormat: 'png',
      outputInputFidelity: 'high',
      outputQuality: 'xhigh',
    });
    const apparelBtn = within(strip).getByRole('button', { name: /服饰模特防误拒/ });
    fireEvent.click(apparelBtn);
    expect(apparelBtn).toHaveAttribute('aria-pressed', 'true');
    expect(cutoutBtn).toHaveAttribute('aria-pressed', 'false');
    expect(useGenerateStore.getState().params).toMatchObject({
      outputModeration: 'low',
      outputInputFidelity: 'high',
      outputQuality: 'high',
      aspectRatio: '3:4',
    });
  });

  it('accepts an image handoff from Gemini 创意工坊 or gallery as a reference image', async () => {
    handOffAsset('conversation-owner', 'workspace', {
      imageDataUrl: 'data:image/png;base64,aGVsbG8=',
      prompt: '保留瓶身文字做透明底素材',
    });
    await ready();
    await waitFor(() => {
      expect(useGenerateStore.getState().mode).toBe('img2img');
      expect(useGenerateStore.getState().params.sourceImages).toEqual(['data:image/png;base64,aGVsbG8=']);
      expect(useGenerateStore.getState().params.prompt).toBe('保留瓶身文字做透明底素材');
    });
  });

  it('直接显示输出格式且非 GPT 模型不提交背景和固定种子', async () => {
    useGenerateStore.getState().setParams({ outputFormat: 'webp', outputCompression: 64 });
    await ready();
    expect(screen.getByRole('combobox', { name: '输出格式' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '高级参数' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '背景' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('种子')).not.toBeInTheDocument();
    const saved = { ...useGenerateStore.getState().params, outputBackground: 'transparent' as const, outputSeedRandom: false, outputSeed: 123 };
    act(() => { useGenerateStore.setState({ params: saved }); });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ outputFormat: 'webp', outputCompression: 64 });
    expect(api.generate.mock.calls[0][0]).not.toHaveProperty('background');
    expect(api.generate.mock.calls[0][0]).not.toHaveProperty('seed');
  });

  it('replaces a retired logical selection with a real supplier while keeping the prompt', async () => {
    useGenerateStore.getState().setParams({ provider: 'logical', model: 'old-model-alias' });
    await ready();
    await waitFor(() => expect(useGenerateStore.getState().params.provider).toBe('test'));
    expect(useGenerateStore.getState().params.model).toBe('image');
    expect(screen.getByRole('textbox', { name: '绘图提示词' })).toHaveValue('一只坐在窗边的猫');
    expect(api.generate).not.toHaveBeenCalled();
  });
  it.each([['1k', 'low'], ['2k', 'medium'], ['4k', 'high']])('sends each user-selected output tier %s and quality %s', async (resolution, quality) => {
    await ready();
    fireEvent.change(screen.getByRole('combobox', { name: '清晰度', exact: true }), { target: { value: resolution } });
    fireEvent.change(screen.getByRole('combobox', { name: '画质', exact: true }), { target: { value: quality } });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ resolution, quality, prompt: '一只坐在窗边的猫' });
  });
  it('keeps settings with a user task and isolates another account', async () => {
    await ready();
    fireEvent.change(screen.getByRole('combobox', { name: '清晰度', exact: true }), { target: { value: '2k' } });
    fireEvent.change(screen.getByRole('combobox', { name: '画质', exact: true }), { target: { value: 'high' } });
    act(() => { useGenerateStore.getState().createTask(); });
    expect(useGenerateStore.getState().params).toMatchObject({ outputResolution: '2k', outputQuality: 'high' });
    act(() => { useUserStore.getState().setAuth('other-token', 'other-output-user'); useUserStore.getState().applyProfile('other-token', { id: 'other-output-owner', username: 'other-output-user', permissions }); });
    expect(useGenerateStore.getState().params.outputResolution).toBeUndefined();
    expect(useGenerateStore.getState().params.outputQuality).toBeUndefined();
  });
  it('keeps previous results when another batch prompt is submitted', async () => {
    const previous = useGenerateStore.getState().activeTaskId;
    act(() => { useGenerateStore.getState().setTaskResults(previous, [{ id: 'earlier-image', imageUrl: '/uploads/earlier.png', status: 'completed' }]); });
    await ready(); fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(useGenerateStore.getState().activeTaskId).not.toBe(previous);
    expect(useGenerateStore.getState().tasks.find(task => task.id === previous)?.results[0].id).toBe('earlier-image');
  });
});
