import { createHmac } from 'crypto';
import { issueMediaToken, verifyMediaToken } from './mediaSignature';
import { getJwtSecret } from '../config/environment';
import { isLocalVideoUrl, isVideoArchiveOnReviewHold } from './videoArchivePolicy';

export interface VideoAccessRecord {
  id: string;
  userId: string;
  videoUrl: string;
  archiveReviewRequired?: boolean;
}

function accessTokenFor(record: Pick<VideoAccessRecord, 'id' | 'userId'>): string {
  return createHmac('sha256', getJwtSecret())
    .update(`video:${record.id}:${record.userId}`)
    .digest('base64url');
}

export function videoUrlForAccess(record: VideoAccessRecord): string {
  // Upstream URLs can be expired, credential-bearing, or trigger deferred
  // billing. Only our signed local media may be sent to a browser.
  if (!isLocalVideoUrl(record.videoUrl) || record.archiveReviewRequired || isVideoArchiveOnReviewHold(record.id)) return '';
  const separator = record.videoUrl.includes('?') ? '&' : '?';
  return `${record.videoUrl}${separator}access_token=${encodeURIComponent(issueMediaToken(`video:${record.id}:${record.userId}`, accessTokenFor(record)))}`;
}

export function isValidVideoAccessToken(
  record: Pick<VideoAccessRecord, 'id' | 'userId'>,
  candidate: unknown,
): boolean {
  return verifyMediaToken(`video:${record.id}:${record.userId}`, candidate, accessTokenFor(record));
}
