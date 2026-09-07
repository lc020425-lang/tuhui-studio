import { api } from '../../api';
import type { ImageTaskConfig, SampleSubmission, SamplesView, SaveImageTaskContract, SubmitSamples } from './types';

const schemePath = (id: string) => `/creation/schemes/${encodeURIComponent(id)}`;
const json = (signal: AbortSignal) => ({ signal, headers: { 'Content-Type': 'application/json' } });
const checkedView = (data: SamplesView): SamplesView => {
  if (!data || !Number.isInteger(data.revision) || !Number.isInteger(data.inputRevision)
    || !Array.isArray(data.batches) || !Array.isArray(data.models) || !Array.isArray(data.blockers)
    || !data.batches.every(batch => Array.isArray(batch.jobs))
    || !data.models.every(model => Array.isArray(model.sizes) && Array.isArray(model.qualities))) throw new Error('invalid-samples-view');
  return data;
};
const checkedSubmission = (data: SampleSubmission): SampleSubmission => ({ batchId: data.batchId, view: checkedView(data.view) });
export async function getSamples(id: string, page: number, signal: AbortSignal) {
  return checkedView((await api.get<SamplesView>(`${schemePath(id)}/samples`, { params: { page }, signal })).data);
}
export async function submitSamples(id: string, body: SubmitSamples, signal: AbortSignal) {
  // A retry uses exactly these original values, not the current controls or additional caller fields.
  const { revision, inputRevision, requestKey, modelSelection, size, quality, count } = body;
  return checkedSubmission((await api.post<SampleSubmission>(`${schemePath(id)}/samples`, { revision, inputRevision, requestKey, modelSelection, size, quality, count }, json(signal))).data);
}
export async function findSampleRequest(id: string, requestKey: string, signal: AbortSignal) {
  return checkedSubmission((await api.get<SampleSubmission>(`${schemePath(id)}/samples/by-request/${encodeURIComponent(requestKey)}`, { signal })).data);
}
export async function selectSample(id: string, revision: number, jobId: string, signal: AbortSignal) {
  return checkedView((await api.post<SamplesView>(`${schemePath(id)}/sample-selection`, { revision, jobId }, json(signal))).data);
}
export async function reconcileSampleJob(jobId: string, note: string, signal: AbortSignal) {
  return (await api.post<{ success: true }>(`/creation/image-jobs/${encodeURIComponent(jobId)}/reconcile`, { confirmed: true, note }, json(signal))).data;
}
function checkedConfig(data: ImageTaskConfig): ImageTaskConfig {
  if (!data || typeof data.revision !== 'string' || !Array.isArray(data.providers)) throw new Error('invalid-image-task-config');
  // Retain only the declaration DTO, even if a future server accidentally sends extra secret fields.
  return { revision: data.revision, providers: data.providers.map(({ provider, label, active, apiKeyConfigured, apiProtocol, models }) => ({
    provider, label, active, apiKeyConfigured, apiProtocol, models: models.map(({ model, hasImageInput, contract }) => ({
      model, hasImageInput, contract: contract ? { sizes: [...contract.sizes], qualities: [...contract.qualities], maxReferences: contract.maxReferences } : null,
    })),
  })) };
}
export async function getImageTaskConfig(signal: AbortSignal) {
  return checkedConfig((await api.get<ImageTaskConfig>('/config/admin/image-tasks', { signal })).data);
}
export async function saveImageTaskContract(body: SaveImageTaskContract, signal: AbortSignal) {
  const { revision, provider, model, contract: { sizes, qualities, maxReferences } } = body;
  return checkedConfig((await api.put<ImageTaskConfig>('/config/admin/image-tasks', { revision, provider, model, contract: { sizes, qualities, maxReferences } }, json(signal))).data);
}
