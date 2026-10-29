import React, { useEffect, useRef } from 'react';

/**
 * 性能监控装饰器 - 用于测量组件渲染性能
 * 仅在开发环境启用
 */
export function measureComponentRender<P extends object>(
  componentName: string,
  Component: React.ComponentType<P>
): React.ComponentType<P> {
  if (!import.meta.env.DEV) {
    return Component;
  }

  return React.memo((props: P) => {
    const renderCountRef = useRef(0);
    const mountTimeRef = useRef(performance.now());
    const lastRenderTimeRef = useRef(performance.now());

    useEffect(() => {
      renderCountRef.current++;
      const now = performance.now();
      const renderTime = now - lastRenderTimeRef.current;
      const timeSinceMount = now - mountTimeRef.current;

      lastRenderTimeRef.current = now;

      // 超过一帧时间（16.67ms @60fps）时警告
      if (renderTime > 16.67) {
        console.warn(
          `[Performance] ${componentName} 渲染 #${renderCountRef.current} 耗时 ${renderTime.toFixed(2)}ms`,
          `(挂载后 ${(timeSinceMount / 1000).toFixed(2)}s)`
        );
      }

      // 如果组件渲染次数过多也警告
      if (renderCountRef.current > 50 && renderCountRef.current % 10 === 0) {
        console.warn(
          `[Performance] ${componentName} 已渲染 ${renderCountRef.current} 次`,
          '考虑使用 React.memo 或优化状态管理'
        );
      }
    });

    return React.createElement(Component, props);
  }) as unknown as React.ComponentType<P>;
}

/**
 * Hook用于监控异步操作性能
 */
export function usePerformanceMonitor(operationName: string) {
  return useRef({
    start: () => {
      const startTime = performance.now();
      return {
        end: () => {
          const duration = performance.now() - startTime;
          if (import.meta.env.DEV && duration > 100) {
            console.warn(
              `[Performance] ${operationName} 耗时 ${duration.toFixed(2)}ms`
            );
          }
          return duration;
        },
      };
    },
  }).current;
}

/**
 * 测量API调用性能
 */
export async function measureApiCall<T>(
  apiName: string,
  apiCall: () => Promise<T>
): Promise<T> {
  const startTime = performance.now();

  try {
    const result = await apiCall();
    const duration = performance.now() - startTime;

    if (import.meta.env.DEV) {
      if (duration > 1000) {
        console.warn(`[API] ${apiName} 耗时 ${duration.toFixed(0)}ms (慢)`);
      } else if (duration > 500) {
        console.info(`[API] ${apiName} 耗时 ${duration.toFixed(0)}ms`);
      }
    }

    return result;
  } catch (error) {
    const duration = performance.now() - startTime;
    console.error(`[API] ${apiName} 失败 (${duration.toFixed(0)}ms)`, error);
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
export function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timeout: ReturnType<typeof setTimeout> | null = null;

  return function executedFunction(...args: Parameters<T>) {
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
export function throttle<T extends (...args: any[]) => any>(
  func: T,
  limit: number
): (...args: Parameters<T>) => void {
  let inThrottle: boolean;

  return function executedFunction(...args: Parameters<T>) {
    if (!inThrottle) {
      func(...args);
      inThrottle = true;
      setTimeout(() => (inThrottle = false), limit);
    }
  };
}
