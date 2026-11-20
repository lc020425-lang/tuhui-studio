import { prisma } from '../../utils/prisma';
import { logger } from '../../utils/logger';
import { trackMaintenanceWork } from '../../services/maintenance';
import { advanceStoredVideo, recoverInterruptedVideoGenerations } from './videoExecution.service';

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
        { status: 'completed', videoUrl: { startsWith: 'http' } },
      ],
    },
    orderBy: { id: 'asc' },
    take: 12,
  });
  for (const row of rows) {
    try {
      await advanceStoredVideo(row);
    } catch {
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
