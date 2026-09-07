import type { PrismaClient } from '@prisma/client';
import { maintenanceStatus } from '../services/maintenance';
import { currentBuildInfo } from './buildInfo';
import { getUploadDirectory } from '../services/imageStorage';
import { getVideoUploadDirectory } from '../services/videoStorage';
import { releaseStorageSafe } from './storage';

/** One SQLite read snapshot, all required tables. Missing tables/columns are hard failures.
 * Only never-started, unleased persistent image jobs are resumable queued work. Legacy
 * video 'queued' may already mean an accepted remote request and therefore blocks.
 */
export async function internalUpdateStatus(db: PrismaClient) {
  const [counts] = await db.$queryRaw<Array<{ blockingJobs: bigint; queuedJobs: bigint; uncertainJobs: bigint }>>`
    SELECT
      (SELECT COUNT(*) FROM ImageJob WHERE holdsModelSlot <> 0 OR leaseToken IS NOT NULL
        OR status NOT IN ('queued', 'succeeded', 'failed') OR (status = 'queued' AND modelAttempts <> 0))
      + (SELECT COUNT(*) FROM GeneratedImage WHERE status NOT IN ('completed', 'failed'))
      + (SELECT COUNT(*) FROM GeneratedVideo WHERE status NOT IN ('completed', 'failed'))
      + (SELECT COUNT(*) FROM CreationPlanningRun WHERE status NOT IN ('succeeded', 'failed')) AS blockingJobs,
      (SELECT COUNT(*) FROM ImageJob WHERE status = 'queued' AND holdsModelSlot = 0 AND leaseToken IS NULL AND modelAttempts = 0) AS queuedJobs,
      (SELECT COUNT(*) FROM ImageJob WHERE status = 'interrupted'
        OR (holdsModelSlot <> 0 AND status NOT IN ('generating', 'saving'))
        OR status NOT IN ('queued', 'generating', 'saving', 'succeeded', 'failed', 'interrupted'))
      + (SELECT COUNT(*) FROM CreationPlanningRun WHERE status NOT IN ('running', 'succeeded', 'failed')) AS uncertainJobs
  `;
  if (!counts) throw new Error('Required job counts unavailable');
  const asCount = (value: bigint) => {
    const result = Number(value);
    if (!Number.isSafeInteger(result) || result < 0) throw new Error('Invalid job count');
    return result;
  };
  const blockingJobs = asCount(counts.blockingJobs), queuedJobs = asCount(counts.queuedJobs), uncertainJobs = asCount(counts.uncertainJobs);
  const storageSafe = await releaseStorageSafe(db, {
    databaseUrl: process.env.DATABASE_URL, imageDirectory: getUploadDirectory(), videoDirectory: getVideoUploadDirectory(),
  });
  const local = maintenanceStatus();
  return {
    current: currentBuildInfo(),
    maintenance: { ...local, uncertain: local.uncertain || uncertainJobs > 0, drained: local.drained && blockingJobs === 0, uncertainJobs },
    blockingJobs, queuedJobs, storageSafe,
  };
}
