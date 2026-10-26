import { useRef, useEffect, useCallback } from 'react';

interface PollOptions {
  /** 轮询间隔（毫秒） */
  interval?: number;
  /** 最大轮询时长（毫秒） */
  timeout?: number;
  /** 成功条件检查函数 */
  checkSuccess?: (data: any) => boolean;
  /** 失败条件检查函数 */
  checkFailure?: (data: any) => boolean | string;
}

/**
 * 轮询管理Hook
 *
 * 提供可取消的轮询功能，自动清理资源，防止内存泄漏
 *
 * @example
 * const { startPolling, cancelPolling } = usePolling();
 *
 * const result = await startPolling(
 *   async () => getStatus(id),
 *   {
 *     interval: 2000,
 *     timeout: 600000,
 *     checkSuccess: (data) => data.status === 'completed',
 *     checkFailure: (data) => data.status === 'failed' && data.error
 *   }
 * );
 */
export function usePolling() {
  const abortControllerRef = useRef<AbortController | null>(null);
  const timeoutIdRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 组件卸载时自动取消所有轮询
  useEffect(() => {
    return () => {
      cancelPolling();
    };
  }, []);

  const cancelPolling = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (timeoutIdRef.current) {
      clearTimeout(timeoutIdRef.current);
      timeoutIdRef.current = null;
    }
  }, []);

  const startPolling = useCallback(
    async <T,>(
      fetchFn: () => Promise<T>,
      options: PollOptions = {}
    ): Promise<T> => {
      const {
        interval = 2000,
        timeout = 600000,
        checkSuccess,
        checkFailure,
      } = options;

      // 取消之前的轮询
      cancelPolling();

      // 创建新的AbortController
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const startTime = Date.now();
      const deadline = startTime + timeout;

      return new Promise<T>((resolve, reject) => {
        const poll = async () => {
          // 检查是否已取消
          if (controller.signal.aborted) {
            reject(new Error('轮询已取消'));
            return;
          }

          // 检查是否超时
          if (Date.now() >= deadline) {
            reject(new Error('轮询超时'));
            return;
          }

          try {
            const data = await fetchFn();

            // 检查是否已取消（在等待期间可能被取消）
            if (controller.signal.aborted) {
              reject(new Error('轮询已取消'));
              return;
            }

            // 检查失败条件
            if (checkFailure) {
              const failureResult = checkFailure(data);
              if (failureResult) {
                const errorMessage =
                  typeof failureResult === 'string'
                    ? failureResult
                    : '操作失败';
                reject(new Error(errorMessage));
                return;
              }
            }

            // 检查成功条件
            if (checkSuccess) {
              if (checkSuccess(data)) {
                resolve(data);
                return;
              }
            } else {
              // 如果没有提供成功条件，第一次成功获取数据就返回
              resolve(data);
              return;
            }

            // 继续轮询
            timeoutIdRef.current = setTimeout(poll, interval);
          } catch (error) {
            // 网络错误等，继续轮询而不是立即失败
            // 除非是AbortError
            if (error instanceof Error && error.name === 'AbortError') {
              reject(new Error('轮询已取消'));
              return;
            }

            // 检查是否超时
            if (Date.now() >= deadline) {
              reject(new Error('轮询超时'));
              return;
            }

            // 继续轮询
            timeoutIdRef.current = setTimeout(poll, interval);
          }
        };

        // 开始第一次轮询
        poll();
      });
    },
    [cancelPolling]
  );

  return {
    startPolling,
    cancelPolling,
  };
}

/**
 * 批量轮询管理Hook
 *
 * 用于同时管理多个轮询任务
 *
 * @example
 * const { startBatchPolling, cancelAll } = useBatchPolling();
 *
 * const results = await startBatchPolling(
 *   ids.map(id => ({
 *     key: id,
 *     fetchFn: () => getStatus(id),
 *     options: { interval: 2000, checkSuccess: (data) => data.status === 'completed' }
 *   }))
 * );
 */
export function useBatchPolling() {
  const pollersRef = useRef<Map<string, AbortController>>(new Map());

  useEffect(() => {
    return () => {
      // 组件卸载时取消所有轮询
      pollersRef.current.forEach(controller => controller.abort());
      pollersRef.current.clear();
    };
  }, []);

  const cancelAll = useCallback(() => {
    pollersRef.current.forEach(controller => controller.abort());
    pollersRef.current.clear();
  }, []);

  const cancel = useCallback((key: string) => {
    const controller = pollersRef.current.get(key);
    if (controller) {
      controller.abort();
      pollersRef.current.delete(key);
    }
  }, []);

  const startBatchPolling = useCallback(
    async <T,>(
      tasks: Array<{
        key: string;
        fetchFn: () => Promise<T>;
        options?: PollOptions;
      }>
    ): Promise<Map<string, T | Error>> => {
      const results = new Map<string, T | Error>();

      // 为每个任务创建独立的轮询
      const promises = tasks.map(async ({ key, fetchFn, options = {} }) => {
        const {
          interval = 2000,
          timeout = 600000,
          checkSuccess,
          checkFailure,
        } = options;

        // 创建独立的AbortController
        const controller = new AbortController();
        pollersRef.current.set(key, controller);

        const startTime = Date.now();
        const deadline = startTime + timeout;

        try {
          while (Date.now() < deadline) {
            if (controller.signal.aborted) {
              throw new Error('轮询已取消');
            }

            const data = await fetchFn();

            if (controller.signal.aborted) {
              throw new Error('轮询已取消');
            }

            // 检查失败条件
            if (checkFailure) {
              const failureResult = checkFailure(data);
              if (failureResult) {
                const errorMessage =
                  typeof failureResult === 'string'
                    ? failureResult
                    : '操作失败';
                throw new Error(errorMessage);
              }
            }

            // 检查成功条件
            if (checkSuccess) {
              if (checkSuccess(data)) {
                results.set(key, data);
                pollersRef.current.delete(key);
                return;
              }
            } else {
              results.set(key, data);
              pollersRef.current.delete(key);
              return;
            }

            // 等待下一次轮询
            await new Promise(resolve => setTimeout(resolve, interval));
          }

          throw new Error('轮询超时');
        } catch (error) {
          results.set(key, error as Error);
          pollersRef.current.delete(key);
        }
      });

      await Promise.all(promises);
      return results;
    },
    []
  );

  return {
    startBatchPolling,
    cancel,
    cancelAll,
  };
}
