import { getAiConcurrencyStatus, type AiConcurrencyStatus } from './aiConcurrency';
import { getGenerationQueueCounts } from '../queue/generationQueue';
import { getLiveGenerationWorkerCount } from '../queue/workerHeartbeat';
import { withQueueDeadline } from '../queue/redis';
import { prisma } from '../utils/prisma';

export interface RuntimeStatus extends AiConcurrencyStatus {
  /** All users and execution modes; excludes language/vision helper calls. Null means unavailable. */
  images: { active: number; queued: number } | null;
  /** Active and queued video generation tasks across providers. */
  videos?: { active: number; queued: number } | null;
  degraded: boolean;
  redis: 'ok' | 'unavailable';
  worker: 'ok' | 'unavailable';
  workers: number;
  failure?: 'redis_unavailable' | 'worker_unavailable';
  limitScope: 'image-queue-global;other-ai-per-api-process';
  scopes: { image: 'global'; language: 'local-process-only'; video: 'local-process-only'; videoPolling: 'database-shared' };
  cost: { status: 'unknown'; amount: null; currency: null };
}

export async function getHealthStatus(): Promise<RuntimeStatus & { database: 'ok' | 'unavailable' }> {
  const [runtime, database] = await Promise.all([
    getRuntimeStatus(),
    withQueueDeadline(Promise.resolve().then(() => prisma.$queryRaw`SELECT 1`))
      .then(() => 'ok' as const, () => 'unavailable' as const),
  ]);
  return { ...runtime, database, degraded: runtime.degraded || database === 'unavailable' };
}

/**
 * /api/runtime-status keeps its original shape: active/limit/queued now combine
 * in-process AI calls (prompt helpers, vision) with queued image generations.
 */
export async function getRuntimeStatus(): Promise<RuntimeStatus> {
  const local = getAiConcurrencyStatus();
  const images = withQueueDeadline(Promise.resolve().then(() => prisma.generatedImage.groupBy({
    by: ['status'],
    where: { status: { in: ['pending', 'running'] } },
    _count: { _all: true },
  }))).then(rows => ({
    active: rows.find(row => row.status === 'running')?._count._all ?? 0,
    queued: rows.find(row => row.status === 'pending')?._count._all ?? 0,
  }), () => null);
  const videos = typeof prisma.generatedVideo?.groupBy === 'function'
    ? withQueueDeadline(Promise.resolve().then(() => prisma.generatedVideo.groupBy({
        by: ['status'],
        where: { status: { in: ['queued', 'in_progress'] } },
        _count: { _all: true },
      }))).then(rows => ({
        active: rows.find(row => row.status === 'in_progress')?._count._all ?? 0,
        queued: rows.find(row => row.status === 'queued')?._count._all ?? 0,
      }), () => null)
    : Promise.resolve(null);
  try {
    const [queue, workers, imageCounts, videoCounts] = await Promise.all([getGenerationQueueCounts(), getLiveGenerationWorkerCount(), images, videos]);
    return {
      images: imageCounts,
      videos: videoCounts,
      active: local.active + queue.active,
      limit: local.limit,
      queued: local.queued + queue.waiting,
      degraded: workers === 0,
      redis: 'ok', worker: workers > 0 ? 'ok' : 'unavailable', workers,
      ...(workers === 0 ? { failure: 'worker_unavailable' as const } : {}),
      limitScope: 'image-queue-global;other-ai-per-api-process',
      scopes: { image: 'global', language: 'local-process-only', video: 'local-process-only', videoPolling: 'database-shared' },
      cost: { status: 'unknown', amount: null, currency: null },
    };
  } catch {
    return { ...local, images: await images, videos: await videos, degraded: true, redis: 'unavailable', worker: 'unavailable', workers: 0,
      failure: 'redis_unavailable', limitScope: 'image-queue-global;other-ai-per-api-process',
      scopes: { image: 'global', language: 'local-process-only', video: 'local-process-only', videoPolling: 'database-shared' }, cost: { status: 'unknown', amount: null, currency: null } };
  }
}
