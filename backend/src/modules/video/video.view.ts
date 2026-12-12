import type { GeneratedVideo } from '@prisma/client';
import { videoUrlForAccess } from '../../services/videoAccess';

function parseKeyframes(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((url): url is string => typeof url === 'string') : [];
  } catch {
    return [];
  }
}

export function serialiseVideo<T extends {
  id: string;
  userId: string;
  videoUrl: string;
  keyframeUrls: string;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}>(video: T) {
  const {
    pollOwner: _owner,
    pollLeaseUntil: _lease,
    pollEpoch: _epoch,
    requestHash: _hash,
    submissionOwner: _submissionOwner,
    submissionLeaseUntil: _submissionLeaseUntil,
    storageDir: _storageDir,
    ...safeVideo
  } = video as T & Partial<GeneratedVideo>;
  return {
    ...safeVideo,
    videoUrl: videoUrlForAccess(video),
    localArchived: video.videoUrl.startsWith('/videos/'),
    keyframeUrls: parseKeyframes(video.keyframeUrls),
  };
}
