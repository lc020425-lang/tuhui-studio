import type {ImageJob,ImageJobBatch} from '@prisma/client';
export type ImageJobStatus='queued'|'generating'|'saving'|'succeeded'|'failed'|'interrupted';
/** Internal server-prepared descriptor, NOT a validated provider capability claim. */
export interface ImageDescriptor {provider:string;model:string;prompt:string;width:number;height:number;quality:'low'|'medium'|'high';contractFingerprint?:string}
export interface ImageSubmission {schemeId:string;inputRevision:number;requestKey:string;jobs:ImageDescriptor[]}
export interface QueueLimits {global:number;provider:number;user:number;storage:number;leaseMs:number;maxStorageAttempts:number}
export interface StagingReceipt {key:string;checksum:string;mime:'image/png'|'image/jpeg'|'image/webp';bytes:number}
export type ImageLease=ImageJob&{batch:ImageJobBatch;leaseToken:string;leaseExpiresAt:Date};
export interface ImageJobView {id:string;ordinal:number;status:ImageJobStatus;modelAttempts:number;storageAttempts:number;errorCode:string|null;resultAssetVersionId:string|null;createdAt:string;finishedAt:string|null}
export interface ImageBatchView {id:string;schemeId:string;inputRevision:number;stale:boolean;createdAt:string;jobs:ImageJobView[]}
/** No default/live adapter: all three operations are mandatory and server-only.
 * authorize must recheck provider/configuration/capabilities AND exact source access.
 * generateToStaging calls the model once, then durably writes bytes to private local
 * staging before returning a receipt. Never return a temporary URL or inline bytes.
 * store must be idempotent by job.id + receipt and MUST NOT call an image model.
 */
export interface ImageExecutionAdapter {
 authorize(job:ImageLease):Promise<void>;
 generateToStaging(job:ImageLease):Promise<StagingReceipt>;
 store(job:ImageLease):Promise<string>;
}
