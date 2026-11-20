import 'dotenv/config';
import type { Worker } from 'bullmq';
import { prisma } from './utils/prisma';
import { logger } from './utils/logger';
import { withDatabaseRetry } from './utils/databaseRetry';
import { validateEnvironment } from './config/environment';
import { getImageStorage, setUploadDirectory } from './services/imageStorage';
import { configureSharpMemoryBounds } from './services/mediaRetention';
import { loadConfiguredAiConcurrencyLimit } from './services/aiConcurrency';
import { applyOutboundProxyFromDatabase, subscribeOutboundProxy } from './services/outboundProxy';
import {
  closeGenerationQueue, GENERATION_QUEUE_NAME,
  setGenerationGlobalConcurrency, waitForGenerationQueueReady, type GenerationJobData,
} from './queue/generationQueue';
import { createGenerationWorker, drainGenerationWorker } from './queue/generationWorker';
import { reconcileAsLeader } from './queue/reconciliationLeader';
import { subscribeGenerationConcurrency } from './queue/concurrencyChannel';
import { startWorkerHeartbeat } from './queue/workerHeartbeat';
import { withQueueDeadline } from './queue/redis';

export const WORKER_REFRESH_INTERVAL_MS = 15_000;
let worker: Worker<GenerationJobData> | undefined;
let cleanups: Array<() => Promise<void>> = [];
let refreshTimer: NodeJS.Timeout | undefined;
let repairing: Promise<void> | undefined;
let refreshing: Promise<void> | undefined;
let shutdownPromise: Promise<void> | undefined;
let stopping = false;

export async function bootstrapWorker(): Promise<Worker<GenerationJobData>> {
  stopping = false;
  shutdownPromise = undefined;
  try {
    const { warnings } = validateEnvironment();
    warnings.forEach(warning => logger.warn(warning));
    configureSharpMemoryBounds();
    const uploadDir = await withDatabaseRetry('Worker database startup', async () => {
      await prisma.$connect();
      const config = await prisma.siteConfig.findUnique({ where: { key: 'upload_dir' } });
      return config?.value || '';
    });
    if (uploadDir) setUploadDirectory(uploadDir);
    await getImageStorage().ensureReady();
    await applyOutboundProxyFromDatabase();
    const concurrency = await loadConfiguredAiConcurrencyLimit();
    await waitForGenerationQueueReady();
    await setGenerationGlobalConcurrency(concurrency);
    const current = createGenerationWorker(concurrency, {
      autorun: false,
      // Even if pubsub was missed, each new provider attempt uses current proxy settings.
      beforeAttempt: applyOutboundProxyFromDatabase,
    });
    worker = current;
    await withQueueDeadline(current.waitUntilReady(), 15_000);

    let controlHealthy = true;
    let lastRefreshAt = Date.now();
    const refresh = (): Promise<void> => {
      if (stopping) return Promise.resolve();
      if (refreshing) return refreshing;
      refreshing = (async () => {
        const limit = await loadConfiguredAiConcurrencyLimit();
        await applyOutboundProxyFromDatabase();
        if (stopping) return;
        await setGenerationGlobalConcurrency(limit);
        if (stopping) return;
        current.concurrency = limit;

        controlHealthy = true;
        lastRefreshAt = Date.now();
      })().catch(() => {
        controlHealthy = false;
        logger.warn('Worker configuration/reconciliation unavailable; periodic refresh will retry');
      }).finally(() => { refreshing = undefined; });
      return refreshing;
    };
    cleanups.push(await subscribeGenerationConcurrency(() => { void refresh(); }));
    cleanups.push(await subscribeOutboundProxy(() => { void refresh(); }));
    await refresh();
    if (!controlHealthy) throw new Error('Worker startup reconciliation unavailable');

    void current.run().catch(() => {
      controlHealthy = false;
      logger.error('Generation worker processing loop stopped');
    });
    let consumerProbe: Promise<unknown> | undefined;
    cleanups.push(await startWorkerHeartbeat(async () => {
      const backend = current.getBackend();
      if (stopping || !controlHealthy || !current.isRunning() || current.isPaused()
        || Date.now() - lastRefreshAt > 3 * WORKER_REFRESH_INTERVAL_MS
        || backend.connection.status !== 'ready' || backend.blockingConnection?.status !== 'ready') {
        throw new Error('Worker is not ready');
      }
      const client = await backend.client;
      const blockingClient = await backend.blockingClient;
      if (client.status !== 'ready' || blockingClient?.status !== 'ready') throw new Error('Worker Redis is unavailable');
      // A separate healthy control socket must not mask a hung consumer socket.
      // Reuse a pending probe instead of accumulating commands during reconnect.
      consumerProbe ??= client.hget(current.toKey('meta'), 'concurrency')
        .finally(() => { consumerProbe = undefined; });
      await consumerProbe;
    }));
    const repair = () => { if (!repairing && !stopping) repairing = reconcileAsLeader(() => stopping).catch(() => { logger.warn('Image queue reconciliation deferred'); }).finally(()=>{repairing=undefined;}); };
    repair();
    refreshTimer = setInterval(() => { void refresh(); repair(); }, WORKER_REFRESH_INTERVAL_MS);
    refreshTimer.unref();
    logger.info(`Generation worker listening on "${GENERATION_QUEUE_NAME}" (image queue global limit=${concurrency})`);
    return current;
  } catch (error) {
    await shutdownWorker('bootstrap failure', 0);
    throw error;
  }
}

export function shutdownWorker(signal: string, drainTimeoutMs = 20_000): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  stopping = true;
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = undefined;
  const current = worker;
  worker = undefined;
  const ownedCleanups = cleanups;
  cleanups = [];
  shutdownPromise = (async () => {
    logger.info(`${signal} received; stopping generation worker`);
    try {
      // Stop acquisition immediately, while heartbeat/subscription cleanup runs
      // concurrently with drain. Cleanup failures never skip DB/queue teardown.
      const draining = current ? drainGenerationWorker(current, drainTimeoutMs) : Promise.resolve(true);
      await Promise.allSettled(ownedCleanups.map(cleanup => withQueueDeadline(cleanup(), 5_000)));
      if (!await draining) {
        logger.warn('Worker drain deadline exceeded; unacknowledged jobs remain recoverable by BullMQ');
      }
      if (repairing) await withQueueDeadline(repairing, 5_000).catch(() => undefined);
      if (refreshing) await withQueueDeadline(refreshing).catch(() => undefined);
    } finally {
      await Promise.allSettled([closeGenerationQueue(), withQueueDeadline(prisma.$disconnect())]);
    }
  })();
  return shutdownPromise;
}

if (require.main === module) {
  const startup = bootstrapWorker();
  const stop = (signal: string) => {
    // A hanging upstream promise must not keep a forced-closed worker alive.
    // Exported lifecycle functions never exit, so the API remains testable.
    const deadline = setTimeout(() => process.exit(1), 30_000);
    void startup.catch(() => undefined).then(() => shutdownWorker(signal)).then(() => {
      clearTimeout(deadline);
      process.exit(0);
    });
  };
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
  void startup.catch(() => {
    logger.error('Failed to start generation worker; check database, queue and worker configuration');
    process.exit(1);
  });
}
