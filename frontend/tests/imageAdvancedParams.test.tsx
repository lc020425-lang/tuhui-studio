import type * as ActualApi from '../src/api';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicProvider } from '../src/api';
import { ImageOutputControls } from '../src/components/workspace/ImageOutputControls';
import { useGenerateStore, useUserStore } from '../src/store';

// 在 API 模块创建 axios 实例前安装离线适配器，覆盖真实请求标准化路径。
const net = vi.hoisted(() => ({ handler: (_config: { url?: string; data?: string }) => ({}) as unknown }));
vi.mock('../src/api', async original => {
  const axios = (await import('axios')).default;
  axios.defaults.adapter = async config => ({
    config, status: 200, statusText: 'OK', headers: {},
    data: await net.handler(config as { url?: string; data?: string }),
  });
  return original<typeof ActualApi>();
});
// jsdom 不绘制 canvas，此处只模拟编辑器交付的同尺寸 PNG 蒙版。
const editor = vi.hoisted(() => ({
  payload: {
    prompt: '把选中区域改成蓝色', maskDataUrl: 'blue-overlay',
    inpaintMaskDataUrl: 'data:image/png;base64,bWFzaw==', width: 800, height: 1000, generate: true,
  },
}));
vi.mock('../src/components/mask/ImageMaskEditor', () => ({
  ImageMaskEditor: ({ dataUrl, busy, generateDisabled, onConfirm, controls }: {
    dataUrl: string; busy: boolean; generateDisabled: boolean; controls: ReactNode;
    onConfirm: (edit: typeof editor.payload) => void;
  }) => <div>
    <img src={dataUrl} alt="测试原图" />{controls}
    <button disabled={busy || generateDisabled || !dataUrl} onClick={() => onConfirm(editor.payload)}>提交蒙版</button>
  </div>,
}));
vi.mock('../src/services/referenceImages', () => ({
  isAcceptedReferenceType: () => true,
  toReferenceDataUrl: async (source: string) => source,
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import * as api from '../src/api';
import { MaskEditPage } from '../src/pages/MaskEditPage';
import { handOffToMaskEdit } from '../src/services/maskEdit';

const OPENAI_TOKENS = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const provider25: PublicProvider = {
  provider: 'sub2api', models: ['gpt-image-2.5'],
  imageOptions: { 'gpt-image-2.5': { resolutions: [], qualities: [...OPENAI_TOKENS] } },
};
const provider26: PublicProvider = {
  provider: 'sub2api', models: ['gpt-image-2.6', 'gpt-image-2.6-flare'],
  imageOptions: { 'gpt-image-2.6': { resolutions: [], qualities: [] }, 'gpt-image-2.6-flare': { resolutions: [], qualities: [] } },
};
const provider2: PublicProvider = {
  provider: 'sub2api', models: ['gpt-image-2'],
  imageOptions: { 'gpt-image-2': { resolutions: [], qualities: [...OPENAI_TOKENS] } },
};
const unrestricted25: PublicProvider = {
  provider: 'sub2api', models: ['gpt-image-2.5'],
  imageOptions: { 'gpt-image-2.5': { resolutions: [], qualities: [] } },
};
const maskProvider: PublicProvider = {
  provider: 'sub2api', label: 'OpenAI 图像', models: ['gpt-image-2.5'],
  capabilities: { 'gpt-image-2.5': { textToImage: true, imageToImage: true, strength: false, maskEditing: true } },
  aspectRatios: { 'gpt-image-2.5': ['1:1', '4:5'] },
};
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
const legacyPreferences = { outputBackground: 'transparent' as const, outputSeedRandom: false, outputSeed: 20261029 };
const removedSeedKeys = ['outputSeed', 'outputSeedRandom'];
const quality = () => screen.getByRole('combobox', { name: '画质', exact: true });
const format = () => screen.getByRole('combobox', { name: '输出格式' });
const background = () => screen.getByRole('combobox', { name: '背景' });
const fidelity = () => screen.getByRole('combobox', { name: '参考保真' });
const moderation = () => screen.getByRole('combobox', { name: '审核档位' });
const values = (element: HTMLElement) => within(element).getAllByRole('option').map(option => (option as HTMLOptionElement).value);
const submitted: Array<Record<string, unknown>> = [];

beforeEach(() => {
  submitted.length = 0;
  localStorage.clear();
  editor.payload = { ...editor.payload, inpaintMaskDataUrl: 'data:image/png;base64,bWFzaw==', width: 800, height: 1000 };
  useUserStore.getState().logout();
  useGenerateStore.getState().setParams({
    prompt: '一只坐在窗边的猫', provider: 'sub2api', model: 'gpt-image-2.5',
    outputResolution: undefined, outputQuality: undefined,
    outputFormat: undefined, outputCompression: undefined,
    outputBackground: undefined, outputInputFidelity: undefined, outputModeration: undefined,
  });
  net.handler = config => {
    const url = String(config.url || '');
    if (url.includes('/config/providers/image')) return [maskProvider];
    if (url.includes('/config/site')) return { default_provider: 'sub2api', default_model: 'gpt-image-2.5' };
    if (url.includes('/generate/status/')) return { id: 'mask-job', status: 'completed', imageUrl: '/uploads/mask-result.png', error: null, duration: 1200 };
    if (url.endsWith('/generate')) {
      submitted.push(JSON.parse(String(config.data)));
      return { id: 'mask-job', imageUrl: '', duration: 0, pending: true };
    }
    if (url.includes('/user-auth/me')) return { id: 'owner', username: 'owner', permissions };
    return {};
  };
});
afterEach(() => { cleanup(); useUserStore.getState().logout(); });

const mountMaskPage = () => {
  useUserStore.getState().setAuth('mask-token', 'owner');
  useUserStore.getState().applyProfile('mask-token', { id: 'owner', username: 'owner', permissions });
  handOffToMaskEdit('owner', { dataUrl: 'data:image/png;base64,c291cmNl', title: '原图' });
  return render(<MemoryRouter><MaskEditPage /></MemoryRouter>);
};
const submitMask = async () => {
  const button = await screen.findByRole('button', { name: '提交蒙版' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(submitted.length).toBe(1));
  return submitted[0];
};
const expectSimplifiedControls = () => {
  expect(format()).toBeVisible();
  expect(screen.queryByRole('button', { name: '高级参数' })).not.toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: '随机种子' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('种子')).not.toBeInTheDocument();
};

describe('出图参数与 GPT-Image 原生能力', () => {
  it('2.5 与 2.6 提供 xhigh/max，2 保持四档，其余模型保留原有枚举', () => {
    const view = render(<ImageOutputControls provider={provider25} />);
    expect(values(quality())).toEqual(['', ...OPENAI_TOKENS]);
    act(() => { useGenerateStore.getState().setParams({ model: 'gpt-image-2.6' }); });
    view.rerender(<ImageOutputControls provider={provider26} />);
    expect(values(quality())).toEqual(['', ...OPENAI_TOKENS]);
    act(() => { useGenerateStore.getState().setParams({ model: 'gpt-image-2.6-flare' }); });
    view.rerender(<ImageOutputControls provider={provider26} />);
    expect(values(quality())).toEqual(['', ...OPENAI_TOKENS]);
    act(() => { useGenerateStore.getState().setParams({ model: 'gpt-image-2' }); });
    view.rerender(<ImageOutputControls provider={provider2} />);
    expect(values(quality())).toEqual(['', 'auto', 'low', 'medium', 'high']);
    const legacy: PublicProvider = { provider: 'openai', models: ['dall-e-3'], imageOptions: { 'dall-e-3': { resolutions: [], qualities: ['low', 'standard'] } } };
    act(() => { useGenerateStore.getState().setParams({ provider: 'openai', model: 'dall-e-3' }); });
    view.rerender(<ImageOutputControls provider={legacy} />);
    expect(values(quality())).toEqual(['', 'low', 'standard']);
    expect(screen.queryByRole('combobox', { name: '背景' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '参考保真' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '审核档位' })).not.toBeInTheDocument();
  });

  it('管理员画质列表为空时使用模型能力全集', () => {
    render(<ImageOutputControls provider={unrestricted25} />);
    expect(values(quality())).toEqual(['', ...OPENAI_TOKENS]);
    expect(api.imageOutputChoices(unrestricted25, 'gpt-image-2.5', { outputQuality: 'max' })).toEqual({ quality: 'max' });
    expect(api.imageOutputChoices(provider26, 'gpt-image-2.6', { outputQuality: 'xhigh' })).toEqual({ quality: 'xhigh' });
    const legacyEmpty: PublicProvider = { provider: 'openai', models: ['dall-e-3'], imageOptions: { 'dall-e-3': { resolutions: [], qualities: [] } } };
    expect(api.imageQualityOptions(legacyEmpty, 'dall-e-3')).toEqual([]);
  });

  it('切换到 2 后清除仅 2.5/2.6 支持的画质', () => {
    const view = render(<ImageOutputControls provider={provider25} />);
    fireEvent.change(quality(), { target: { value: 'xhigh' } });
    act(() => { useGenerateStore.getState().setParams({ model: 'gpt-image-2' }); });
    view.rerender(<ImageOutputControls provider={provider2} />);
    expect(useGenerateStore.getState().params.outputQuality).toBeUndefined();
  });

  it.each([false, true])('GPT-Image 直接显示格式、背景、参考保真与审核档位，无种子和折叠菜单（标签模式=%s）', labels => {
    render(<ImageOutputControls labels={labels} provider={provider25} />);
    expectSimplifiedControls();
    expect(values(format())).toEqual(['', 'png', 'jpeg', 'webp']);
    expect(format()).toHaveValue('');
    expect(values(background())).toEqual(['', 'transparent', 'opaque', 'auto']);
    expect(values(fidelity())).toEqual(['', 'high', 'low']);
    expect(values(moderation())).toEqual(['', 'low', 'auto']);
  });

  it('透明底与 JPEG 自动互斥，确保不会发出非法组合', () => {
    render(<ImageOutputControls provider={provider25} />);
    fireEvent.change(format(), { target: { value: 'jpeg' } });
    fireEvent.change(screen.getByLabelText('压缩率'), { target: { value: '80' } });
    fireEvent.change(background(), { target: { value: 'transparent' } });
    expect(useGenerateStore.getState().params).toMatchObject({
      outputBackground: 'transparent',
      outputFormat: 'png',
      outputCompression: undefined,
    });
    fireEvent.change(format(), { target: { value: 'jpeg' } });
    expect(useGenerateStore.getState().params.outputBackground).toBeUndefined();
  });

  it('压缩率仅 JPEG/WebP 显示，切回 PNG 时清空', () => {
    render(<ImageOutputControls provider={provider25} />);
    expect(screen.queryByLabelText('压缩率')).not.toBeInTheDocument();
    fireEvent.change(format(), { target: { value: 'jpeg' } });
    fireEvent.change(screen.getByLabelText('压缩率'), { target: { value: '85' } });
    fireEvent.change(format(), { target: { value: 'webp' } });
    expect(screen.getByLabelText('压缩率')).toHaveValue(85);
    fireEvent.change(format(), { target: { value: 'png' } });
    expect(screen.queryByLabelText('压缩率')).not.toBeInTheDocument();
    expect(useGenerateStore.getState().params.outputCompression).toBeUndefined();
  });

  it('非法压缩率标记错误且不会进入请求参数，0 和 100 均有效', () => {
    render(<ImageOutputControls provider={provider25} />);
    fireEvent.change(format(), { target: { value: 'webp' } });
    const input = screen.getByLabelText('压缩率');
    for (const value of ['-1', '1.5', '101']) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(api.imageAdvancedChoices(useGenerateStore.getState().params)).toEqual({ outputFormat: 'webp' });
    }
    for (const value of ['0', '100']) {
      fireEvent.change(input, { target: { value } });
      expect(input).not.toHaveAttribute('aria-invalid');
      expect(api.imageAdvancedChoices(useGenerateStore.getState().params)).toEqual({ outputFormat: 'webp', outputCompression: Number(value) });
    }
    fireEvent.change(input, { target: { value: '' } });
    expect(api.imageAdvancedChoices(useGenerateStore.getState().params)).toEqual({ outputFormat: 'webp' });
  });

  it('未填写的字段完全没有键', async () => {
    expect(api.imageAdvancedChoices({})).toEqual({});
    await api.generate({ prompt: 'p', provider: 'sub2api', model: 'gpt-image-2.5', aspectRatio: '1:1', ...api.imageOutputChoices(provider25, 'gpt-image-2.5', {}) });
    for (const key of ['background', 'inputFidelity', 'moderation', 'outputFormat', 'outputCompression', 'seed']) expect(submitted[0]).not.toHaveProperty(key);
  });

  it('GPT-Image 透传背景、参考保真与审核档位，非 GPT 模型自动忽略', async () => {
    const saved = {
      ...legacyPreferences,
      outputInputFidelity: 'high' as const,
      outputModeration: 'low' as const,
      outputFormat: 'jpeg' as const,
      outputCompression: 80,
    };
    // 无 model（如蒙版页）或非 GPT 模型不附带 GPT 专属参数。
    expect(api.imageAdvancedChoices(saved)).toEqual({ outputFormat: 'jpeg', outputCompression: 80 });
    expect(api.imageOutputChoices(undefined, 'gemini-3-pro-image', saved)).toEqual({ outputFormat: 'jpeg', outputCompression: 80 });

    // GPT-Image 自动把 transparent + jpeg 纠正为 png，并透传高保真与宽松审核。
    const choices = api.imageOutputChoices(provider26, 'gpt-image-2.6', saved);
    expect(choices).toEqual({
      outputFormat: 'png',
      background: 'transparent',
      inputFidelity: 'high',
      moderation: 'low',
    });
    await api.generate({ prompt: 'p', provider: 'sub2api', model: 'gpt-image-2.6', aspectRatio: '1:1', ...choices });
    expect(submitted[0]).toMatchObject({
      outputFormat: 'png',
      background: 'transparent',
      inputFidelity: 'high',
      moderation: 'low',
    });
    expect(submitted[0]).not.toHaveProperty('seed');
  });

  it('API 标准化校验透明底不能搭配 JPEG', () => {
    expect(() => api.generate({
      prompt: 'p', provider: 'sub2api', model: 'gpt-image-2.6', aspectRatio: '1:1',
      background: 'transparent', outputFormat: 'jpeg',
    })).toThrow(/透明背景仅支持 PNG 或 WebP/);
    expect(submitted).toHaveLength(0);
  });

  it('恢复所有历史任务时移除已废弃固定种子，保留合法 GPT 背景与其余参数', () => {
    const state = useGenerateStore.getState();
    const task = state.tasks[0];
    const savedTask = {
      ...task, name: '历史任务', status: 'completed' as const,
      params: { ...task.params, ...legacyPreferences, prompt: '保留提示词', outputFormat: 'webp' as const, outputCompression: 75 },
      results: [{ id: 'saved-image', status: 'completed' as const, imageUrl: '/uploads/saved.webp', kept: true }],
    };
    const other = { ...savedTask, id: 'other-task', name: '另一任务' };
    const restored = useGenerateStore.persist.getOptions().merge!({ tasks: [savedTask, other], activeTaskId: savedTask.id }, state);
    expect(restored.tasks).toHaveLength(2);
    for (const recovered of restored.tasks) {
      expect(recovered.params).toMatchObject({ prompt: '保留提示词', outputFormat: 'webp', outputCompression: 75, outputBackground: 'transparent' });
      expect(recovered.results).toEqual(savedTask.results);
      for (const key of removedSeedKeys) expect(recovered.params).not.toHaveProperty(key);
    }
    const persisted = useGenerateStore.persist.getOptions().partialize!({ ...state, tasks: [savedTask] });
    for (const key of removedSeedKeys) expect(persisted.tasks[0].params).not.toHaveProperty(key);
    expect(persisted.tasks[0].results).toEqual(savedTask.results);
  });

  it('更新参数时清理旧固定种子偏好，并把格式、压缩率与 GPT 参数保留到当前任务', () => {
    const state = useGenerateStore.getState();
    useGenerateStore.setState({ params: { ...state.params, ...legacyPreferences } });
    render(<ImageOutputControls provider={provider25} />);
    fireEvent.change(format(), { target: { value: 'webp' } });
    fireEvent.change(screen.getByLabelText('压缩率'), { target: { value: '90' } });
    fireEvent.change(fidelity(), { target: { value: 'high' } });
    fireEvent.change(moderation(), { target: { value: 'low' } });
    const updated = useGenerateStore.getState();
    for (const key of removedSeedKeys) expect(updated.params).not.toHaveProperty(key);
    expect(updated.tasks.find(task => task.id === updated.activeTaskId)?.params).toMatchObject({
      outputFormat: 'webp',
      outputCompression: 90,
      outputBackground: 'transparent',
      outputInputFidelity: 'high',
      outputModeration: 'low',
    });
  });

  it('蒙版页默认直接显示格式，提交不带未填写的参数', async () => {
    mountMaskPage();
    expectSimplifiedControls();
    expect(screen.queryByRole('combobox', { name: '背景' })).not.toBeInTheDocument();
    const payload = await submitMask();
    for (const key of ['background', 'outputFormat', 'outputCompression', 'seed']) expect(payload).not.toHaveProperty(key);
    expect(payload).toMatchObject({
      provider: 'sub2api', model: 'gpt-image-2.5', maskMode: 'guided',
      sourceImage: 'data:image/png;base64,c291cmNl', mask: 'data:image/png;base64,bWFzaw==', customAspectRatio: '4:5',
    });
  });

  it('蒙版提交保留格式、压缩率和幂等键，不附带背景与固定种子', async () => {
    mountMaskPage();
    await screen.findByRole('option', { name: /gpt-image-2\.5/ });
    act(() => {
      useGenerateStore.setState({ params: { ...useGenerateStore.getState().params, ...legacyPreferences, outputFormat: 'jpeg', outputCompression: 60 } });
    });
    expect(within(format()).getByRole('option', { name: 'JPEG' })).toBeEnabled();
    const payload = await submitMask();
    expect(payload).toMatchObject({ outputFormat: 'jpeg', outputCompression: 60, maskMode: 'guided' });
    expect(payload).not.toHaveProperty('background');
    expect(payload).not.toHaveProperty('seed');
    expect(payload).toHaveProperty('idempotencyKey');
  });

  it('蒙版不是 PNG 时在前端阻止提交', async () => {
    editor.payload.inpaintMaskDataUrl = 'data:image/jpeg;base64,bWFzaw==';
    mountMaskPage();
    const button = await screen.findByRole('button', { name: '提交蒙版' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('蒙版必须是 PNG 图片');
    expect(submitted).toHaveLength(0);
  });

  it('识别 Codex 生图模型并提供四档画质', () => {
    for (const codexModel of ['codex-gpt-image-2', 'plus-codex-gpt-image-2', 'team-codex-gpt-image-2', 'pro-codex-gpt-image-2', 'openai/codex-gpt-image-2']) {
      expect(api.isCodexImageModel(codexModel)).toBe(true);
      expect(api.isOpenAIImageModel(codexModel)).toBe(true);
      expect(api.modelQualityTokens(codexModel)).toEqual(['auto', 'low', 'medium', 'high']);
    }
    const codexProvider: PublicProvider = { provider: 'chatgpt2api', models: ['codex-gpt-image-2'] };
    act(() => { useGenerateStore.getState().setParams({ provider: 'chatgpt2api', model: 'codex-gpt-image-2' }); });
    render(<ImageOutputControls provider={codexProvider} />);
    expect(values(quality())).toEqual(['', 'auto', 'low', 'medium', 'high']);
    expect(values(format())).toEqual(['', 'png', 'jpeg', 'webp']);
  });

  it('gpt-image-2.6 及 gifModels 开放 GIF 帧数与帧间隔，切换到非 GIF 模型自动回退 PNG', async () => {
    act(() => { useGenerateStore.getState().setParams({ provider: 'sub2api', model: 'gpt-image-2.6' }); });
    const view = render(<ImageOutputControls provider={provider26} />);
    expect(values(format())).toEqual(['', 'png', 'jpeg', 'webp', 'gif']);

    fireEvent.change(format(), { target: { value: 'gif' } });
    const frameInput = screen.getByLabelText('帧数');
    const durationInput = screen.getByLabelText('帧间隔 (ms)');
    fireEvent.change(frameInput, { target: { value: '121' } });
    expect(frameInput).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(frameInput, { target: { value: '12' } });
    expect(frameInput).not.toHaveAttribute('aria-invalid');
    fireEvent.change(durationInput, { target: { value: '5' } });
    expect(durationInput).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(durationInput, { target: { value: '120' } });
    expect(durationInput).not.toHaveAttribute('aria-invalid');

    const choices = api.imageOutputChoices(provider26, 'gpt-image-2.6', useGenerateStore.getState().params);
    expect(choices).toEqual({ outputFormat: 'gif', frameCount: 12, frameDurationMs: 120 });
    await api.generate({ prompt: 'p', provider: 'sub2api', model: 'gpt-image-2.6', aspectRatio: '1:1', ...choices });
    expect(submitted[0]).toMatchObject({ outputFormat: 'gif', frameCount: 12, frameDurationMs: 120 });

    act(() => { useGenerateStore.getState().setParams({ model: 'gpt-image-2.5' }); });
    view.rerender(<ImageOutputControls provider={provider25} />);
    await waitFor(() => expect(useGenerateStore.getState().params.outputFormat).toBe('png'));
    expect(useGenerateStore.getState().params.outputFrameCount).toBeUndefined();
    expect(useGenerateStore.getState().params.outputFrameDurationMs).toBeUndefined();
    expect(values(format())).toEqual(['', 'png', 'jpeg', 'webp']);
  });

  it('蒙版页开放画质选择并透传后端真实错误信息', async () => {
    mountMaskPage();
    const maskQuality = await screen.findByRole('combobox', { name: '画质' });
    fireEvent.change(maskQuality, { target: { value: 'high' } });
    const payload = await submitMask();
    expect(payload).toMatchObject({ quality: 'high', maskMode: 'guided' });

    cleanup();
    net.handler = config => {
      const url = String(config.url || '');
      if (url.includes('/config/providers/image')) return [maskProvider];
      if (url.includes('/config/site')) return { default_provider: 'sub2api', default_model: 'gpt-image-2.5' };
      if (url.endsWith('/generate')) {
        throw Object.assign(new Error('HTTP 503'), {
          response: { status: 503, data: { publicError: '当前生图通道账号池繁忙，暂无可用账号' } },
        });
      }
      if (url.includes('/user-auth/me')) return { id: 'owner', username: 'owner', permissions };
      return {};
    };
    mountMaskPage();
    const button = await screen.findByRole('button', { name: '提交蒙版' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('当前生图通道账号池繁忙，暂无可用账号');
  });
});
