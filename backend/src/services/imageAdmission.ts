import type { Prisma } from '@prisma/client';
import { HttpError } from '../utils/httpError';

export interface ImageAdmissionLimits { global: number; perUser: number; maxPayloadBytes: number }
function configuredInteger(name: string, fallback: number, maximum: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > maximum) throw new Error(`Invalid ${name}`);
  return value;
}
export function imageAdmissionLimits(): ImageAdmissionLimits | null {
  // Explicit rollout switch until all admission paths and deployments are verified.
  if (process.env.IMAGE_ADMISSION_LIMITS !== 'true') return null;
  return {
    global: configuredInteger('IMAGE_MAX_INFLIGHT', 200, 5000),
    perUser: configuredInteger('IMAGE_MAX_USER_INFLIGHT', 20, 1000),
    maxPayloadBytes: configuredInteger('IMAGE_MAX_TASK_BYTES', 24 * 1024 * 1024, 32 * 1024 * 1024),
  };
}
export function assertImagePayloadBound(serialized: string, limits: ImageAdmissionLimits): void {
  if (Buffer.byteLength(serialized, 'utf8') > limits.maxPayloadBytes) {
    throw new HttpError(413, '任务输入过大，请减少参考图大小后重试');
  }
}
/** MUST run in the same SERIALIZABLE transaction that reserves daily quota and
 * inserts GeneratedImage. Predicate reads participate in SSI: parallel creators
 * cannot all observe the last free slot and commit. A serialization failure is
 * retried by withGenerationQuotaTransaction, never silently bypassed.
 * needs_review also occupies capacity: uncertain paid work must not free a slot
 * just because automatic retries stopped. Do not use Redis counts as authority.
 */
export async function assertImageAdmission(
  tx: Pick<Prisma.TransactionClient, 'generatedImage'>,
  userId: string,
  limits: ImageAdmissionLimits,
): Promise<void> {
  const status = { in: ['pending', 'running', 'needs_review'] };
  // Bound returned rows instead of loading source images/jobPayload or scanning
  // all task records into application memory. Existing status/user indexes apply.
  const [global, own] = await Promise.all([
    tx.generatedImage.findMany({ where: { status }, select: { id: true }, take: limits.global }),
    tx.generatedImage.findMany({ where: { status, userId }, select: { id: true }, take: limits.perUser }),
  ]);
  if (global.length >= limits.global) throw new HttpError(503, '生图队列已满，请等待现有任务结束后重试');
  if (own.length >= limits.perUser) throw new HttpError(429, '你的未完成生图任务已达上限，请等待完成或处理待核对任务');
}
