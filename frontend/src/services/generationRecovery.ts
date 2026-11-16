import { getGenerationByIdempotencyKey, imageOutputChoices, IMAGE_ASPECT_RATIOS, type GeneratePayload, type PublicProvider } from '../api';
import { SUBMISSION_CONFIRMATION_MS } from '../lib/generationSubmissionPolicy';
import { useGenerateStore, useUserStore, type GenerateResult, type GenerateTask } from '../store';
import { isGenerationSubmissionActive, submitGenerationWithIdempotency } from './generationSubmission';

const UNCONFIRMED = '提交结果尚未确认，请检查网络后重试。重试会先查询原任务，避免重复生成。';
const retrying = new Set<string>();
export const GENERATION_SUBMISSION_RECOVERED = 'generation-submission-recovered';

export function submissionConfirmationPatch(result: GenerateResult, createdAt: string): Partial<GenerateResult> {
  const since = result.confirmationStartedAt ?? result.submittedAt ?? Date.parse(createdAt);
  if (!isGenerationSubmissionActive(result.idempotencyKey)
    && (!Number.isFinite(since) || Date.now() - since >= SUBMISSION_CONFIRMATION_MS)) {
    return { status: 'unconfirmed', error: UNCONFIRMED };
  }
  return { error: '正在确认提交结果，请稍候…' };
}

function legacyPayload(task: GenerateTask, result: GenerateResult, providers: PublicProvider[]): GeneratePayload {
  const params = task.params;
  const provider = providers.find(item => item.provider === params.provider);
  const ratios = provider?.aspectRatios?.[params.model] || IMAGE_ASPECT_RATIOS;
  const requestedRatio = params.aspectRatio || (params.width > params.height ? '16:9' : params.height > params.width ? '9:16' : '1:1');
  const aspectRatio = ratios.includes(requestedRatio) ? requestedRatio : ratios[0];
  return {
    prompt: result.scenePrompt || params.prompt,
    negPrompt: params.negPrompt,
    provider: params.provider,
    model: params.model,
    style: 'default',
    ...imageOutputChoices(provider, params.model, params),
    ...(params.customAspectRatio !== undefined
      ? { customAspectRatio: params.customAspectRatio }
      : { aspectRatio }),
  };
}

/** A retry always reconciles first, and only reuses the original submission key. */
export async function retryGenerationSubmission(
  taskId: string,
  resultId: string,
  providers: PublicProvider[],
  composeImages: (images: string[]) => Promise<string>,
): Promise<void> {
  const owner = useUserStore.getState().userId;
  const task = useGenerateStore.getState().tasks.find(item => item.id === taskId);
  const result = task?.results.find(item => item.id === resultId);
  if (!owner || !task || !result || result.status !== 'unconfirmed' || !result.idempotencyKey) return;
  const lock = `${owner}:${taskId}:${result.idempotencyKey}`;
  if (retrying.has(lock)) return;
  retrying.add(lock);
  const current = () => useUserStore.getState().userId === owner
    && useGenerateStore.getState().tasks.some(item => item.id === taskId
      && item.results.some(entry => entry.id === resultId && entry.idempotencyKey === result.idempotencyKey));
  const update = (patch: Partial<GenerateResult>) => {
    if (current()) useGenerateStore.getState().updateTaskResult(taskId, resultId, patch);
  };
  const accept = (id: string) => {
    if (!current()) return;
    update({
      id, status: 'pending', error: undefined, retryPayload: undefined,
      needsReferenceImage: undefined, confirmationStartedAt: undefined,
    });
    window.dispatchEvent(new Event(GENERATION_SUBMISSION_RECOVERED));
  };
  update({ status: 'pending', confirmationStartedAt: Date.now(), error: '正在确认原提交…' });
  try {
    try {
      const existing = await getGenerationByIdempotencyKey(result.idempotencyKey);
      accept(existing.id);
      return;
    } catch (error) {
      if ((error as { response?: { status?: number } })?.response?.status !== 404) throw error;
    }
    if (!current()) return;
    const payload = { ...(result.retryPayload || legacyPayload(task, result, providers)) };
    if ((result.needsReferenceImage || (!result.retryPayload && task.mode === 'img2img')) && !payload.sourceImage) {
      const images = task.params.sourceImages?.length ? task.params.sourceImages : task.params.sourceImage ? [task.params.sourceImage] : [];
      if (!images.length) {
        update({ status: 'unconfirmed', error: '请重新添加原参考图，再重试此张提交。' });
        return;
      }
      payload.sourceImage = await composeImages(images);
    }
    if (!current()) return;
    update({ retryPayload: payload, confirmationStartedAt: undefined, error: undefined });
    const accepted = await submitGenerationWithIdempotency(payload, result.idempotencyKey, () => {
      if (!current()) throw new DOMException('提交已取消或账号已切换', 'AbortError');
    });
    accept(accepted.id);
  } catch {
    update({ status: 'unconfirmed', error: UNCONFIRMED });
  } finally {
    retrying.delete(lock);
  }
}
