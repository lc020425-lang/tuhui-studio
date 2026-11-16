import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGenerateStore, useUserStore } from '../src/store';
import { ConversationImagePage } from '../src/pages/ConversationImagePage';
import { ProductImagePage } from '../src/pages/ProductImagePage';

const api = vi.hoisted(() => ({ providers: vi.fn(), config: vi.fn(), generate: vi.fn(), status: vi.fn(), lookup: vi.fn(), profile: vi.fn(), skills: vi.fn(), options: vi.fn() }));
vi.mock('../src/api', async original => ({
  ...await original<typeof ActualApi>(),
  getImageModelProviders: api.providers, getPublicSiteConfig: api.config,
  generate: api.generate, getGenerateStatus: api.status, getGenerationByIdempotencyKey: api.lookup,
  getCurrentUser: api.profile, getAgentSkills: api.skills, getPromptOptions: api.options,
}));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
const missing = () => Object.assign(new Error('not found'), { response: { status: 404 } });
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
const payload = { prompt: 'original prompt', provider: 'test', model: 'image', aspectRatio: '1:1' as const, style: 'default' };

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); vi.clearAllMocks();
  useUserStore.getState().setAuth('recovery-token', 'recovery');
  useUserStore.getState().applyProfile('recovery-token', { id: 'recovery-owner', username: 'recovery', permissions });
  useGenerateStore.getState().createTask('recovery test');
  useGenerateStore.getState().setParams({ prompt: 'original prompt', provider: 'test', model: 'image', count: 1, aspectRatio: '1:1', customAspectRatio: undefined });
  sessionStorage.setItem('ai-draw-hello-seen:recovery', '1');
  api.providers.mockResolvedValue([{ provider: 'test', label: 'Test', models: ['image'], aspectRatios: { image: ['1:1', '16:9'] }, capabilities: { image: { textToImage: true, imageToImage: true } } }]);
  api.config.mockResolvedValue({}); api.skills.mockResolvedValue([]);
  api.options.mockResolvedValue({ scenes: {}, categories: {}, styles: {}, productUnderstanding: { enabled: false, available: false } });
  api.profile.mockResolvedValue({ id: 'recovery-owner', username: 'recovery', permissions });
  api.lookup.mockRejectedValue(missing());
  api.status.mockResolvedValue({ id: 'accepted-task', status: 'running', phase: 'generate', imageUrl: '' });
  api.generate.mockResolvedValue({ id: 'accepted-task', pending: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); useUserStore.getState().logout(); });

function oldSubmission(count = 1) {
  const state = useGenerateStore.getState();
  state.setTaskResults(state.activeTaskId, Array.from({ length: count }, (_, index) => ({
    id: `pending-old-${index}`, idempotencyKey: `original-key-${index}`, imageUrl: '', status: 'pending',
    submittedAt: Date.now() - 600_000, scenePrompt: 'original prompt', retryPayload: { ...payload },
  })));
}

