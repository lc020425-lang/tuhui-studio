import { prisma } from '../../utils/prisma';
import { logger } from '../../utils/logger';
import { trackMaintenanceWork } from '../../services/maintenance';
import { advanceStoredVideo, recoverInterruptedVideoGenerations } from './videoExecution.service';

const completedDownloadBackoff = new Map<string, { failures: number; nextRetryAt: number }>();
const activePollBackoff = new Map<string, { failures: number; nextRetryAt: number }>();
const MAX_BACKOFF_ENTRIES = 500;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;

function recordBackoff(
  map: Map<string, { failures: number; nextRetryAt: number }>,
  id: string,
  baseMs = BASE_BACKOFF_MS,
): void {
  const prev = map.get(id);
  const failures = (prev?.failures ?? 0) + 1;
  const delay = Math.min(MAX_BACKOFF_MS, baseMs * Math.pow(2, failures - 1));
  if (!prev && map.size >= MAX_BACKOFF_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(id, { failures, nextRetryAt: Date.now() + delay });
}

function recordRemoteMaterializeFailure(id: string): void {
  recordBackoff(completedDownloadBackoff, id);
}

export function resetVideoDownloadBackoff(): void {
  completedDownloadBackoff.clear();
  activePollBackoff.clear();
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
    } else {
      const pollState = activePollBackoff.get(row.id);
      if (pollState && now < pollState.nextRetryAt) continue;
    }
    try {
      const updated = await advanceStoredVideo(row);
      if (isRemoteCompleted) {
        if (updated.videoUrl.startsWith('/videos/')) completedDownloadBackoff.delete(row.id);
        else recordRemoteMaterializeFailure(row.id);
      } else if (['completed', 'failed'].includes(updated.status) || updated.progress !== row.progress || updated.status !== row.status) {
        activePollBackoff.delete(row.id);
      } else if (updated.updatedAt.getTime() === row.updatedAt.getTime()) {
        // Polling returned unchanged row (e.g. permanent 401/403 config error preserved for admin repair): back off.
        recordBackoff(activePollBackoff, row.id, 30_000);
      }
    } catch (error) {
      if (isRemoteCompleted) recordRemoteMaterializeFailure(row.id);
      else recordBackoff(activePollBackoff, row.id, 30_000);
      logger.warn('Video reconciliation deferred', {
        id: row.id,
        provider: row.provider,
        model: row.model,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  cursor = rows.length === 12 ? rows[rows.length - 1].id : '';
}
export function startVideoScheduler() {
  if (timer) return;
  timer = setInterval(() => {
    if (!pending)
      pending = trackMaintenanceWork(reconcileVideoPage)
        .catch(error => {
          logger.warn('Video reconciliation unavailable', {
            error: error instanceof Error ? error.message : String(error),
          });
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
