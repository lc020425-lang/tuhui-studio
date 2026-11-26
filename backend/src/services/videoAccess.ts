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

const SOURCE_FILENAME_PATTERN = /^[a-f0-9-]{8,64}\.(?:mp4|mov|webm|jpg|jpeg|png|webp)$/i;

export function isValidVideoSourceFilename(filename: string): boolean {
  return SOURCE_FILENAME_PATTERN.test(filename);
}

export function videoSourceAccessToken(filename: string): string {
  return createHmac('sha256', getJwtSecret())
    .update(`video-source:${filename}`)
    .digest('base64url');
}

export function videoSourceUrlForAccess(filename: string): string {
  return `/videos/sources/${encodeURIComponent(filename)}?access_token=${encodeURIComponent(videoSourceAccessToken(filename))}`;
}

export function isValidVideoSourceAccessToken(filename: string, candidate: unknown): boolean {
  if (!isValidVideoSourceFilename(filename) || typeof candidate !== 'string' || !candidate) return false;
  const expected = Buffer.from(videoSourceAccessToken(filename));
  const submitted = Buffer.from(candidate);
  return expected.length === submitted.length && timingSafeEqual(expected, submitted);
}
