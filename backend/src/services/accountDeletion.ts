import { prisma } from '../utils/prisma';
import { HttpError } from '../utils/httpError';
import { logger } from '../utils/logger';
import { getVideoStorage, resolveVideoStorageDirectory } from './videoStorage';

// A durable outbox in the existing key/value table avoids a schema migration. These
// internal keys are not settings and must not be exposed by GET /admin/site-config.
export const ACCOUNT_CLEANUP_PREFIX = '__account_video_cleanup:';
const TRANSFER_REQUIRED = 'Transfer all associated projects and creation schemes (owner and creator references) before deleting this user';

type CleanupManifest = {
  userId: string;
  username: string;
  retainedImages: number;
  localVideos: Array<{ videoUrl: string; storageDir: string }>;
};

function readManifest(value: string, userId: string): CleanupManifest {
  const data = JSON.parse(value) as CleanupManifest;
  if (!data || data.userId !== userId || typeof data.username !== 'string'
    || !Number.isInteger(data.retainedImages) || !Array.isArray(data.localVideos)
    || !data.localVideos.every(video => typeof video.videoUrl === 'string'
      && video.videoUrl.startsWith('/videos/') && typeof video.storageDir === 'string')) {
    throw new HttpError(503, 'User video cleanup record is invalid; administrator repair is required');
  }
  return data;
}

export async function deleteAccount(userId: string) {
  const key = `${ACCOUNT_CLEANUP_PREFIX}${userId}`;
  const manifest = await prisma.$transaction(async tx => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, username: true } });
    if (!user) {
      const pending = await tx.siteConfig.findUnique({ where: { key } });
      if (!pending) throw new HttpError(404, 'User not found');
      return readManifest(pending.value, userId);
    }

    // Check all four Restrict references, including archived projects, before any mutation.
    const references = { OR: [{ ownerId: userId }, { createdById: userId }] };
    const [projectCount, schemeCount] = await Promise.all([
      tx.productProject.count({ where: references }),
      tx.creationScheme.count({ where: references }),
    ]);
    if (projectCount || schemeCount) throw new HttpError(409, TRANSFER_REQUIRED);

    const [retainedImages, localVideos] = await Promise.all([
      tx.generatedImage.count({ where: { userId } }),
      tx.generatedVideo.findMany({
        where: { userId, videoUrl: { startsWith: '/videos/' } },
        select: { videoUrl: true, storageDir: true },
      }),
    ]);
    // Pin each actual directory before committing: a later storage-setting change
    // must not turn a cleanup retry into a successful deletion of the wrong path.
    const pinnedVideos = await Promise.all(localVideos.map(async video => ({
      videoUrl: video.videoUrl,
      storageDir: await resolveVideoStorageDirectory(video.storageDir, video.videoUrl),
    })));
    const pending: CleanupManifest = { userId, username: user.username, retainedImages, localVideos: pinnedVideos };
    // The manifest and cascading database delete either both commit or neither does.
    await tx.siteConfig.upsert({ where: { key }, create: { key, value: JSON.stringify(pending) }, update: { value: JSON.stringify(pending) } });
    await tx.user.delete({ where: { id: userId } });
    return pending;
  }, { isolationLevel: 'Serializable' }).catch(error => {
    if (error?.code === 'P2003') throw new HttpError(409, TRANSFER_REQUIRED);
    if (error?.code === 'P2025') throw new HttpError(404, 'User not found');
    if (error?.code === 'P2034') throw new HttpError(409, 'Account changed during deletion; retry the request');
    throw error;
  });

  try {
    // Only committed deletions reach storage. Keep the whole manifest on failure;
    // remove() treats missing files as success, so retries also survive restarts.
    for (const video of manifest.localVideos) {
      if (!await getVideoStorage(video.storageDir).remove(video.videoUrl)) throw new Error('Video cleanup failed');
    }
    await prisma.siteConfig.deleteMany({ where: { key } });
  } catch {
    logger.warn(`User ${userId} deleted; local video cleanup remains pending`);
    return {
      success: false as const,
      userDeleted: true,
      cleanupPending: true,
      retryable: true,
      username: manifest.username,
      retainedImages: manifest.retainedImages,
      error: 'User deleted, but local video cleanup is pending. Retry DELETE for the same user id',
    };
  }
  return { success: true as const, username: manifest.username, retainedImages: manifest.retainedImages };
}
