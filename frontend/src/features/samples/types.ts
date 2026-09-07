/** Wire contracts only. No provider secrets, image bytes, or backend imports belong here. */
export type SampleQuality = 'low' | 'medium' | 'high';
export interface SampleModel {
  selection: string;
  label: string;
  sizes: { value: string; width: number; height: number; label: string }[];
  qualities: SampleQuality[];
  maxReferences: number;
}
export interface SampleResult { assetId: string; assetVersionId: string; previewPath: string; contentPath: string }
export interface SampleJob {
  id: string; ordinal: number;
  status: 'queued' | 'generating' | 'saving' | 'succeeded' | 'failed' | 'interrupted';
  modelAttempts: number; storageAttempts: number; errorCode: string | null;
  createdAt: string; finishedAt: string | null; result: SampleResult | null;
}
/** The batch's immutable input snapshot, never the workspace's current references. */
export interface SampleReference {
  assetId: string; assetVersionId: string;
  role: 'product-subject' | 'product-detail' | 'scene-reference';
  label: string; available: boolean; previewPath: string | null; contentPath: string | null;
}
export interface SampleBatch {
  id: string; inputRevision: number; stale: boolean; createdAt: string;
  modelSelection: string; size: string; quality: SampleQuality; references: SampleReference[]; jobs: SampleJob[];
}
export interface SamplesView {
  revision: number; inputRevision: number; directionChoiceId: string | null;
  models: SampleModel[]; blockers: string[];
  selectedSample: (SampleResult & { id: string; jobId: string; batchId: string }) | null;
  batches: SampleBatch[]; page: number; hasMore: boolean; canReconcile: boolean;
}
export interface SubmitSamples {
  revision: number; inputRevision: number; requestKey: string;
  modelSelection: string; size: string; quality: SampleQuality; count: number;
}
export interface SampleSubmission { batchId: string; view: SamplesView }
export interface ImageTaskContract { sizes: string[]; qualities: SampleQuality[]; maxReferences: number }
export interface ImageTaskProvider {
  provider: string; label: string; active: boolean; apiKeyConfigured: boolean; apiProtocol: string;
  models: { model: string; hasImageInput: boolean; contract: ImageTaskContract | null }[];
}
export interface ImageTaskConfig { revision: string; providers: ImageTaskProvider[] }
export interface SaveImageTaskContract { revision: string; provider: string; model: string; contract: ImageTaskContract }
