import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useApiCache, clearAllCache } from '../src/hooks/useApiCache';
afterEach(() => { cleanup(); clearAllCache(); });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
it('starts a new key immediately and discards the previous key response', async () => {
  const old = deferred<string>(), next = deferred<string>();
  const { result, rerender } = renderHook(({ key }) => useApiCache(key, () => key === 'a' ? old.promise : next.promise), { initialProps: { key: 'a' } });
  rerender({ key: 'b' });
  await act(async () => { next.resolve('account-b'); });
  expect(result.current.data).toBe('account-b');
  await act(async () => { old.resolve('account-a'); });
  expect(result.current.data).toBe('account-b');
});
it('refetches with the current fetcher and retains cached data on error', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce('one').mockRejectedValueOnce(new Error('offline'));
  const { result } = renderHook(() => useApiCache('one', fetcher));
  await waitFor(() => expect(result.current.data).toBe('one'));
  await act(async () => { await result.current.refetch(); });
  expect(result.current.data).toBe('one'); expect(result.current.error?.message).toBe('offline');
});
