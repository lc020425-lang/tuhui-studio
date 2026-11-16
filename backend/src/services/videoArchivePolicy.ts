import type { Prisma } from '@prisma/client';
import { isVideoOnReviewHold, videoReviewIds } from './videoReviewHold';

// Operator hold for known lost historical assets. Keep original DB rows intact.
export const videoArchiveReviewIds = (process.env.VIDEO_ARCHIVE_MANUAL_REVIEW_IDS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
for (const id of videoArchiveReviewIds) if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) throw Error('Invalid VIDEO_ARCHIVE_MANUAL_REVIEW_IDS');
export const videoArchiveExcludedIds = [...new Set([...videoReviewIds, ...videoArchiveReviewIds])];
export function isVideoArchiveOnReviewHold(id: string): boolean { return videoArchiveExcludedIds.includes(id.toLowerCase()); }

export const VIDEO_ARCHIVE_MAX_ATTEMPTS = 5;
export const VIDEO_ARCHIVE_RETRY_MS = 30 * 60_000;
export const VIDEO_ARCHIVE_LEASE_MS = 180_000;

export class VideoDownloadHttpError extends Error {
  constructor(readonly statusCode: number) { super(`Remote video request failed with HTTP ${statusCode}`); }
}
export class VideoArchiveConfigurationError extends Error {
  constructor() { super('Original video channel is unavailable'); }
}
export class VideoArchiveSourceError extends Error {
  constructor(message = 'No valid original video asset URL') { super(message); }
}

export type VideoMediaState = 'not_ready' | 'available' | 'pending_archive' | 'needs_review';
export interface VideoArchiveRecord {
  id: string;
  status: string;
  videoUrl: string;
  archiveAttempts?: number;
  archiveNextAttemptAt?: Date | null;
  pollLeaseUntil?: Date | null;
  archiveReviewRequired?: boolean;
  archiveErrorCode?: string | null;
  acceptanceState?: string;
  error?: string | null;
}
export function isLocalVideoUrl(value: string): boolean {
  // Accept only a same-site media path, never a remote or protocol-relative URL.
  return /^\/videos\/[a-zA-Z0-9_-]+\.(mp4|webm|mov)(?:\?[^#]*)?$/i.test(value);
}
// Preserve a provider's original locator privately, but never mistake a
// relative provider URL (even /videos/...) for an archived local file.
export function remoteArchiveLocation(raw: string, baseUrl: string): string | null {
  if (isRemoteVideoUrl(raw)) return raw;
  if (!raw || raw.trim() !== raw || /^[a-z][a-z\d+.-]*:|^\/\/|\\|[\x00-\x1F]/i.test(raw)) return null;
  try {
    const base = new URL(baseUrl.replace(/\/+$/, '') + '/');
    const relative = new URL(raw, base);
    return relative.origin === base.origin && isRemoteVideoUrl(relative.href) ? relative.href : null;
  } catch { return null; }
}
export function isRemoteVideoUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false;
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; }
  catch { return false; }
}
export function videoMediaState(row: VideoArchiveRecord): VideoMediaState {
  if (isVideoOnReviewHold(row.id)) return 'needs_review';
  if (row.status !== 'completed') return 'not_ready';
  if (isVideoArchiveOnReviewHold(row.id) || row.archiveReviewRequired) return 'needs_review';
  if (isLocalVideoUrl(row.videoUrl)) return 'available';
  if (!isRemoteVideoUrl(row.videoUrl)) return 'needs_review';
  return row.archiveAttempts !== undefined && row.archiveAttempts >= VIDEO_ARCHIVE_MAX_ATTEMPTS
    && !(row.pollLeaseUntil && +row.pollLeaseUntil > Date.now()) ? 'needs_review' : 'pending_archive';
}
export function videoNeedsReview(row: VideoArchiveRecord): boolean {
  return videoMediaState(row) === 'needs_review' || row.acceptanceState === 'unknown_acceptance'
    || Boolean(row.error?.startsWith('待核对'));
}
export function videoArchiveNotice(row: VideoArchiveRecord): string | null {
  if (row.status !== 'completed' || videoMediaState(row) === 'available') return null;
  return videoMediaState(row) === 'needs_review'
    ? '待核对：历史记录显示生成完成，但原视频尚未归档；已停止自动下载，不会重新生成或自动退款，请联系管理员核对原文件'
    : '记录显示生成完成，视频文件尚未归档；暂不能播放或下载，请稍后刷新原任务，不要重新生成';
}
export function archiveDueWhere(now: Date): Prisma.GeneratedVideoWhereInput {
  return { status: 'completed', archiveReviewRequired: false,
    ...(videoArchiveExcludedIds.length ? { id: { notIn: videoArchiveExcludedIds } } : {}),
    archiveAttempts: { lt: VIDEO_ARCHIVE_MAX_ATTEMPTS },
    AND: [
      { OR: ['http://', 'https://'].map(prefix => ({ videoUrl: { startsWith: prefix, mode: 'insensitive' as const } })) },
      { OR: [{ archiveNextAttemptAt: null }, { archiveNextAttemptAt: { lte: now } }] },
      { OR: [{ pollLeaseUntil: null }, { pollLeaseUntil: { lte: now } }] },
    ],
  };
}
export function nextArchiveAttempt(attempt: number, now: Date): Date | null {
  return attempt >= VIDEO_ARCHIVE_MAX_ATTEMPTS ? null
    : new Date(+now + Math.min(6 * 3600_000, VIDEO_ARCHIVE_RETRY_MS * 2 ** Math.max(0, attempt - 1)));
}
export function archiveFailure(error: unknown, attempt: number, now: Date) {
  const status = error instanceof VideoDownloadHttpError ? error.statusCode : undefined;
  // An HTTP failure is not a generation/billing outcome. Missing/forbidden media
  // needs evidence, not blind auth fallback, an unbounded retry loop or a refund.
  const permanent = error instanceof VideoArchiveConfigurationError || error instanceof VideoArchiveSourceError
    || (status !== undefined && status >= 400 && status < 500 && ![408, 429].includes(status));
  const review = permanent || attempt >= VIDEO_ARCHIVE_MAX_ATTEMPTS;
  const code = error instanceof VideoArchiveConfigurationError ? 'CHANNEL_UNAVAILABLE'
    : error instanceof VideoArchiveSourceError ? 'INVALID_SOURCE'
    : status ? `HTTP_${status}` : 'ARCHIVE_IO';
  return { archiveReviewRequired: review, archiveErrorCode: code,
    archiveNextAttemptAt: review ? null : nextArchiveAttempt(attempt, now),
    error: review ? '待核对：原视频归档不可用，已停止自动下载；不重新生成、不自动退款'
      : '视频文件暂未归档，后台将限次重试；请勿重新生成',
  };
}
