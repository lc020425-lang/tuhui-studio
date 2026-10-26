import { getBuildInfo } from './buildInfo';
import { maintenanceStatus } from './maintenance';
import { getHealthStatus } from './runtimeStatus';
import { getGenerationQueueCounts } from '../queue/generationQueue';
import { withQueueDeadline } from '../queue/redis';
import { prisma } from '../utils/prisma';
import { isUpdateStorageSafe } from './updateStorage';

/** Conservative persisted-work inventory supplements the explicitly local request drain. */
export async function getUpdateReadiness() {
  const [health, queue, storageSafe, counts] = await Promise.all([
    getHealthStatus(), getGenerationQueueCounts(),
    isUpdateStorageSafe(),
    withQueueDeadline(Promise.all([
      prisma.generatedImage.count({ where: { status: { notIn: ['completed', 'failed'] } } }),
      prisma.generatedVideo.count({ where: { status: { notIn: ['completed', 'failed'] } } }),
      prisma.agentChatMessage.count({ where: { status: { notIn: ['completed', 'failed', 'cancelled'] } } }),
      // This is a display cache; linked GeneratedImage is authoritative and counted above.
      prisma.agentChatImage.count({ where: { generationId: null, status: { notIn: ['completed', 'failed'] } } }),
      prisma.creativeRun.count({ where: { status: { notIn: ['completed', 'partial', 'failed', 'cancelled'] } } }),
      prisma.creativeTask.count({ where: { status: { notIn: ['completed', 'partial', 'failed', 'cancelled'] } } }),
      prisma.agentRun.count({ where: { status: { notIn: ['completed', 'partial', 'failed', 'cancelled'] } } }),
      prisma.agentShot.count({ where: { status: { notIn: ['completed', 'failed', 'cancelled'] } } }),
      prisma.imageChatTurn.count({ where: { status: { notIn: ['completed', 'failed'] } } }),
    ]), 5_000),
  ]);
  const current = getBuildInfo(); const maintenance = maintenanceStatus();
  const blockingJobs = counts.reduce((sum, count) => sum + count, 0);
  return { current, maintenance, blockingJobs, queuedJobs: queue.active + queue.waiting,
    work: { images: counts[0], videos: counts[1], agentMessages: counts[2], agentImages: counts[3],
      creativeRuns: counts[4], creativeTasks: counts[5], legacyRuns: counts[6], legacyShots: counts[7], imageChat: counts[8] },
    storageSafe: process.env.UPDATE_MAINTENANCE_FILE === '/run/tuhui-update/maintenance.lock'
      && current.migrations.length > 0 && storageSafe,
    ready: !health.degraded && health.database === 'ok' && counts.every(Number.isSafeInteger),
  };
}
