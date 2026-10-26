import { describe, expect, it } from 'vitest';
import { useGenerateStore, type GenerateTask } from '../src/store';

describe('persisted generation recovery', () => {
  const state = useGenerateStore.getState();
  const task = state.tasks[0];
  const recover = (id: string) => {
    const persisted: GenerateTask = { ...task, status: 'generating', results: [{ id, imageUrl: '', status: 'pending' }] };
    return useGenerateStore.persist.getOptions().merge!({ tasks: [persisted], activeTaskId: task.id }, state);
  };
  it('keeps server task ids pending and restores the generation guard', () => {
    const restored = recover('e263edcb-5fae-479a-ae29-28bdff489f04');
    expect(restored.results[0].status).toBe('pending');
    expect(restored.results[0].id).toBe('e263edcb-5fae-479a-ae29-28bdff489f04');
    expect(restored.isGenerating).toBe(true);
  });
  it('does not tell users to resubmit an unconfirmed submission', () => {
    const restored = recover('pending-123-0');
    expect(restored.results[0].status).toBe('pending');
    expect(restored.results[0].error).toContain('避免重复生成');
  });
  it('keeps a placeholder idempotency key across persistence and reload', () => {
    const keyed = { ...task, status: 'generating' as const, results: [{ id: 'pending-reload', imageUrl: '', status: 'pending' as const, idempotencyKey: 'persisted-key' }] };
    const persisted = useGenerateStore.persist.getOptions().partialize!({ ...state, tasks: [keyed], activeTaskId: task.id });
    const restored = useGenerateStore.persist.getOptions().merge!(persisted, state);
    expect(restored.results[0].idempotencyKey).toBe('persisted-key');
    expect(restored.results[0].error).toContain('幂等键');
  });
  it('persists a returned server id before completion and derives final state', () => {
    const id = useGenerateStore.getState().createTask();
    useGenerateStore.getState().setTaskResults(id, [{ id: 'pending-1', imageUrl: '', status: 'pending' }]);
    useGenerateStore.getState().updateTaskResult(id, 'pending-1', { id: 'server-id' });
    expect(useGenerateStore.getState().results[0].id).toBe('server-id');
    expect(useGenerateStore.getState().isGenerating).toBe(true);
    useGenerateStore.getState().updateTaskResult(id, 'server-id', { status: 'completed', imageUrl: '/test.png' });
    expect(useGenerateStore.getState().isGenerating).toBe(false);
  });
  it('keeps previews in memory only without dropping the pending task', () => {
    const persisted = useGenerateStore.persist.getOptions().partialize!({
      ...state, tasks: [{ ...task, results: [{ id: 'saving-task', status: 'pending', imageUrl: '', previewImageUrl: 'data:image/png;base64,AA==' }] }],
    });
    expect(persisted.tasks[0].results).toHaveLength(1);
    expect(persisted.tasks[0].results[0]).not.toHaveProperty('previewImageUrl');
    expect(JSON.stringify(persisted)).not.toContain('base64');
  });
});
