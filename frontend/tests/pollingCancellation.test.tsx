import { act, renderHook, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePolling, useBatchPolling } from '../src/hooks/usePolling';
beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });
it('settles cancellation while asleep instead of leaving the caller pending', async () => {
  const { result } = renderHook(() => usePolling());
  const fetcher = vi.fn().mockResolvedValue({ done: false });
  const task = result.current.startPolling(fetcher, { checkSuccess: value => value.done });
  const outcome = task.catch(error => error.message);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  result.current.cancelPolling();
  expect(await outcome).toBe('轮询已取消'); expect(vi.getTimerCount()).toBe(0);
});
it('cancels an in-flight request even if the fetcher never settles', async () => {
  const { result } = renderHook(() => usePolling());
  const task = result.current.startPolling(() => new Promise<never>(() => {}));
  const outcome = task.catch(error => error.message);
  result.current.cancelPolling(); expect(await outcome).toBe('轮询已取消');
});
it('enforces timeout on an in-flight request', async () => {
  const { result } = renderHook(() => usePolling());
  const outcome = result.current.startPolling(() => new Promise<never>(() => {}), { timeout: 20 }).catch(error => error.message);
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  expect(await outcome).toBe('轮询超时');
});
it('cancels all batch requests without losing the settlement result', async () => {
  const { result } = renderHook(() => useBatchPolling());
  const task = result.current.startBatchPolling([{ key: 'one', fetchFn: () => new Promise<never>(() => {}) }]);
  result.current.cancelAll(); expect((await task).get('one')).toBeInstanceOf(Error);
});
