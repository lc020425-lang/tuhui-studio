import { useCallback, useEffect, useRef } from 'react';
import { getGenerateStatus, getGenerationByIdempotencyKey } from '../../api';
import { nextPollDelay } from '../../utils/pollDelay';

export interface PolledTaskUpdate {
  status: 'pending' | 'completed' | 'failed';
  imageUrl?: string;
  thumbnailUrl?: string;
  duration?: number;
  error?: string;
  phase?: 'request' | 'generate' | 'download' | null;
  attempt?: number | null;
  timings?: Partial<Record<'request' | 'generate' | 'download', number>> | null;
  phaseStartedAt?: number | null;
  expectedMs?: number;
}

export interface UseGenerationPollerOptions {
  isOwnedContext: () => boolean;
  onUpdateResult: (taskId: string, resultId: string, patch: PolledTaskUpdate) => void;
  onReplacePendingId?: (taskId: string, oldId: string, nextId: string) => void;
  onFinished?: (taskId: string, resultId: string, status: 'completed' | 'failed') => void;
}

const MAX_POLL_DURATION_MS = 12 * 60 * 1000;

/**
 * Reusable exponential-backoff task polling & idempotent recovery hook
 * inspired by chatgpt2api's `ImageTaskService` polling lifecycle.
 */
export function useGenerationPollerRuntime({
  isOwnedContext,
  onUpdateResult,
  onReplacePendingId,
  onFinished,
}: UseGenerationPollerOptions) {
  const timersRef = useRef<Map<string, number>>(new Map());
  const activeRef = useRef(true);

  const clearAllTimers = useCallback(() => {
    for (const timer of timersRef.current.values()) {
      window.clearTimeout(timer);
    }
    timersRef.current.clear();
  }, []);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      clearAllTimers();
    };
  }, [clearAllTimers]);

  const pollTaskResult = useCallback(
    (taskId: string, resultId: string, startedAt = Date.now(), attempt = 0) => {
      const scheduleNext = (nextAttempt: number) => {
        if (!activeRef.current || !isOwnedContext()) return;
        const existing = timersRef.current.get(resultId);
        if (existing) window.clearTimeout(existing);

        const delay = nextAttempt === 0 ? 500 : nextPollDelay({ failures: nextAttempt, visibleMs: 1200, hiddenMs: 3600 });
        const timer = window.setTimeout(async () => {
          timersRef.current.delete(resultId);
          if (!activeRef.current || !isOwnedContext()) return;

          if (Date.now() - startedAt > MAX_POLL_DURATION_MS) {
            onUpdateResult(taskId, resultId, {
              status: 'failed',
              error: '等待生图结果超时，请前往画廊或刷新查看',
            });
            onFinished?.(taskId, resultId, 'failed');
            return;
          }

          try {
            const status = await getGenerateStatus(resultId);
            if (!activeRef.current || !isOwnedContext()) return;

            if (status.status === 'completed' && status.imageUrl) {
              onUpdateResult(taskId, resultId, {
                status: 'completed',
                imageUrl: status.imageUrl,
                thumbnailUrl: status.thumbnailUrl,
                duration: status.duration,
                phase: null,
                attempt: status.attempt ?? null,
                timings: status.timings ?? null,
              });
              onFinished?.(taskId, resultId, 'completed');
              return;
            }

            if (status.status === 'failed') {
              onUpdateResult(taskId, resultId, {
                status: 'failed',
                error: status.publicError || status.error || '生成失败',
                phase: status.phase ?? null,
                attempt: status.attempt ?? null,
                timings: status.timings ?? null,
              });
              onFinished?.(taskId, resultId, 'failed');
              return;
            }

            onUpdateResult(taskId, resultId, {
              status: 'pending',
              phase: status.phase ?? null,
              attempt: status.attempt ?? null,
              timings: status.timings ?? null,
              phaseStartedAt: status.phaseStartedAt ?? null,
              expectedMs: status.expectedMs,
            });
            scheduleNext(nextAttempt + 1);
          } catch (err: unknown) {
            if (!activeRef.current || !isOwnedContext()) return;
            const httpStatus = (err as { response?: { status?: number } })?.response?.status;
            if (httpStatus === 404 || httpStatus === 410) {
              onUpdateResult(taskId, resultId, {
                status: 'failed',
                error: '生图任务不存在或已过期',
              });
              onFinished?.(taskId, resultId, 'failed');
              return;
            }
            scheduleNext(nextAttempt + 1);
          }
        }, delay);

        timersRef.current.set(resultId, timer);
      };

      scheduleNext(attempt);
    },
    [isOwnedContext, onUpdateResult, onFinished],
  );

  const recoverAmbiguousSubmission = useCallback(
    async (taskId: string, placeholderId: string, idempotencyKey: string, submittedAt = Date.now()) => {
      if (!idempotencyKey || !activeRef.current || !isOwnedContext()) return false;
      try {
        const found = await getGenerationByIdempotencyKey(idempotencyKey);
        if (!activeRef.current || !isOwnedContext() || !found?.id) return false;
        onReplacePendingId?.(taskId, placeholderId, found.id);
        pollTaskResult(taskId, found.id, submittedAt, 0);
        return true;
      } catch {
        return false;
      }
    },
    [isOwnedContext, onReplacePendingId, pollTaskResult],
  );

  return {
    pollTaskResult,
    recoverAmbiguousSubmission,
    clearAllTimers,
  };
}
