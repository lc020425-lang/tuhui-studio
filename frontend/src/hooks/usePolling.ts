import { useRef, useEffect, useCallback } from 'react';

interface PollOptions<T> {
  interval?: number;
  timeout?: number;
  checkSuccess?: (data: T) => boolean;
  checkFailure?: (data: T) => boolean | string;
}
const cancellation = () => new Error('轮询已取消');
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason instanceof Error ? signal.reason : cancellation());
    signal.addEventListener('abort', abort, { once: true });
    work.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
    if (signal.aborted) abort();
  });
}
async function pollUntil<T>(fetchFn: () => Promise<T>, options: PollOptions<T>, controller: AbortController): Promise<T> {
  const { interval = 2000, timeout = 600000, checkSuccess, checkFailure } = options;
  const { signal } = controller;
  const deadline = setTimeout(() => controller.abort(new Error('轮询超时')), Math.max(0, timeout));
  try {
    for (;;) {
      if (signal.aborted) throw signal.reason || cancellation();
      let data: T;
      try { data = await abortable(Promise.resolve().then(fetchFn), signal); }
      catch (error) {
        if (signal.aborted) throw signal.reason || cancellation();
        if (error instanceof Error && error.name === 'AbortError') throw cancellation();
        await pause(interval, signal); continue;
      }
      const failed = checkFailure?.(data);
      if (failed) throw new Error(typeof failed === 'string' ? failed : '操作失败');
      if (!checkSuccess || checkSuccess(data)) return data;
      await pause(interval, signal);
    }
  } finally { clearTimeout(deadline); }
}
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => { signal.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(finish, Math.max(0, ms));
    const abort = () => { clearTimeout(timer); reject(signal.reason || cancellation()); };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function usePolling() {
  const current = useRef<AbortController | null>(null);
  const cancelPolling = useCallback(() => { current.current?.abort(cancellation()); current.current = null; }, []);
  useEffect(() => cancelPolling, [cancelPolling]);
  const startPolling = useCallback(<T,>(fetchFn: () => Promise<T>, options: PollOptions<T> = {}): Promise<T> => {
    cancelPolling();
    const controller = new AbortController(); current.current = controller;
    return pollUntil(fetchFn, options, controller).finally(() => { if (current.current === controller) current.current = null; });
  }, [cancelPolling]);
  return { startPolling, cancelPolling };
}

export function useBatchPolling() {
  const pollers = useRef(new Map<string, AbortController>());
  const cancelAll = useCallback(() => { pollers.current.forEach(controller => controller.abort(cancellation())); pollers.current.clear(); }, []);
  useEffect(() => { const owned = pollers.current; return () => { owned.forEach(controller => controller.abort(cancellation())); owned.clear(); }; }, []);
  const cancel = useCallback((key: string) => { pollers.current.get(key)?.abort(cancellation()); pollers.current.delete(key); }, []);
  const startBatchPolling = useCallback(async <T,>(tasks: Array<{ key: string; fetchFn: () => Promise<T>; options?: PollOptions<T> }>): Promise<Map<string, T | Error>> => {
    const results = new Map<string, T | Error>();
    const latest = new Map<string, AbortController>();
    await Promise.all(tasks.map(async ({ key, fetchFn, options = {} }) => {
      const controller = new AbortController();
      pollers.current.get(key)?.abort(cancellation());
      pollers.current.set(key, controller); latest.set(key, controller);
      try { const value = await pollUntil(fetchFn, options, controller); if (latest.get(key) === controller) results.set(key, value); }
      catch (error) { if (latest.get(key) === controller) results.set(key, error instanceof Error ? error : new Error(String(error))); }
      finally { if (pollers.current.get(key) === controller) pollers.current.delete(key); }
    }));
    return results;
  }, []);
  return { startBatchPolling, cancel, cancelAll };
}
