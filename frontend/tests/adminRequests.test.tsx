import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAdminRequest } from '../src/components/admin/adminRequests';

function deferred<T>() {
  let resolve!: (data: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(cleanup);
describe('production admin request lane', () => {
  it('keeps two sections independent and never clears a newer request spinner', async () => {
    const { result } = renderHook(() => ({ account: useAdminRequest('account'), model: useAdminRequest('model') }));
    const old = deferred<string>(); const latest = deferred<string>(); const model = deferred<string>();
    const applyAccount = vi.fn(); const applyModel = vi.fn();
    act(() => {
      void result.current.account.run(() => old.promise, applyAccount);
      void result.current.account.run(() => latest.promise, applyAccount);
      void result.current.model.run(() => model.promise, applyModel);
    });
    await act(async () => { old.resolve('old'); });
    expect(result.current.account.loading).toBe(true);
    expect(applyAccount).not.toHaveBeenCalled();
    await act(async () => { model.resolve('model'); });
    expect(applyModel).toHaveBeenCalledWith('model');
    expect(result.current.model.loading).toBe(false);
    expect(result.current.account.loading).toBe(true);
    await act(async () => { latest.resolve('latest'); });
    expect(applyAccount).toHaveBeenCalledExactlyOnceWith('latest');
    expect(result.current.account.loading).toBe(false);
  });

  it('does not call data-apply or mutation success callbacks after unmount or explicit invalidation', async () => {
    const { result, unmount } = renderHook(() => useAdminRequest('failed'), { wrapper: StrictMode });
    const first = deferred<string>(); const second = deferred<string>();
    const apply = vi.fn();
    act(() => { void result.current.run(() => first.promise, apply); result.current.invalidate(); });
    expect(result.current.loading).toBe(false);
    await act(async () => { first.resolve('invalidated'); });
    act(() => { void result.current.run(() => second.promise, apply); });
    unmount();
    await act(async () => { second.resolve('unmounted'); });
    expect(apply).not.toHaveBeenCalled();
    const neverStarted = vi.fn();
    await result.current.run(neverStarted, apply);
    expect(neverStarted).not.toHaveBeenCalled();
  });
});
