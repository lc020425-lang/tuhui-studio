export type VideoMediaState = 'not_ready' | 'available' | 'pending_archive' | 'needs_review';
export interface VideoMediaRecord {
  status: string;
  videoUrl?: string | null;
  mediaState?: VideoMediaState;
  reviewRequired?: boolean;
  acceptanceState?: string;
  error?: string | null;
}
/** Old servers may still return remote URLs. Never load them in a player,
 * preload, download, or new tab: gateway GETs can have billing side effects. */
export function isLocalVideoMediaUrl(url?: string | null): boolean {
  return typeof url === 'string' && /^\/videos\/[a-zA-Z0-9_-]+\.(mp4|webm|mov)(?:\?[^#]*)?$/i.test(url);
}
export function videoNeedsReview(video: VideoMediaRecord): boolean {
  return video.reviewRequired === true || video.mediaState === 'needs_review'
    || video.acceptanceState === 'unknown_acceptance' || Boolean(video.error?.startsWith('待核对'));
}
export function canPlayVideo(video: VideoMediaRecord): boolean {
  return video.status === 'completed' && !videoNeedsReview(video) && isLocalVideoMediaUrl(video.videoUrl)
    && (video.mediaState === undefined || video.mediaState === 'available');
}
export function videoStatusLabel(video: VideoMediaRecord): string {
  if (video.status === 'completed') return canPlayVideo(video) ? '已完成' : videoNeedsReview(video) ? '原片待核对' : '待归档';
  if (videoNeedsReview(video)) return '待核对';
  return ({ queued: '排队中', in_progress: '生成中', failed: '失败' } as Record<string, string>)[video.status] || '状态待核对';
}
export function shouldRefreshVideo(video: VideoMediaRecord): boolean {
  if (videoNeedsReview(video)) return false;
  return ['queued', 'in_progress'].includes(video.status)
    // This is a local DB-only read; the new server archives in the background.
    || (video.status === 'completed' && video.mediaState === 'pending_archive');
}
