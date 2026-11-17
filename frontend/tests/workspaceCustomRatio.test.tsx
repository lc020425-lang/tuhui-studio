import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGenerateStore, useUserStore } from '../src/store';

const api = vi.hoisted(() => ({ providers: vi.fn(), config: vi.fn(), generate: vi.fn(), promptOptions: vi.fn(), skills: vi.fn(), error: vi.fn() }));
vi.mock('../src/api', async original => ({
  ...await original<typeof ActualApi>(),
  getImageModelProviders: api.providers,
  getPublicSiteConfig: api.config,
  generate: api.generate,
  getPromptOptions: api.promptOptions,
  getAgentSkills: api.skills,
}));
vi.mock('react-hot-toast', () => ({ default: { error: api.error, success: vi.fn() } }));

import { WorkspacePage } from '../src/pages/WorkspacePage';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useUserStore.getState().logout();
  useGenerateStore.getState().createTask('Custom ratio test');
  useGenerateStore.getState().setParams({
    prompt: 'A mountain panorama', creationMode: 'free', provider: 'test-provider', model: 'test-image',
    aspectRatio: '1:1', customAspectRatio: undefined, count: 1, limitFileSize: false,
  });
  api.providers.mockResolvedValue([{
    provider: 'test-provider', displayName: 'Test provider', models: ['test-image'],
    aspectRatios: { 'test-image': ['1:1', '16:9'] },
  }]);
  api.config.mockResolvedValue({});
  api.promptOptions.mockResolvedValue({ scenes: {}, categories: {}, styles: {}, productUnderstanding: { enabled: false, available: false } });
  api.skills.mockResolvedValue([]);
  api.generate.mockRejectedValue(new Error('Submission rejected for test'));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openWorkspace() {
  render(<WorkspacePage />);
  await waitFor(() => expect(screen.getByRole('combobox', { name: '画面比例' })).toBeEnabled());
}

function chooseRatio(value: string) {
  fireEvent.change(screen.getByRole('combobox', { name: '画面比例' }), { target: { value } });
}

function enterCustomRatio(width: string, height: string) {
  fireEvent.change(screen.getByRole('spinbutton', { name: '自定义比例宽' }), { target: { value: width } });
  fireEvent.change(screen.getByRole('spinbutton', { name: '自定义比例高' }), { target: { value: height } });
}

describe('workspace custom image ratio', () => {
  it('ignores the legacy size limit and generates the selected number without retired multi-scene controls', async () => {
    await openWorkspace();
    act(() => { useGenerateStore.getState().setParams({ limitFileSize: true }); });
    expect(screen.queryByRole('checkbox', { name: '限制图片大小（5MB 以下）' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: '多模态多场景提示词' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: '场景数量' })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: '数量' }), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledTimes(2));
    for (const [payload] of api.generate.mock.calls) {
      expect(payload).not.toHaveProperty('limitFileSize');
      expect(payload.prompt).toBe('A mountain panorama');
    }
  });
  it('submits a custom ratio and restores it after switching to another task with a fixed ratio', async () => {
    await openWorkspace();
    const customTaskId = useGenerateStore.getState().activeTaskId;
    chooseRatio('custom');
    enterCustomRatio('21', '9');
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    const customPayload = api.generate.mock.calls[0][0];
    expect(customPayload).toMatchObject({ prompt: 'A mountain panorama', customAspectRatio: '21:9' });
    for (const field of ['aspectRatio', 'width', 'height', 'quality']) expect(customPayload).not.toHaveProperty(field);
    await waitFor(() => expect(useGenerateStore.getState().isGenerating).toBe(false));

    act(() => { useGenerateStore.getState().createTask('Fixed ratio test'); });
    chooseRatio('16:9');
    expect(screen.queryByRole('spinbutton', { name: '自定义比例宽' })).toBeNull();
    expect(useGenerateStore.getState().params.customAspectRatio).toBeUndefined();
    fireEvent.change(screen.getByRole('textbox', { name: '绘图提示词' }), { target: { value: 'A fixed ratio landscape' } });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledTimes(2));
    expect(api.generate.mock.calls[1][0]).toMatchObject({ aspectRatio: '16:9' });
    expect(api.generate.mock.calls[1][0]).not.toHaveProperty('customAspectRatio');
    await waitFor(() => expect(useGenerateStore.getState().isGenerating).toBe(false));

    act(() => { useGenerateStore.getState().switchTask(customTaskId); });
    expect(screen.getByRole('combobox', { name: '画面比例' })).toHaveValue('custom');
    expect(screen.getByRole('spinbutton', { name: '自定义比例宽' })).toHaveValue(21);
    expect(screen.getByRole('spinbutton', { name: '自定义比例高' })).toHaveValue(9);
    const state = useGenerateStore.getState();
    const options = useGenerateStore.persist.getOptions();
    const persisted = JSON.parse(JSON.stringify(options.partialize!(state)));
    const restored = options.merge!(persisted, state);
    expect(restored.params.customAspectRatio).toBe('21:9');
  });

  it.each([['0', '1'], ['4', '1']])('blocks invalid %s:%s through the button and Enter shortcut', async (width, height) => {
    await openWorkspace();
    chooseRatio('custom');
    enterCustomRatio(width, height);
    expect(screen.getByRole('button', { name: '生成图片' })).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: '自定义比例宽' })).toHaveAttribute('aria-invalid', 'true');
    fireEvent.keyDown(screen.getByRole('textbox', { name: '绘图提示词' }), { key: 'Enter', code: 'Enter' });
    expect(api.error).toHaveBeenCalledWith(expect.stringContaining('比例范围为 1:3 至 3:1'));
    expect(api.generate).not.toHaveBeenCalled();
    expect(useGenerateStore.getState().isGenerating).toBe(false);
  });
});
