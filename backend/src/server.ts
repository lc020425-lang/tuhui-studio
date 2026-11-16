import { startAgentEvents, stopAgentEvents } from './services/agent/events';
import { closeAgentStreams } from './services/agent/sse';
import { interruptAgentRuns, reconcileAgentTurns, startAgentRecovery, stopAgentRecovery } from './services/agent/runtime';
import 'dotenv/config';
import { Server } from 'http';
import app from './app';
import { environment, validateEnvironment } from './config/environment';
import { getImageStorage, getUploadDirectory, setUploadDirectory } from './services/imageStorage';
import { prisma } from './utils/prisma';
import { logger } from './utils/logger';
import { migrateApiConfigSecrets } from './utils/apiKeyCrypto';
import { assertProductionAdminSecurity, seedAdmin } from './utils/seed';
import { migrateSiteConfigSecrets } from './utils/siteConfigSecret';
import { migratePrivateImageAccessTokens } from './services/imageAccess';
import { withDatabaseRetry } from './utils/databaseRetry';
import { getAiConcurrencyStatus, initializeAiConcurrencyLimit } from './services/aiConcurrency';
import { getVideoStorage, getVideoUploadDirectory, setVideoUploadDirectory } from './services/videoStorage';
import { recoverInterruptedVideoGenerations, reconcileExistingVideo } from './routes/video';
import { validateMediaSigningConfiguration } from './services/mediaSignature';
import { assertVideoPinningReady } from './services/videoChannelPin';
import { assertPaidProtectionReady } from './services/paidImageRuntime';
import { startVideoRecovery } from './services/videoRecovery';
import { ensureAgentSkillsSeeded } from './services/agentSkills';
import { applyOutboundProxyFromDatabase } from './services/outboundProxy';
import { closeGenerationQueue, waitForGenerationQueueReady } from './queue/generationQueue';
import { withQueueDeadline } from './queue/redis';

import { beginMaintenance, maintenanceStatus } from './services/maintenance';

let server: Server | undefined;
let shuttingDown = false;
let stopVideoRecovery: (() => void) | undefined;

async function listen(): Promise<Server> {
  return new Promise((resolve, reject) => {
    const candidate = app.listen(environment.port, environment.host, () => {
      candidate.off('error', reject);
      resolve(candidate);
    });
    candidate.once('error', reject);
  });
}

async function startServer(): Promise<Server> {
  const { warnings } = validateEnvironment();
  validateMediaSigningConfiguration();
  warnings.forEach(warning => logger.warn(warning));

  const storageConfig = await withDatabaseRetry('Database startup', async () => {
    await prisma.$connect();
    // Archive fields are used regardless of the pinning flag. Refuse to start
    // with a partially migrated DB rather than fail on the first history read.
    await prisma.$queryRaw`SELECT "archiveSourceUrl", "archiveAttempts", "archiveNextAttemptAt", "archiveReviewRequired", "archiveErrorCode" FROM "GeneratedVideo" LIMIT 0`;
    await assertVideoPinningReady();
    await assertPaidProtectionReady();
    const migratedSiteConfigSecrets = await migrateSiteConfigSecrets(prisma);
    if (migratedSiteConfigSecrets > 0) {
      logger.info(`Migrated ${migratedSiteConfigSecrets} split language-model site-config value(s)`);
    }
    const migratedPrivateImageTokens = await migratePrivateImageAccessTokens(prisma);
    if (migratedPrivateImageTokens > 0) {
      logger.info(`Issued access tokens for ${migratedPrivateImageTokens} existing protected image(s)`);
    }
    await recoverInterruptedVideoGenerations();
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
  await waitForGenerationQueueReady();
  logger.info('Generation queue connected');
  await startAgentEvents().catch(() => logger.warn('agent_events_unavailable_database_fallback'));
  await reconcileAgentTurns();
  startAgentRecovery();
  await initializeAiConcurrencyLimit();
  logger.info(`AI concurrency limit: ${getAiConcurrencyStatus().limit}`);
  await ensureAgentSkillsSeeded().catch(error => logger.warn(`Agent skill seeding failed; it will retry on first use: ${String(error)}`));
  const outboundProxy = await applyOutboundProxyFromDatabase();
  logger.info(outboundProxy ? 'Global outbound proxy enabled' : 'Global outbound proxy disabled (direct)');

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

  server = await listen();
  stopVideoRecovery = startVideoRecovery(reconcileExistingVideo);
  logger.info(`Server listening on ${environment.host}:${environment.port}`);
  logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
  return server;
}

export async function bootstrap(): Promise<Server> {
  try { return await startServer(); }
  catch (error) {
    await Promise.allSettled([closeGenerationQueue(), stopAgentEvents(), withQueueDeadline(prisma.$disconnect())]);
    throw error;
  }
}

export async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received; shutting down`);

  beginMaintenance();
  stopVideoRecovery?.();
  stopAgentRecovery();
  closeAgentStreams();
  interruptAgentRuns();
  await stopAgentEvents();
  const deadline = Date.now() + 60_000;
  while (!maintenanceStatus().drained && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!maintenanceStatus().drained) {
    logger.error('Shutdown refused: local work is active or uncertain; maintenance remains enabled');
    shuttingDown = false;
    return;
  }

  try {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close(error => error ? reject(error) : resolve());
      });
    }
    await Promise.allSettled([closeGenerationQueue(), withQueueDeadline(prisma.$disconnect())]);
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
    .catch((error: unknown) => {
      // Keep the root cause: a generic message makes a failed release undiagnosable.
      logger.error('Failed to start server; check database, queue and server configuration', error);
      process.exit(1);
    });
}

export default app;
