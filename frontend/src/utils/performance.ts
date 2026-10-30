import React, { useMemo, useRef } from 'react';

/** Dev-only React Profiler: measure render work rather than time between renders. */
export function measureComponentRender<P extends object>(componentName: string, Component: React.ComponentType<P>): React.ComponentType<P> {
  if (!import.meta.env.DEV) return Component;
  return React.memo((props: P) => {
    const count = useRef(0);
    const onRender: React.ProfilerOnRenderCallback = (_id, _phase, duration) => {
      count.current += 1;
      if (duration > 16.67) console.warn('[Performance] slow render', { componentName, duration, count: count.current });
      if (count.current > 50 && count.current % 10 === 0) console.warn('[Performance] frequent renders', { componentName, count: count.current });
    };
    return React.createElement(React.Profiler, { id: componentName, onRender }, React.createElement(Component, props));
  }) as unknown as React.ComponentType<P>;
}

export function usePerformanceMonitor(operationName: string) {
  return useMemo(() => ({ start: () => {
    const start = performance.now();
    return { end: () => {
      const duration = performance.now() - start;
      if (import.meta.env.DEV && duration > 100) console.warn('[Performance] slow operation', { operationName, duration });
      return duration;
    } };
  } }), [operationName]);
}

export async function measureApiCall<T>(apiName: string, apiCall: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    const result = await apiCall();
    const duration = performance.now() - start;
    if (import.meta.env.DEV && duration > 500) console.warn('[API] slow request', { apiName, duration });
    return result;
  } catch (error) {
    console.error('[API] request failed', { apiName, duration: performance.now() - start }, error);
    throw error;
  }
}

/**
 * 批量状态更新优化 - 使用requestIdleCallback延迟非关键更新
 */
export function scheduleIdleUpdate(callback: () => void, timeout = 1000) {
  const idleWindow = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (idleWindow.requestIdleCallback) {
    return idleWindow.requestIdleCallback(callback, { timeout });
  } else {
    // 降级方案：不支持 requestIdleCallback 的浏览器（如 Safari）按 timeout 延后执行
    return window.setTimeout(callback, timeout);
  }
}

/**
 * 取消空闲更新
 */
export function cancelIdleUpdate(id: number) {
  const idleWindow = window as Window & { cancelIdleCallback?: (id: number) => void };
  if (idleWindow.cancelIdleCallback) {
    idleWindow.cancelIdleCallback(id);
  } else {
    window.clearTimeout(id);
  }
}

/**
 * 防抖函数 - 用于优化频繁触发的事件
 */
export function debounce<T extends unknown[]>(
  func: (...args: T) => unknown,
  wait: number
): (...args: T) => void {
  let timeout: ReturnType<typeof setTimeout> | null = null;

  return function executedFunction(...args: T) {
    const later = () => {
      timeout = null;
      func(...args);
    };

    if (timeout) {
      clearTimeout(timeout);
    }
    timeout = setTimeout(later, wait);
  };
}

/**
 * 节流函数 - 确保函数在指定时间内只执行一次
 */
export function throttle<T extends unknown[]>(
  func: (...args: T) => unknown,
  limit: number
): (...args: T) => void {
  let inThrottle: boolean;

  return function executedFunction(...args: T) {
    if (!inThrottle) {
      func(...args);
      inThrottle = true;
      setTimeout(() => (inThrottle = false), limit);
    }
  };
}
