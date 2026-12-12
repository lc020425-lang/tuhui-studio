import { useGenerateStore, useUserStore, type GenerateParams, type GenerateMode } from '../../store';
import { uploadWorkspaceReference, type GeneratePayload } from '../../api';
import {
  submitGenerationWithIdempotency,
  isAmbiguousGenerationError,
  createIdempotencyKey,
} from '../../services/generationSubmission';

export async function stageWorkspaceReferences(
  references: string[],
  isCurrent: () => boolean,
): Promise<string[]> {
  const ids = new Map<string, string>();
  for (const image of references) {
    if (!isCurrent()) throw new Error('任务或设置已更改，已取消本次提交');
    if (!ids.has(image)) ids.set(image, (await uploadWorkspaceReference(image)).id);
  }
  if (!isCurrent()) throw new Error('任务或设置已更改，已取消本次提交');
  return references.map((value) => ids.get(value)!);
}

export async function submitWorkspaceBatch(input: {
  userId: string | null;
  activeId: string;
  params: GenerateParams;
  mode: GenerateMode;
  payload: GeneratePayload;
  label: string;
  prompt: string;
}) {
  const { userId, activeId, params, mode, payload, label, prompt } = input;
  const store = useGenerateStore.getState();
  const sameOwner = () => useUserStore.getState().userId === userId;
  if (!sameOwner() || store.activeTaskId !== activeId || store.isGenerating) return;
  const taskId = store.results.length ? store.createTask(label) : activeId;
  store.setParams({ ...params, stagedReferenceIds: payload.referenceIds });
  store.setMode(mode);
  const submittedAt = Date.now();
  const requestedRatio = payload.customAspectRatio || payload.aspectRatio || params.customAspectRatio || params.aspectRatio;
  const slots = Array.from({ length: params.count ?? 1 }, (_, index) => ({
    id: 'pending-' + submittedAt + '-' + index,
    idempotencyKey: createIdempotencyKey(),
    submittedAt,
    submitting: true,
    status: 'pending' as const,
    imageUrl: '',
    requestedRatio,
    scenePrompt: prompt,
  }));
  store.setTaskResults(taskId, slots);
  await Promise.all(
    slots.map(async (slot) => {
      try {
        const result = await submitGenerationWithIdempotency(
          { ...payload, style: 'default' },
          slot.idempotencyKey,
          () => {
            if (!sameOwner()) throw new DOMException('账号已切换', 'AbortError');
          },
        );
        if (sameOwner())
          store.updateTaskResult(taskId, slot.id, { id: result.id, status: 'pending', submitting: false, error: undefined });
      } catch (error) {
        if (!sameOwner()) return;
        const ambiguous = isAmbiguousGenerationError(error);
        store.updateTaskResult(taskId, slot.id, {
          status: ambiguous ? 'pending' : 'failed',
          submitting: false,
          error: ambiguous
            ? '提交结果待确认，正在使用原幂等键查询，请勿重复提交'
            : error instanceof Error
              ? error.message
              : '提交被拒绝',
        });
      }
    }),
  );
}
