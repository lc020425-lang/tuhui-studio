import type * as ActualPlatformBridge from '../src/infinite-canvas/services/api/platform-bridge';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const seam = vi.hoisted(() => ({ catalog: vi.fn() }));
vi.mock('localforage', () => {
  const store = { getItem: async () => null, setItem: async (_key: string, value: unknown) => value, removeItem: vi.fn(), iterate: vi.fn() };
  return { default: { ...store, config: vi.fn(), createInstance: () => store } };
});
vi.mock('@ic/styles/canvas-runtime.css', () => ({}));
vi.mock('@ic/services/api/platform-bridge', async importOriginal => ({
  ...await importOriginal<typeof ActualPlatformBridge>(),
  fetchPlatformChannel: seam.catalog,
}));
import { InfiniteCanvasHost, CanvasSaveStatus } from '../src/infinite-canvas/host';
import { useUserStore } from '../src/store';
import { useCanvasAccountState } from '../src/infinite-canvas/lib/canvas-account';
import { buildPlatformChannel } from '../src/infinite-canvas/services/api/platform-bridge';
import { useConfigStore } from '../src/infinite-canvas/stores/use-config-store';
import { useCanvasSaveState } from '../src/infinite-canvas/lib/localforage-storage';
import { notifyProviderCatalogUpdated } from '../src/providerCatalogEvents';

async function login(owner: string) {
  await act(async () => { useUserStore.setState({ token: `token-${owner}`, userId: owner }); });
  await waitFor(() => expect(useCanvasAccountState.getState().ready).toBe(true));
}
describe('platform host auth/catalog seam', () => {
  beforeEach(() => {
    useUserStore.setState({ token: null, userId: null });
    seam.catalog.mockReset().mockResolvedValue(buildPlatformChannel([{ provider: 'p', models: ['image'] }]));
  });
  afterEach(() => { cleanup(); useUserStore.setState({ token: null, userId: null }); });

  it('closes logged-out access, ignores late account catalogs and listens to parent updates', async () => {
    render(<InfiniteCanvasHost><div>private canvas</div></InfiniteCanvasHost>);
    expect(screen.queryByText('private canvas')).toBeNull();
    expect(seam.catalog).not.toHaveBeenCalled();
    let resolveA!: (channel: ReturnType<typeof buildPlatformChannel>) => void;
    seam.catalog.mockImplementationOnce(() => new Promise(done => { resolveA = done; }));
    await login('A');
    await waitFor(() => expect(seam.catalog).toHaveBeenCalledTimes(1));
    await login('B');
    await waitFor(() => expect(useConfigStore.getState().config.imageModel).toBe('platform::p|image'));
    await act(async () => { resolveA(buildPlatformChannel([{ provider: 'old', models: ['private-A'] }])); });
    expect(useConfigStore.getState().config.models).not.toContain('platform::old|private-A');
    seam.catalog.mockResolvedValueOnce(buildPlatformChannel([]));
    act(() => notifyProviderCatalogUpdated());
    await screen.findByText(/平台暂无可用模型/);
    expect(useConfigStore.getState().config.imageModel).toBe('');
    act(() => useUserStore.setState({ token: null, userId: null }));
    expect(screen.queryByText('private canvas')).toBeNull();
  });

  it('shows a failed catalog distinctly, with a working retry', async () => {
    seam.catalog.mockRejectedValueOnce(new Error('offline'));
    await login('A');
    render(<InfiniteCanvasHost><div>private canvas</div></InfiniteCanvasHost>);
    await screen.findByText(/不是空目录/);
    fireEvent.click(screen.getByText('重试目录'));
    await waitFor(() => expect(useConfigStore.getState().config.imageModel).toBe('platform::p|image'));
  });

  it('makes saving, saved and failure/retry states visible', () => {
    render(<CanvasSaveStatus />);
    act(() => useCanvasSaveState.setState({ status: 'saving', error: '' }));
    expect(screen.getByRole('status')).toHaveTextContent('保存中');
    act(() => useCanvasSaveState.setState({ status: 'error', error: 'QuotaExceededError' }));
    expect(screen.getByRole('alert')).toHaveTextContent('QuotaExceededError');
    expect(screen.getByText('重试保存')).toBeEnabled();
    act(() => useCanvasSaveState.setState({ status: 'saved', error: '' }));
    expect(screen.getByRole('status')).toHaveTextContent('已保存');
  });
});
