import 'dotenv/config';
import { Server } from 'http';
import app from './app';
import { environment, validateEnvironment } from './config/environment';
import { getImageStorage, getUploadDirectory, setUploadDirectory } from './services/imageStorage';
import { prisma, applySqlitePragmas } from './utils/prisma';
import { logger } from './utils/logger';
import { migrateApiConfigSecrets } from './utils/apiKeyCrypto';
import { assertProductionAdminSecurity, seedAdmin } from './utils/seed';
import { cleanupStaleGenerations, recoverInterruptedGenerations, waitForActiveGenerations } from './services/generation';
import { migrateSiteConfigSecrets } from './utils/siteConfigSecret';
import { migratePrivateImageAccessTokens } from './services/imageAccess';
import { withDatabaseRetry } from './utils/databaseRetry';
import { getAiConcurrencyStatus, initializeAiConcurrencyLimit } from './services/aiConcurrency';
import { getVideoStorage, getVideoUploadDirectory, setVideoUploadDirectory } from './services/videoStorage';
import { recoverInterruptedVideoGenerations } from './routes/video';
import { applyOutboundProxyFromDatabase } from './services/outboundProxy';
import { startSampleWorkers } from './samples/runtime';
import { startMaintenanceAwareWorkers } from './updates/startup';

import { beginMaintenance, isMaintenanceActive, maintenanceStatus, trackMaintenanceWork } from './services/maintenance';

let server: Server | undefined;
let staleGenerationCleanup: ReturnType<typeof setInterval> | undefined;
let shuttingDown = false;
let sampleWorkers: Awaited<ReturnType<typeof startMaintenanceAwareWorkers>> | null = null;

async function listen(): Promise<Server> {
  return new Promise((resolve, reject) => {
    const candidate = app.listen(environment.port, environment.host, () => {
      candidate.off('error', reject);
      resolve(candidate);
    });
    candidate.once('error', reject);
  });
}

export async function bootstrap(): Promise<Server> {
  const { warnings } = validateEnvironment();
  warnings.forEach(warning => logger.warn(warning));

  let recovered = false;
  let cleaned = false;
  const recoverModels = async () => {
    await Promise.all([recoverInterruptedGenerations(), recoverInterruptedVideoGenerations()]);
    recovered = true;
  };
  const storageConfig = await withDatabaseRetry('Database startup', async () => {
    await prisma.$connect();
    await applySqlitePragmas();
    const migratedSiteConfigSecrets = await migrateSiteConfigSecrets(prisma);
    if (migratedSiteConfigSecrets > 0) {
      logger.info(`Migrated ${migratedSiteConfigSecrets} split language-model site-config value(s)`);
    }
    const migratedPrivateImageTokens = await migratePrivateImageAccessTokens(prisma);
    if (migratedPrivateImageTokens > 0) {
      logger.info(`Issued access tokens for ${migratedPrivateImageTokens} existing private image(s)`);
    }
    // Seed/security/storage checks still run under a hold; model recovery does not.
    if (!isMaintenanceActive()) await recoverModels();
    await seedAdmin();
    await assertProductionAdminSecurity();
    const [uploadDirCfg, videoUploadDirCfg] = await Promise.all([
      prisma.siteConfig.findUnique({ where: { key: 'upload_dir' } }),
      prisma.siteConfig.findUnique({ where: { key: 'video_upload_dir' } }),
    ]);
    const migratedApiConfigSecrets = await migrateApiConfigSecrets(prisma);
    if (migratedApiConfigSecrets.apiKeys > 0) {
      logger.info(`Encrypted ${migratedApiConfigSecrets.apiKeys} plaintext API key(s)`);
    }
    if (migratedApiConfigSecrets.proxyUrls > 0) {
      logger.info(`Encrypted ${migratedApiConfigSecrets.proxyUrls} plaintext Gemini proxy URL(s)`);
    }
    return {
      uploadDir: uploadDirCfg?.value || '',
      videoUploadDir: videoUploadDirCfg?.value || '',
    };
  }, {
    onRetry: ({ attempt, maxAttempts, delayMs }) => {
      logger.warn(`Database startup was temporarily unavailable; retrying in ${delayMs}ms (${attempt}/${maxAttempts})`);
    },
  });
  logger.info('Database connected');
  await initializeAiConcurrencyLimit();
  logger.info(`AI concurrency limit: ${getAiConcurrencyStatus().limit}`);
  const outboundProxy = await applyOutboundProxyFromDatabase();
  logger.info(outboundProxy ? 'Global outbound proxy enabled' : 'Global outbound proxy disabled (direct)');
  staleGenerationCleanup = setInterval(() => {
    if (isMaintenanceActive()) return;
    void trackMaintenanceWork(cleanupStaleGenerations).catch(error => logger.error('Stale generation cleanup failed', error));
  }, 15 * 60 * 1000);
  staleGenerationCleanup.unref();
  if (!isMaintenanceActive()) { await cleanupStaleGenerations(); cleaned = true; }

  // Apply the configured storage directory only after its database value is read successfully.
  if (storageConfig.uploadDir) {
    setUploadDirectory(storageConfig.uploadDir);
    logger.info(`Upload directory set from config: ${getUploadDirectory()}`);
  }
  if (storageConfig.videoUploadDir) {
    setVideoUploadDirectory(storageConfig.videoUploadDir);
    logger.info(`Video upload directory set from config: ${getVideoUploadDirectory()}`);
  }
  await getImageStorage().ensureReady();
  await getVideoStorage().ensureReady();

  sampleWorkers = await startMaintenanceAwareWorkers(async () => {
    if (!recovered) await withDatabaseRetry('Generation startup recovery', recoverModels);
    if (!cleaned) { await cleanupStaleGenerations(); cleaned = true; }
    return startSampleWorkers(prisma);
  }, () => logger.error('Deferred model startup failed; maintenance remains enabled and no automatic retry will occur'));
  server = await listen();
  logger.info(`Server listening on ${environment.host}:${environment.port}`);
  logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
  return server;
}

export async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received; shutting down`);

  beginMaintenance();
  const deadline = Date.now() + 60_000;
  while (!maintenanceStatus().drained && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!maintenanceStatus().drained) {
    logger.error('Shutdown refused: local work is active or uncertain; maintenance remains enabled');
    shuttingDown = false;
    return;
  }
  clearInterval(staleGenerationCleanup);
  await sampleWorkers?.stop();

  try {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close(error => error ? reject(error) : resolve());
      });
    }
    const completed = await waitForActiveGenerations(8_000);
    if (!completed) logger.warn('Generation shutdown grace period elapsed; remaining jobs will be recovered on startup');
    await prisma.$disconnect();
    process.exitCode = 0;
  } catch (error) {
    shuttingDown = false;
    logger.error('Graceful shutdown failed', error);
  }
}

if (require.main === module) {
  bootstrap()
    .then(() => {
      process.on('SIGTERM', () => void shutdown('SIGTERM'));
      process.on('SIGINT', () => void shutdown('SIGINT'));
    })
    .catch(async error => {
      logger.error('Failed to start server', error);
      await prisma.$disconnect().catch(() => undefined);
      process.exitCode = 1;
    });
}

export default app;
