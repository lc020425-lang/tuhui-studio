import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGenerateStore, useUserStore } from '../src/store';

const api = vi.hoisted(() => ({ providers: vi.fn(), config: vi.fn(), generate: vi.fn(), status: vi.fn(), viewed: vi.fn(), profile: vi.fn() }));
vi.mock('../src/api', async original => ({
  ...await original<typeof ActualApi>(),
  getImageModelProviders: api.providers,
  getPublicSiteConfig: api.config,
  generate: api.generate,
  getGenerateStatus: api.status,
  reportGenerationViewed: api.viewed,
  getCurrentUser: api.profile,
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import { WorkspacePage } from '../src/pages/WorkspacePage';

const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
const returnToPage = () => act(() => { document.dispatchEvent(new Event('visibilitychange')); });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  // The original never finishes downloading here, so the card keeps showing the thumbnail.
  vi.stubGlobal('Image', class { onload: null | (() => void) = null; src = ''; });
  useUserStore.getState().setAuth('token-1', 'alpha');
  useUserStore.getState().applyProfile('token-1', { id: 'user-1', username: 'alpha', permissions });
  useGenerateStore.getState().createTask('Delivery test');
  useGenerateStore.getState().setParams({
    prompt: 'A ceramic cup on linen', provider: 'test-provider', model: 'test-image',
    aspectRatio: '1:1', customAspectRatio: undefined, count: 1, limitFileSize: false,
  });
  api.providers.mockResolvedValue([{
    provider: 'test-provider', displayName: 'Test provider', models: ['test-image'],
    aspectRatios: { 'test-image': ['1:1'] },
  }]);
  api.config.mockResolvedValue({});
  api.generate.mockResolvedValue({ id: 'gen-1', imageUrl: '', duration: 0, pending: true });
  api.viewed.mockResolvedValue({ success: true });
  api.profile.mockResolvedValue({ id: 'user-1', username: 'alpha', permissions });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUserStore.getState().logout();
});

describe('workspace result delivery', () => {
  it('restores an old completed task without notifying before any new generation request', async () => {
    const notifications = vi.fn();
    vi.stubGlobal('Notification', class {
      static permission = 'granted';
      constructor(title: string) { notifications(title); }
    });
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const oldTitle = document.title;
    const taskId = useGenerateStore.getState().activeTaskId;
    useGenerateStore.getState().setTaskResults(taskId, [{
      id: 'old-generation', idempotencyKey: 'old-request-key', status: 'pending', imageUrl: '',
      submittedAt: Date.now() - 60 * 60 * 1000,
    }]);
    api.status.mockResolvedValue({ id: 'old-generation', status: 'completed', imageUrl: '/uploads/old.png', phase: 'download' });
    try {
      render(<WorkspacePage />);
      await waitFor(() => expect(useGenerateStore.getState().results[0]?.status).toBe('completed'));
      expect(api.generate).not.toHaveBeenCalled();
      expect(notifications).not.toHaveBeenCalled();
      expect(document.title).toBe(oldTitle);
    } finally {
      focus.mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      focus.mockRestore();
    }
  });

  it('notifies only after this tab submits a request and the server reports its result ready', async () => {
    const notifications = vi.fn();
    vi.stubGlobal('Notification', class {
      static permission = 'granted';
      constructor(title: string) { notifications(title); }
    });
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    api.status.mockResolvedValue({ id: 'gen-1', status: 'running', imageUrl: '', phase: 'generate' });
    try {
      render(<WorkspacePage />);
      await waitFor(() => expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled());
      expect(notifications).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
      await waitFor(() => expect(useGenerateStore.getState().results[0]?.id).toBe('gen-1'));
      returnToPage();
      await waitFor(() => expect(api.status).toHaveBeenCalled());
      expect(notifications).not.toHaveBeenCalled();
      api.status.mockResolvedValue({ id: 'gen-1', status: 'completed', imageUrl: '/uploads/gen-1.png', phase: 'download' });
      returnToPage();
      await waitFor(() => expect(useGenerateStore.getState().results[0]?.status).toBe('completed'));
      expect(notifications).toHaveBeenCalledExactlyOnceWith('图片已生成');
      returnToPage();
      expect(notifications).toHaveBeenCalledOnce();
    } finally {
      focus.mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      focus.mockRestore();
    }
  });

  it('polls as soon as the user returns, shows the estimate, then the thumbnail, and reports the wait once', async () => {
    api.status.mockResolvedValue({
      id: 'gen-1', status: 'running', execution: 'server', imageUrl: '', error: null, duration: 0,
      phase: 'generate', phaseStartedAt: Date.now(), expectedMs: 40_000,
    });
    render(<WorkspacePage />);
    await waitFor(() => expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(useGenerateStore.getState().results[0]?.id).toBe('gen-1'));

    returnToPage();
    expect(await screen.findByText(/预计约 40s/)).toBeInTheDocument();

    api.status.mockResolvedValue({
      id: 'gen-1', status: 'completed', execution: 'server', imageUrl: '/uploads/gen-1.png',
      thumbnailUrl: '/uploads/thumbnails/gen-1.webp', error: null, duration: 31_000, phase: 'download',
    });
    returnToPage();
    await waitFor(() => expect(document.querySelector('img[src="/uploads/thumbnails/gen-1.webp"]')).not.toBeNull());
    const thumbnail = document.querySelector('img[src="/uploads/thumbnails/gen-1.webp"]')!;
    fireEvent.load(thumbnail);
    fireEvent.load(thumbnail);
    await waitFor(() => expect(api.viewed).toHaveBeenCalledWith('gen-1', expect.any(Number)));
    expect(api.viewed).toHaveBeenCalledOnce();
    expect(useGenerateStore.getState().results[0]).toMatchObject({ status: 'completed', thumbnailUrl: '/uploads/thumbnails/gen-1.webp' });
  });
});
