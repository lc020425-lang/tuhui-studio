import { createHmac, timingSafeEqual } from 'crypto';
import { getJwtSecret } from '../config/environment';

export interface VideoAccessRecord {
  id: string;
  userId: string;
  videoUrl: string;
}

function accessTokenFor(record: Pick<VideoAccessRecord, 'id' | 'userId'>): string {
  return createHmac('sha256', getJwtSecret())
    .update(`video:${record.id}:${record.userId}`)
    .digest('base64url');
}

export function videoUrlForAccess(record: VideoAccessRecord): string {
  if (!record.videoUrl.startsWith('/videos/')) return record.videoUrl;
  const separator = record.videoUrl.includes('?') ? '&' : '?';
  return `${record.videoUrl}${separator}access_token=${encodeURIComponent(accessTokenFor(record))}`;
}

export function isValidVideoAccessToken(
  record: Pick<VideoAccessRecord, 'id' | 'userId'>,
  candidate: unknown,
): boolean {
  if (typeof candidate !== 'string' || !candidate) return false;
  const expected = Buffer.from(accessTokenFor(record));
  const submitted = Buffer.from(candidate);
  return expected.length === submitted.length && timingSafeEqual(expected, submitted);
}
