import { imageUrlForAccess, thumbnailUrlForAccess } from '../../services/imageAccess';
import { readableProviderName } from '../../services/providerLabels';
import { videoUrlForAccess } from '../../services/videoAccess';

export interface AdminLogUserRecord {
  id: string;
  username: string;
  displayName: string | null;
}

export function presentImageGenerationLog(
  image: Record<string, unknown> & {
    id: string;
    provider: string;
    userId: string | null;
    isPublic?: boolean;
    accessToken?: string;
    imageUrl: string;
    thumbnailUrl?: string;
    user?: AdminLogUserRecord | null;
  },
  providerLabels: ReadonlyMap<string, string | null>,
) {
  // jobPayload can still hold a pending task's source image; keep log pages small and strip secrets.
  const {
    isPublic: _isPublic,
    accessToken: _accessToken,
    browserToken: _browserToken,
    jobPayload: _jobPayload,
    user,
    ...item
  } = image;
  return {
    ...item,
    kind: 'image' as const,
    providerLabel: readableProviderName(image.provider, providerLabels.get(image.provider)),
    userId: image.userId,
    username: user?.username ?? null,
    userDisplayName: user?.displayName ?? null,
    imageUrl: imageUrlForAccess(image as never),
    thumbnailUrl: thumbnailUrlForAccess(image as never),
  };
}

export function presentVideoGenerationLog(
  video: {
    id: string;
    prompt: string;
    provider: string;
    model: string;
    userId: string | null;
    status: string;
    createdAt: Date;
    completedAt: Date | null;
    videoUrl: string;
    error: string | null;
    accessToken?: string;
    user?: AdminLogUserRecord | null;
  },
  providerLabels: ReadonlyMap<string, string | null>,
) {
  return {
    id: video.id,
    prompt: video.prompt,
    provider: video.provider,
    providerLabel: readableProviderName(video.provider, providerLabels.get(video.provider)),
    model: video.model,
    userId: video.userId,
    username: video.user?.username ?? null,
    userDisplayName: video.user?.displayName ?? null,
    status: video.status,
    duration: video.completedAt
      ? Math.max(0, video.completedAt.getTime() - video.createdAt.getTime())
      : 0,
    createdAt: video.createdAt,
    kind: 'video' as const,
    videoUrl: videoUrlForAccess(video as never),
    error: video.error,
  };
}
