import { prisma } from '../../utils/prisma';
import { logger } from '../../utils/logger';
import { trackMaintenanceWork } from '../../services/maintenance';
import { advanceStoredVideo, recoverInterruptedVideoGenerations } from './videoExecution.service';

const completedDownloadBackoff = new Map<string, { failures: number; nextRetryAt: number }>();
const MAX_BACKOFF_ENTRIES = 500;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;

function recordRemoteMaterializeFailure(id: string): void {
  const prev = completedDownloadBackoff.get(id);
  const failures = (prev?.failures ?? 0) + 1;
  const delay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, failures - 1));
  if (!prev && completedDownloadBackoff.size >= MAX_BACKOFF_ENTRIES) {
    const oldest = completedDownloadBackoff.keys().next().value;
    if (oldest !== undefined) completedDownloadBackoff.delete(oldest);
  }
  completedDownloadBackoff.set(id, { failures, nextRetryAt: Date.now() + delay });
}

export function resetVideoDownloadBackoff(): void {
  completedDownloadBackoff.clear();
}

let timer: NodeJS.Timeout | undefined;
let pending: Promise<void> | undefined;
let cursor = '';
export async function reconcileVideoPage() {
  await recoverInterruptedVideoGenerations();
  const rows = await prisma.generatedVideo.findMany({
    where: {
      ...(cursor ? { id: { gt: cursor } } : {}),
      OR: [
        {
          status: { in: ['queued', 'in_progress'] },
          OR: [{ remoteTaskId: { not: '' } }, { remoteVideoId: { not: '' } }],
        },
        {
          status: 'queued',
          acceptanceState: 'not_submitted',
          createdAt: { lt: new Date(Date.now() - 30_000) },
        },
        {
          status: 'completed',
          videoUrl: { startsWith: 'http' },
          user: { isActive: true },
        },
      ],
    },
    orderBy: { id: 'asc' },
    take: 12,
  });
  const now = Date.now();
  for (const row of rows) {
    const isRemoteCompleted = row.status === 'completed' && row.videoUrl.startsWith('http');
    if (isRemoteCompleted) {
      const state = completedDownloadBackoff.get(row.id);
      if (state && now < state.nextRetryAt) continue;
    }
    try {
      const updated = await advanceStoredVideo(row);
      if (isRemoteCompleted) {
        if (updated.videoUrl.startsWith('/videos/')) completedDownloadBackoff.delete(row.id);
        else recordRemoteMaterializeFailure(row.id);
      }
    } catch {
      if (isRemoteCompleted) recordRemoteMaterializeFailure(row.id);
      logger.warn('Video reconciliation deferred', { id: row.id });
    }
  }
  cursor = rows.length === 12 ? rows[rows.length - 1].id : '';
}
export function startVideoScheduler() {
  if (timer) return;
  timer = setInterval(() => {
    if (!pending)
      pending = trackMaintenanceWork(reconcileVideoPage)
        .catch(() => {
          logger.warn('Video reconciliation unavailable');
        })
        .finally(() => {
          pending = undefined;
        });
  }, 12_000);
  timer.unref();
}
export function stopVideoScheduler() {
  if (timer) clearInterval(timer);
  timer = undefined;
  // In-flight reconciliation is already counted by trackMaintenanceWork during drain.
}
