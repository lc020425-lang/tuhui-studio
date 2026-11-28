import { useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react';
interface CacheEntry<T> { data: T; timestamp: number }
interface UseApiCacheOptions { ttl?: number; staleWhileRevalidate?: boolean; useStaleOnError?: boolean }
const cache = new Map<string, CacheEntry<unknown>>();
interface CacheState<T> { key: string; data: T | null; loading: boolean; error: Error | null }

/** Keys identify the response type and must include the account for private data. */
export function useApiCache<T>(key: string, fetcher: () => Promise<T>, options: UseApiCacheOptions = {}) {
  const { ttl = 60_000, staleWhileRevalidate = false, useStaleOnError = true } = options;
  const [state, setState] = useState<CacheState<T>>({ key, data: null, loading: true, error: null });
  const latestFetcher = useRef(fetcher);
  useLayoutEffect(() => { latestFetcher.current = fetcher; }, [fetcher]);
  const lane = useRef({ mounted: false, epoch: 0 });
  const load = useCallback(async (force = false) => {
    const owner = lane.current;
    if (!owner.mounted) return;
    const epoch = ++owner.epoch;
    const current = () => owner.mounted && epoch === owner.epoch;
    // A cache key's type is defined by its caller, just as it identifies its account scope.
    const cached = cache.get(key) as CacheEntry<T> | undefined;
    await Promise.resolve();
    if (!current()) return;
    if (!force && cached && Date.now() - cached.timestamp < ttl) {
      setState({ key, data: cached.data, error: null, loading: false }); return;
    }
    const keep = Boolean(cached && (staleWhileRevalidate || useStaleOnError));
    setState({ key, data: keep ? cached!.data : null, loading: !keep, error: null });
    try {
      const data = await latestFetcher.current();
      if (!current()) return;
      cache.set(key, { data, timestamp: Date.now() });
      setState({ key, data, loading: false, error: null });
    } catch (cause) {
      if (!current()) return;
      setState({ key, data: useStaleOnError && cached ? cached.data : null,
        loading: false, error: cause instanceof Error ? cause : new Error(String(cause)) });
    }
  }, [key, ttl, staleWhileRevalidate, useStaleOnError]);
  useEffect(() => {
    const owner = lane.current; owner.mounted = true;
    void Promise.resolve().then(() => load());
    return () => { owner.mounted = false; owner.epoch += 1; };
  }, [load]);
  const refetch = useCallback(() => load(true), [load]);
  const clearCache = useCallback(() => { cache.delete(key); }, [key]);
  return { data: state.key === key ? state.data : null, loading: state.key !== key || state.loading,
    error: state.key === key ? state.error : null, refetch, clearCache };
}

/**
 * 清除所有缓存
 */
export function clearAllCache() {
  cache.clear();
}

/**
 * 清除匹配前缀的缓存
 */
export function clearCacheByPrefix(prefix: string) {
  const keys = Array.from(cache.keys());
  keys.forEach(key => {
    if (key.startsWith(prefix)) {
      cache.delete(key);
    }
  });
}

/**
 * 获取缓存统计信息
 */
export function getCacheStats() {
  const entries = Array.from(cache.entries());
  const now = Date.now();

  return {
    total: entries.length,
    fresh: entries.filter(([_, entry]) => now - entry.timestamp < 60_000).length,
    stale: entries.filter(([_, entry]) => now - entry.timestamp >= 60_000).length,
    size: entries.reduce((acc, [key, entry]) => {
      return acc + key.length + JSON.stringify(entry.data).length;
    }, 0),
  };
}
