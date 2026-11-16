import { useContext, useEffect } from 'react';
import { UNSAFE_LocationContext } from 'react-router-dom';
import { getGenerateStatus } from '../api';
import type { TaskView } from '../api/tasks';
import { useGenerateStore, useUserStore } from '../store';
import toast from 'react-hot-toast';

export function useTaskLocation(): void {
  const location = useContext(UNSAFE_LocationContext)?.location;
  const user = useUserStore(state => state.userId);
  useEffect(() => {
    const task = (location?.state as { sourceTask?: Pick<TaskView, 'id' | 'kind' | 'safeParams'> } | null)?.sourceTask;
    if (!task || !user || !['image', 'agent_image'].includes(task.kind)) return;
    let closed = false;
    const store = useGenerateStore.getState();
    const existing = store.tasks.find(item => item.results.some(result => result.id === task.id));
    if (existing) store.switchTask(existing.id);
    const reveal = () => requestAnimationFrame(() => document.getElementById('generation-result-' + task.id)?.scrollIntoView?.({ block: 'center' }));
    if (existing) { reveal(); return; }
    void getGenerateStatus(task.id).then(status => {
      if (closed || useUserStore.getState().userId !== user) return;
      const current = useGenerateStore.getState();
      const id = current.createTask('任务中心恢复');
      current.setParams({ prompt: task.safeParams.prompt || '', ...(task.safeParams.model ? { model: task.safeParams.model } : {}) });
      current.setTaskResults(id, [{ id: status.id, status: status.status === 'pending' || status.status === 'running' ? 'pending' : status.status === 'needs_review' ? 'failed' : status.status, imageUrl: status.imageUrl || '', thumbnailUrl: status.thumbnailUrl, error: status.error || '', phase: status.phase, attempt: status.attempt }]);
      reveal();
    }).catch(error => { if (!closed) toast.error(error instanceof Error ? error.message : '原任务定位失败，请刷新核对'); });
    return () => { closed = true; };
  }, [location?.key, location?.state, user]);
}
