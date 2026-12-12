import { useCallback, useEffect, useRef } from 'react';
import { getGenerateStatus, getGenerationByIdempotencyKey, reportGenerationViewed } from '../../api';
import { useGenerateStore, useUserStore, type GenerateResult } from '../../store';
import { nextPollDelay } from '../../utils/pollDelay';
import { noticeGenerationFinished } from '../../services/completionNotice';

export function useWorkspaceResults(userId: string | null) {
  const updateTaskResult = useGenerateStore(s => s.updateTaskResult);
  const pushHistory = useGenerateStore(s => s.pushHistory);
  const watchedResultIds = useRef(new Set<string>());
  const reportedViewIds = useRef(new Set<string>());
  const reportView = useCallback((result: GenerateResult) => {
    if (!result.submittedAt || !watchedResultIds.current.has(result.id) || reportedViewIds.current.has(result.id)) return;
    reportedViewIds.current.add(result.id);
    void reportGenerationViewed(result.id, Date.now() - result.submittedAt).catch(() => undefined);
  }, []);

  // One polling loop owns all persisted tasks; submission never owns their lifetime.
  useEffect(() => {
    if (!userId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const failuresById = new Map<string, number>();
    let polling = false;
    const current = () => !disposed && useUserStore.getState().userId === userId;
    const poll = async () => {
      if (polling) return;
      polling = true;
      clearTimeout(timer);
      let pendingCount = 0;
      try {
        const { tasks, activeTaskId } = useGenerateStore.getState();
        const pending = [...tasks].sort((a, b) => Number(b.id === activeTaskId) - Number(a.id === activeTaskId))
          .flatMap(task => task.results
            .filter(result => result.status === 'pending' && !result.submitting && (!result.id.startsWith('pending-') || result.idempotencyKey))
            .map(result => ({ task, result })));
        pendingCount = pending.length;
        const activeIds = new Set(pending.map(({ result }) => result.id));
        for (const trackedId of [...failuresById.keys()]) {
          if (!activeIds.has(trackedId)) failuresById.delete(trackedId);
        }
        let next = 0;
        let unauthorized = false;
        const check = async ({ task, result }: (typeof pending)[number]) => {
          let generationId = result.id;
          const stillPending = () => current() && useGenerateStore.getState().tasks
            .find(item => item.id === task.id)?.results.some(item => item.id === generationId && item.status === 'pending');
          if (!stillPending()) return;
          try {
            if (generationId.startsWith('pending-')) {
              const recovered = await getGenerationByIdempotencyKey(result.idempotencyKey!);
              if (!stillPending()) return;
              updateTaskResult(task.id, generationId, { id: recovered.id, error: undefined });
              failuresById.delete(generationId);
              generationId = recovered.id;
            }
            watchedResultIds.current.add(generationId);
            const st = await getGenerateStatus(generationId);
            if (!stillPending()) return;
            failuresById.delete(generationId);
            if (st.status === 'completed' && st.imageUrl) {
              // The response already contains a completed result. Render it without delaying the next status query.
              updateTaskResult(task.id, generationId, {
                imageUrl: st.imageUrl,
                thumbnailUrl: st.thumbnailUrl || undefined,
                masterAvailable: st.masterAvailable === true,
                status: 'completed',
                phase: 'download',
                attempt: st.attempt,
                timings: st.timings,
                phaseStartedAt: null,
                error: undefined,
                failureCode: null,
                retryable: undefined,
                ...(typeof st.width === 'number' ? { width: st.width } : {}),
                ...(typeof st.height === 'number' ? { height: st.height } : {}),
                ...(typeof st.requestedWidth === 'number' ? { requestedWidth: st.requestedWidth } : {}),
                ...(typeof st.requestedHeight === 'number' ? { requestedHeight: st.requestedHeight } : {}),
                ...(typeof st.originalWidth === 'number' ? { originalWidth: st.originalWidth } : {}),
                ...(typeof st.originalHeight === 'number' ? { originalHeight: st.originalHeight } : {}),
                ...(st.upscaled !== undefined ? { upscaled: st.upscaled } : {}),
                ...(st.cropped !== undefined ? { cropped: st.cropped } : {}),
                ...(st.padded !== undefined ? { padded: st.padded } : {}),
              });
              pushHistory({ id: generationId, imageUrl: st.imageUrl, prompt: result.scenePrompt || task.params.prompt, createdAt: new Date().toISOString() });
              noticeGenerationFinished('completed');
            } else if (st.status === 'failed') {
              updateTaskResult(task.id, generationId, {
                status: 'failed',
                error: st.publicError || st.error || '生成失败',
                failureCode: st.failureCode ?? null,
                retryable: st.retryable,
                phase: st.phase,
                attempt: st.attempt,
                timings: st.timings,
                phaseStartedAt: null,
              });
              noticeGenerationFinished('failed');
            } else {
              const waited = Date.now() - (result.submittedAt ?? Date.parse(task.createdAt));
              updateTaskResult(task.id, generationId, {
                phase: st.phase || 'request',
                attempt: st.attempt,
                timings: st.timings,
                phaseStartedAt: st.phaseStartedAt,
                ...(st.expectedMs ? { expectedMs: st.expectedMs } : {}),
                error: waited <= 180_000 ? undefined : '本次生成耗时较长，可离开页面，稍后查看',
              });
            }
          } catch (error: unknown) {
            if (!stillPending()) return;
            failuresById.set(generationId, (failuresById.get(generationId) ?? 0) + 1);
            const status = (error as { response?: { status?: number } })?.response?.status;
            updateTaskResult(task.id, generationId, { error: status === 404
              ? generationId.startsWith('pending-') ? '正在使用原幂等键确认提交结果，请勿重复提交' : '暂未找到任务，结果待确认，请勿重复提交'
              : status === 401 || status === 403
                ? '查询权限不可用，请检查登录状态'
                : '连接暂时中断，正在恢复查询；后台任务可能仍在执行' });
            if (status === 401) unauthorized = true;
          }
        };
        // Slow lookups must not block the rest of a batch. Bound the total across all tasks.
        const consume = async () => {
          while (current() && !unauthorized && next < pending.length) await check(pending[next++]);
        };
        await Promise.all(Array.from({ length: Math.min(4, pending.length) }, consume));
      } finally {
        polling = false;
      }
      if (current()) {
        // Background tabs keep a short interval (browsers throttle it anyway) so a result
        // is ready the moment the user returns; returning also polls at once.
        const minFailures = failuresById.size > 0 && failuresById.size === pendingCount ? Math.min(...failuresById.values()) : 0;
        const delay = nextPollDelay({ failures: minFailures, visibleMs: 2_000, hiddenMs: 5_000 });
        timer = setTimeout(() => void poll(), delay);
      }
    };
    const pollWhenVisible = () => { if (!document.hidden) void poll(); };
    document.addEventListener('visibilitychange', pollWhenVisible);
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', pollWhenVisible);
    };
  }, [userId, updateTaskResult, pushHistory]);

  return reportView;
}