describe('interrupted workspace submissions', () => {
  it('stops automatic confirmation after two network failures instead of polling forever', async () => {
    vi.useFakeTimers();
    api.generate.mockRejectedValue(Object.assign(new Error('network error'), { code: 'ERR_NETWORK', isAxiosError: true }));
    await act(async () => { render(<ConversationImagePage />); });
    const button = screen.getByRole('button', { name: '生成图片' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await act(async () => { await vi.advanceTimersByTimeAsync(100_000); });
    expect(api.generate).toHaveBeenCalledTimes(2);
    expect(useGenerateStore.getState().results[0].status).toBe('unconfirmed');
    const lookups = api.lookup.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
    expect(api.lookup).toHaveBeenCalledTimes(lookups);
  });

  it('does not expire a request while its upload is still active', async () => {
    let finish: ((value: { id: string; pending: boolean }) => void) | undefined;
    api.generate.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<ConversationImagePage />);
    const button = await screen.findByRole('button', { name: '生成图片' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    try {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_000);
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(api.lookup).not.toHaveBeenCalled();
      expect(useGenerateStore.getState().results[0].status).toBe('pending');
      expect(screen.queryByText('上游请求')).not.toBeInTheDocument();
    } finally {
      await act(async () => { finish?.({ id: 'accepted-task', pending: true }); });
    }
  });

  it('keeps an accepted but slow server task running', async () => {
    oldSubmission();
    const state = useGenerateStore.getState();
    state.updateTaskResult(state.activeTaskId, 'pending-old-0', { id: 'accepted-task' });
    render(<ConversationImagePage />);
    await waitFor(() => expect(api.status).toHaveBeenCalledWith('accepted-task'));
    expect(useGenerateStore.getState().results[0].status).toBe('pending');
    expect(api.lookup).not.toHaveBeenCalled();
  });

  it.each([ConversationImagePage, ProductImagePage])('ends the spinner for five persisted submissions that the server cannot find', async Page => {
    oldSubmission(5); render(<Page />);
    await waitFor(() => expect(useGenerateStore.getState().results.every(result => result.status === 'unconfirmed')).toBe(true));
    expect(useGenerateStore.getState().isGenerating).toBe(false);
    expect(screen.queryByText('上游请求')).not.toBeInTheDocument();
    expect(api.generate).not.toHaveBeenCalled();
    expect(screen.getAllByRole('button', { name: /重试第.*张提交/ })).toHaveLength(5);
  });

  it('retries the original payload with its original key, even after the composer is edited', async () => {
    oldSubmission(); render(<ConversationImagePage />);
    const button = await screen.findByRole('button', { name: '重试第 1 张提交' });
    act(() => useGenerateStore.getState().setParams({ prompt: 'different composer prompt' }));
    fireEvent.click(button);
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ prompt: 'original prompt', idempotencyKey: 'original-key-0' });
    expect(useGenerateStore.getState().tasks).toHaveLength(2);
    await waitFor(() => expect(useGenerateStore.getState().results[0].id).toBe('accepted-task'));
    await waitFor(() => expect(api.status).toHaveBeenCalledWith('accepted-task'));
  });

  it('recovers a late server acceptance before attempting another POST', async () => {
    oldSubmission(); render(<ConversationImagePage />);
    const button = await screen.findByRole('button', { name: '重试第 1 张提交' });
    api.lookup.mockResolvedValue({ id: 'accepted-late' });
    fireEvent.click(button);
    await waitFor(() => expect(useGenerateStore.getState().results[0].id).toBe('accepted-late'));
    expect(api.generate).not.toHaveBeenCalled();
  });

  it('retries a legacy placeholder with its existing key without creating a new batch', async () => {
    oldSubmission();
    const state = useGenerateStore.getState();
    state.updateTaskResult(state.activeTaskId, 'pending-old-0', { retryPayload: undefined });
    state.setParams({ aspectRatio: '16:9' });
    render(<ConversationImagePage />);
    await screen.findByRole('button', { name: '重试第 1 张提交' });
    const count = useGenerateStore.getState().tasks.length;
    fireEvent.click(screen.getByRole('button', { name: '重试未确认提交' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ prompt: 'original prompt', idempotencyKey: 'original-key-0', aspectRatio: '16:9' });
    expect(useGenerateStore.getState().tasks).toHaveLength(count);
  });

  it('preserves the custom ratio of a legacy submission', async () => {
    oldSubmission();
    const state = useGenerateStore.getState();
    state.updateTaskResult(state.activeTaskId, 'pending-old-0', { retryPayload: undefined });
    state.setParams({ customAspectRatio: '7:5' });
    render(<ConversationImagePage />);
    fireEvent.click(await screen.findByRole('button', { name: '重试第 1 张提交' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ customAspectRatio: '7:5', idempotencyKey: 'original-key-0' });
    expect(api.generate.mock.calls[0][0]).not.toHaveProperty('aspectRatio');
  });

  it('does not continue a retry under a different account', async () => {
    oldSubmission(); render(<ConversationImagePage />);
    const button = await screen.findByRole('button', { name: '重试第 1 张提交' });
    let rejectLookup: ((error: Error) => void) | undefined;
    api.lookup.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectLookup = reject; }));
    fireEvent.click(button);
    await act(async () => {
      useUserStore.getState().logout();
      useUserStore.getState().setAuth('other-token', 'other-owner');
      rejectLookup?.(missing());
    });
    expect(api.generate).not.toHaveBeenCalled();
    expect(useGenerateStore.getState().results).toHaveLength(0);
  });

  it('does not resend when the confirmation request itself has a network failure', async () => {
    oldSubmission(); render(<ConversationImagePage />);
    const button = await screen.findByRole('button', { name: '重试第 1 张提交' });
    api.lookup.mockRejectedValue(Object.assign(new Error('offline'), { code: 'ERR_NETWORK', isAxiosError: true }));
    fireEvent.click(button);
    await waitFor(() => expect(useGenerateStore.getState().results[0].status).toBe('unconfirmed'));
    expect(api.generate).not.toHaveBeenCalled();
  });

  it('requires the reference image after a reload instead of silently switching to text-to-image', async () => {
    oldSubmission();
    const state = useGenerateStore.getState();
    state.setMode('img2img');
    state.updateTaskResult(state.activeTaskId, 'pending-old-0', { needsReferenceImage: true });
    render(<ConversationImagePage />);
    fireEvent.click(await screen.findByRole('button', { name: '重试第 1 张提交' }));
    await screen.findByText(/重新添加原参考图/);
    expect(api.generate).not.toHaveBeenCalled();
  });

  it('persists retry settings and the original key without storing image bytes', () => {
    oldSubmission();
    const state = useGenerateStore.getState();
    state.updateTaskResult(state.activeTaskId, 'pending-old-0', { retryPayload: { ...payload, sourceImage: 'data:image/png;base64,SECRET_IMAGE_BYTES' } });
    const persisted = useGenerateStore.persist.getOptions().partialize!(useGenerateStore.getState());
    const result = persisted.tasks.find(task => task.id === state.activeTaskId)!.results[0];
    expect(result).toMatchObject({ idempotencyKey: 'original-key-0', needsReferenceImage: true, retryPayload: { prompt: 'original prompt' } });
    expect(JSON.stringify(persisted)).not.toContain('SECRET_IMAGE_BYTES');
  });
});
