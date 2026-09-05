import { useState, useEffect, useRef } from 'react';

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

interface UseApiCacheOptions {
  /** 缓存有效期（毫秒），默认60秒 */
  ttl?: number;
  /** 使用stale-while-revalidate策略 - 返回过期数据的同时在后台更新 */
  staleWhileRevalidate?: boolean;
  /** 错误时是否使用缓存 */
  useStaleOnError?: boolean;
}

// 全局缓存存储
const cache = new Map<string, CacheEntry<any>>();

/**
 * API缓存Hook
 *
 * 支持多种缓存策略：
 * 1. TTL缓存 - 数据在指定时间内有效
 * 2. Stale-While-Revalidate - 返回过期数据的同时在后台更新
 * 3. Stale-On-Error - 请求失败时使用过期数据
 *
 * @example
 * const { data, loading, error } = useApiCache(
 *   'providers',
 *   getProviders,
 *   { ttl: 300000, staleWhileRevalidate: true }
 * );
 */
export function useApiCache<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: UseApiCacheOptions = {}
): {
  data: T | null;
  loading: boolean;
  error: Error | null;
  refetch: () => Promise<void>;
  clearCache: () => void;
} {
  const {
    ttl = 60_000,
    staleWhileRevalidate = false,
    useStaleOnError = true,
  } = options;

  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const mountedRef = useRef(true);
  const fetchingRef = useRef(false);

  const fetchData = async (showLoading = true) => {
    // 防止并发请求
    if (fetchingRef.current) return;
    fetchingRef.current = true;

    if (showLoading) {
      setLoading(true);
    }

    try {
      const result = await fetcher();

      if (!mountedRef.current) return;

      // 更新缓存
      cache.set(key, { data: result, timestamp: Date.now() });
      setData(result);
      setError(null);
    } catch (err) {
      if (!mountedRef.current) return;

      const error = err instanceof Error ? err : new Error(String(err));
      setError(error);

      // 如果启用了staleOnError且有缓存，继续使用缓存数据
      if (!useStaleOnError || !cache.has(key)) {
        setData(null);
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
        fetchingRef.current = false;
      }
    }
  };

  const refetch = async () => {
    await fetchData(true);
  };

  const clearCache = () => {
    cache.delete(key);
  };

  useEffect(() => {
    mountedRef.current = true;
    const cached = cache.get(key);
    const now = Date.now();

    // 检查缓存是否有效
    if (cached && now - cached.timestamp < ttl) {
      // 缓存有效，立即使用
      setData(cached.data);
      setLoading(false);

      // 如果不使用stale-while-revalidate，直接返回
      if (!staleWhileRevalidate) {
        return;
      }

      // 使用stale-while-revalidate策略，在后台更新
      fetchData(false);
    } else {
      // 缓存无效或不存在，获取新数据
      fetchData(true);
    }

    return () => {
      mountedRef.current = false;
    };
  }, [key, ttl, staleWhileRevalidate]);

  return { data, loading, error, refetch, clearCache };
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
