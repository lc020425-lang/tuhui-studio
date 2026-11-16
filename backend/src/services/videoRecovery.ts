import type { GeneratedVideo, Prisma } from '@prisma/client';
import { archiveDueWhere, isVideoArchiveOnReviewHold } from './videoArchivePolicy';
import { videoReviewIds, isVideoOnReviewHold } from './videoReviewHold';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { isMaintenanceActive, trackMaintenanceWork } from './maintenance';

export const VIDEO_POLL_INTERVAL_MS = 30_000;
export const VIDEO_REVIEW_INTERVAL_MS = 30 * 60_000;
export function recoveryWhere(now = new Date()): Prisma.GeneratedVideoWhereInput {
  return {
    user: { isActive: true },
    ...(videoReviewIds.length ? {id: {notIn: videoReviewIds}} : {}),
    OR: [
      { status: { in: ['queued', 'in_progress'] },
        AND: [
          { OR: [{ remoteTaskId: { not: '' } }, { remoteVideoId: { not: '' } }] },
          { OR: [
            { error: null, updatedAt: { lte: new Date(+now - VIDEO_POLL_INTERVAL_MS) } },
            { error: '', updatedAt: { lte: new Date(+now - VIDEO_POLL_INTERVAL_MS) } },
            { error: { not: '' }, updatedAt: { lte: new Date(+now - VIDEO_REVIEW_INTERVAL_MS) } },
          ] },
        ],
      },
      // A fresh completion can archive next sweep; retries use their own durable
      // next-attempt time, not updatedAt (which changes on lease release).
      archiveDueWhere(now),
    ],
  };
}
/** One non-overlapping bounded sweep. The action uses the existing DB lease, so
 * foreground polling and multiple API replicas cannot persist competing results.
 * This function must NEVER invoke provider.create or release a quota slot. */
export async function reconcileVideoBatch(
  reconcile: (video: GeneratedVideo) => Promise<unknown>,
  deps = { db: prisma, maintenance: isMaintenanceActive },
): Promise<number> {
  if (deps.maintenance()) return 0;
  const videos = await deps.db.generatedVideo.findMany({ where: recoveryWhere(), orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }], take: 20 });
  let attempted = 0;
  for (const video of videos) {
    if (deps.maintenance()) break;
    if (isVideoOnReviewHold(video.id) || (video.status === 'completed' && isVideoArchiveOnReviewHold(video.id))) continue;
    try { await reconcile(video); }
    catch { logger.warn(`Video recovery query unavailable: ${video.id}`); }
    attempted++;
  }
  return attempted;
}
export function startVideoRecovery(reconcile: (video: GeneratedVideo) => Promise<unknown>): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      if (!stopped && !isMaintenanceActive()) {
        await trackMaintenanceWork(() => reconcileVideoBatch(reconcile, {
          db: prisma, maintenance: () => stopped || isMaintenanceActive(),
        }));
      }
    } catch { logger.warn('Video recovery sweep failed; will retry'); }
    finally { if (!stopped) { timer = setTimeout(tick, VIDEO_POLL_INTERVAL_MS); timer.unref(); } }
  };
  timer = setTimeout(tick, VIDEO_POLL_INTERVAL_MS); timer.unref();
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}
