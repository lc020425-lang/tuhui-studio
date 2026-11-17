import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGenerateStore, useUserStore } from '../src/store';
const api = vi.hoisted(() => ({ providers: vi.fn(), config: vi.fn(), generate: vi.fn(), status: vi.fn(), scenes: vi.fn(), skills: vi.fn(), profile: vi.fn(), lookup: vi.fn(), promptOptions: vi.fn() }));
vi.mock('../src/api', async original => ({ ...await original<typeof ActualApi>(), getImageModelProviders: api.providers, getPublicSiteConfig: api.config, generate: api.generate, getGenerateStatus: api.status, getAgentSkills: api.skills, getCurrentUser: api.profile, getGenerationByIdempotencyKey: api.lookup, getPromptOptions: api.promptOptions }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
import { WorkspacePage } from '../src/pages/WorkspacePage';
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useUserStore.getState().setAuth('conversation-token', 'conversation-user');
  useUserStore.getState().applyProfile('conversation-token', { id: 'conversation-owner', username: 'conversation-user', permissions });
  useGenerateStore.getState().createTask('对话测试');
  useGenerateStore.getState().setParams({ prompt: '一只坐在窗边的猫', productName: '保温杯 A102', creationMode: 'hero', outputResolution: undefined, outputQuality: undefined, provider: 'test', model: 'image', count: 1, aspectRatio: '1:1', customAspectRatio: undefined });
  sessionStorage.setItem('ai-draw-hello-seen:conversation-user', '1');
  api.providers.mockResolvedValue([{ provider: 'test', label: '测试渠道', models: ['image'], aspectRatios: { image: ['1:1', '16:9'] }, imageOptions: { image: { resolutions: ['1k', '2k', '4k'], qualities: ['low', 'medium', 'high'] } }, capabilities: { image: { textToImage: true, imageToImage: true, strength: false } } }]);
  api.config.mockResolvedValue({}); api.skills.mockResolvedValue([]); api.generate.mockResolvedValue({ id: 'conversation-image', pending: true });
  api.status.mockResolvedValue({ id: 'conversation-image', status: 'running', phase: 'generate', imageUrl: '' });
  api.profile.mockResolvedValue({ id: 'conversation-owner', username: 'conversation-user', permissions });
  api.promptOptions.mockResolvedValue({ scenes: {}, categories: {}, styles: {}, productUnderstanding: { enabled: false, available: false } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useUserStore.getState().logout(); });
async function ready() {
  render(<WorkspacePage />);
  fireEvent.click(screen.getByRole('button', { name: '对话生图', exact: true }));
  await waitFor(() => expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled());
}
describe('conversation image generation inside 商品出图', () => {
  it('defaults to 商品创作 first and switches cleanly to 对话生图', async () => {
    render(<WorkspacePage />);
    const switcher = screen.getByRole('group', { name: '商品出图方式' });
    const buttons = Array.from(switcher.querySelectorAll('button'));
    expect(buttons.map(button => button.textContent)).toEqual(['商品创作', '对话生图']);
    expect(screen.getByRole('button', { name: '商品创作', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByRole('region', { name: '商品出图设置' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled());
  });
  it('直接显示输出格式且不提交历史背景和固定种子', async () => {
    useGenerateStore.getState().setParams({ outputFormat: 'webp', outputCompression: 64 });
    await ready();
    expect(screen.getByRole('combobox', { name: '输出格式' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '高级参数' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '背景' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('种子')).not.toBeInTheDocument();
    const saved = { ...useGenerateStore.getState().params, outputBackground: 'transparent', outputSeedRandom: false, outputSeed: 123 };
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
  it('opens the original conversation composer and sends the prompt without product constraints', async () => {
    await ready();
    expect(screen.getByRole('button', { name: '对话生图', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('checkbox', { name: '多模态多场景提示词' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0].prompt).toBe('一只坐在窗边的猫');
    expect(api.generate.mock.calls[0][0].idempotencyKey).toEqual(expect.any(String));
  });
  it('keeps the prompt and task history when switching between conversation and product views', async () => {
    await ready(); const task = useGenerateStore.getState().activeTaskId;
    fireEvent.change(screen.getByRole('textbox', { name: '绘图提示词' }), { target: { value: '新的对话需求' } });
    fireEvent.click(screen.getByRole('button', { name: '商品创作', exact: true }));
    await screen.findByRole('region', { name: '商品出图设置' });
    expect(screen.queryByRole('textbox', { name: /商品名称|SKU/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '出图用途' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '绘图提示词' })).toHaveValue('新的对话需求');
    fireEvent.click(screen.getByRole('button', { name: '对话生图', exact: true }));
    await waitFor(() => expect(screen.getByRole('button', { name: '对话生图', exact: true })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.queryByRole('checkbox', { name: '多模态多场景提示词' })).toBeNull();
    expect(screen.getByRole('textbox', { name: '绘图提示词' })).toHaveValue('新的对话需求');
    expect(useGenerateStore.getState().activeTaskId).toBe(task);
  });
  it('keeps previous results when another conversation prompt is submitted', async () => {
    const previous = useGenerateStore.getState().activeTaskId;
    act(() => { useGenerateStore.getState().setTaskResults(previous, [{ id: 'earlier-image', imageUrl: '/uploads/earlier.png', status: 'completed' }]); });
    await ready(); fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(useGenerateStore.getState().activeTaskId).not.toBe(previous);
    expect(useGenerateStore.getState().tasks.find(task => task.id === previous)?.results[0].id).toBe('earlier-image');
  });
});
