import { randomUUID } from 'node:crypto';
import type { GeneratedVideo, PrismaClient } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { getVideoStorage, getVideoUploadDirectory, videoStorageDirectoryForRecord } from './videoStorage';
import { isMaintenanceActive } from './maintenance';
import { archiveDueWhere, archiveFailure, nextArchiveAttempt, isVideoArchiveOnReviewHold, isRemoteVideoUrl,
  VideoArchiveSourceError, VIDEO_ARCHIVE_LEASE_MS, VIDEO_ARCHIVE_MAX_ATTEMPTS } from './videoArchivePolicy';
import { videoLeaseWhere } from './videoGenerationLifecycle';

interface Source { url: string; credentials: { apiKey: string; baseUrl: string } }
const defaults = { db: prisma, storage: getVideoStorage, directory: getVideoUploadDirectory, maintenance: isMaintenanceActive };
/** Only the background reconciler calls this. Reserve BOTH the lease and retry
 * budget before network I/O. Competing replicas and stale snapshots cannot each
 * download. A crash costs an attempt; it never restores an unlimited budget.
 * There is no provider.create, quota refund, status rewrite, or fallback channel. */
export async function archiveCompletedVideo(
  video: GeneratedVideo,
  source: (current: GeneratedVideo) => Promise<Source>,
  deps: { db: Pick<PrismaClient, '$transaction' | 'generatedVideo'>; storage: typeof getVideoStorage;
    directory: () => string; maintenance: () => boolean } = defaults,
): Promise<GeneratedVideo> {
  if (deps.maintenance() || isVideoArchiveOnReviewHold(video.id) || video.status !== 'completed'
    || !/^https?:\/\//i.test(video.videoUrl) || video.archiveReviewRequired
    || video.archiveAttempts >= VIDEO_ARCHIVE_MAX_ATTEMPTS) return video;
  const now = new Date(), owner = randomUUID();
  if (!Number.isInteger(video.archiveAttempts) || video.archiveAttempts < 0) throw new Error('Video archive schema is unavailable');
  const claimed = await deps.db.$transaction(async tx => {
    const changed = await tx.generatedVideo.updateMany({
      where: { id: video.id, userId: video.userId, user: { isActive: true }, videoUrl: video.videoUrl,
        // Honor every due/hold criterion and reject stale snapshots atomically.
        archiveAttempts: video.archiveAttempts, AND: [archiveDueWhere(now)] },
      data: { pollOwner: owner, pollEpoch: { increment: 1 }, pollLeaseUntil: new Date(+now + VIDEO_ARCHIVE_LEASE_MS),
        archiveAttempts: { increment: 1 }, archiveNextAttemptAt: nextArchiveAttempt(video.archiveAttempts + 1, now) },
    });
    if (!changed.count) return null;
    const current = await tx.generatedVideo.findFirst({ where: { id: video.id, pollOwner: owner } });
    if (!current) throw new Error('Claimed video disappeared'); // roll back lease and budget together
    return current;
  });
  if (!claimed) return await deps.db.generatedVideo.findUnique({ where: { id: video.id } }) || video;
  const lease = { userId: claimed.userId, pollOwner: owner, pollEpoch: claimed.pollEpoch };
  const ownedWhere = () => ({ id: claimed.id, ...videoLeaseWhere(lease), status: 'completed', videoUrl: claimed.videoUrl,
    archiveAttempts: claimed.archiveAttempts, archiveReviewRequired: false });
  let saved: { videoUrl: string } | undefined;
  let directory: string | undefined;
  try {
    directory = deps.directory();
    if (deps.maintenance() || isVideoArchiveOnReviewHold(video.id)) return claimed;
    if (!isRemoteVideoUrl(claimed.videoUrl)) throw new VideoArchiveSourceError();
    const effective = await source(claimed); // Resolve/recheck the original pin at the actual download boundary.
    if (!isRemoteVideoUrl(effective.url)) throw new VideoArchiveSourceError();
    // Do not let time spent in DB/config reads consume the download's entire lease.
    const owned = await deps.db.generatedVideo.updateMany({ where: { ...ownedWhere(), user: { isActive: true } },
      data: { pollLeaseUntil: new Date(Date.now() + VIDEO_ARCHIVE_LEASE_MS) } });
    if (!owned.count || deps.maintenance()) return claimed;
    saved = await deps.storage(directory).save(`${claimed.id}-${claimed.pollEpoch}-${owner}`, effective.url, {
      headers: { Authorization: `Bearer ${effective.credentials.apiKey}` },
      trustedOrigin: effective.credentials.baseUrl, allowPrivateHosts: true,
    });
    const result = await deps.db.generatedVideo.updateMany({
      where: { ...ownedWhere(), user: { isActive: true } },
      data: { videoUrl: saved.videoUrl, archiveSourceUrl: claimed.archiveSourceUrl ?? claimed.videoUrl, storageDir: videoStorageDirectoryForRecord(directory),
        archiveNextAttemptAt: null, archiveReviewRequired: false, archiveErrorCode: null, error: null },
    });
    if (!result.count) throw new Error('Archive ownership lost');
  } catch (error) {
    if (saved && directory) {
      // The commit may have succeeded and lost its acknowledgement. DB read
      // failure must NEVER be treated as proof that the saved output is orphaned.
      const current = await deps.db.generatedVideo.findUnique({ where: { id: claimed.id } }).catch(() => undefined);
      if (current === undefined) throw error;
      if (current?.videoUrl === saved.videoUrl) return current;
      await deps.storage(directory).remove(saved.videoUrl);
    }
    const failure = archiveFailure(error, claimed.archiveAttempts, new Date());
    await deps.db.generatedVideo.updateMany({ where: ownedWhere(), data: failure });
    // Do not log the remote URL, access token or error body.
    logger.warn('Video archive deferred', { videoId: claimed.id, attempt: claimed.archiveAttempts, code: failure.archiveErrorCode, review: failure.archiveReviewRequired });
  } finally {
    // Injection uses its own DB, not a global production connection.
    await deps.db.generatedVideo.updateMany({ where: { id: claimed.id, ...lease }, data: { pollOwner: null, pollLeaseUntil: null } });
  }
  return await deps.db.generatedVideo.findUnique({ where: { id: claimed.id } }) || claimed;
}
