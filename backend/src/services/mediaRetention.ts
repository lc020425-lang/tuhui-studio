import { isMaintenanceActive, trackMaintenanceWork } from './maintenance';
import { pruneStagedReferences } from './workspaceReferences';
import { removeAttachmentCleanup } from './chatAttachments';
import { getVideoStorage, getVideoUploadDirectory, resolveVideoStorageDirectory } from './videoStorage';
import { imageArtifacts } from './imageArtifacts';
import path from 'path';
import { promises as fs } from 'fs';
import sharp from 'sharp';
import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import {
  getImageStorage,
  getUploadDirectory,
  localStoragePath,
  resolveImageStorageDirectory,
} from './imageStorage';
import { IMAGE_LIFECYCLE, WASTE_IMAGE_CLEANUP_LIMIT, WASTE_IMAGE_MIN_AGE_MS } from './imageLifecycle';

export const DEFAULT_IMAGE_RETENTION_HOURS = 168; // Default 7 days (matches 7-day public gallery policy)
export const DEFAULT_LOG_RETENTION_HOURS = 720; // Default 30 days
export const AUTO_RETENTION_INTERVAL_MS = 30 * 60_000; // Every 30 minutes
const INITIAL_AUTO_DELAY_MS = 45_000;

export type CleanupScope = 'policy' | '24h' | 'all_unkept';

export interface ProcessMemorySnapshot {
  rssBytes: number;
  heapUsedBytes: number;
  externalBytes: number;
}

export interface DirectoryUsageStats {
  fileCount: number;
  totalBytes: number;
}

export interface RetentionPolicyConfig {
  autoEnabled: boolean;
  imageRetentionHours: number;
  logRetentionHours: number;
}

export interface RetentionRuntimeStatus extends RetentionPolicyConfig {
  schedulerActive: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  lastTrigger: 'auto' | 'manual' | null;
  lastDiscardedImages: number;
  lastPrunedLogs: number;
  lastFreedBytes: number;
}

export interface MediaCleanupPreview {
  scope: CleanupScope;
  eligibleCount: number;
  estimatedBytes: number;
  prunableLogCount: number;
  oldestCreatedAt: Date | null;
  newestCreatedAt: Date | null;
  minAgeMinutes: number;
}

export interface MediaCleanupExecutionResult {
  scope: CleanupScope;
  scanned: number;
  discarded: number;
  failed: number;
  skipped: number;
  freedBytes: number;
  prunableLogsDeleted: number;
  memoryAfter: ProcessMemorySnapshot;
}

const FAILED_CLEANUP_BACKOFF_MS = 60 * 60_000;
const MAX_DEFERRED_CLEANUP_IDS = 5_000;

let schedulerTimer: NodeJS.Timeout | undefined;
let initialTimer: NodeJS.Timeout | undefined;
let activeCleanupPromise: Promise<MediaCleanupExecutionResult> | null = null;
let activeCleanupScope: CleanupScope | null = null;
const deferredCleanupUntil = new Map<string, number>();

function activeDeferredCleanupIds(now: number): string[] {
  const ids: string[] = [];
  for (const [id, until] of deferredCleanupUntil) {
    if (until <= now) deferredCleanupUntil.delete(id);
    else ids.push(id);
  }
  return ids;
}

function deferFailedCleanup(id: string, now: number): void {
  deferredCleanupUntil.delete(id);
  deferredCleanupUntil.set(id, now + FAILED_CLEANUP_BACKOFF_MS);
  while (deferredCleanupUntil.size > MAX_DEFERRED_CLEANUP_IDS) {
    const oldest = deferredCleanupUntil.keys().next().value;
    if (oldest === undefined) break;
    deferredCleanupUntil.delete(oldest);
  }
}

const runtimeStats = {
  lastRunAt: null as string | null,
  lastTrigger: null as 'auto' | 'manual' | null,
  lastDiscardedImages: 0,
  lastPrunedLogs: 0,
  lastFreedBytes: 0,
};

/** Disable Sharp's native libvips off-heap cache so 2K/4K buffers return to OS immediately. */
export function configureSharpMemoryBounds(): void {
  try {
    sharp.cache(false);
    sharp.concurrency(2);
  } catch {
    // Ignore in unit tests if sharp is mocked.
  }
}

export function getProcessMemorySnapshot(): ProcessMemorySnapshot {
  const mem = process.memoryUsage();
  return {
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    externalBytes: mem.external,
  };
}

export function purgeNativeImageMemory(): ProcessMemorySnapshot {
  configureSharpMemoryBounds();
  const maybeGc = (globalThis as { gc?: () => void }).gc;
  if (typeof maybeGc === 'function') {
    try {
      maybeGc();
    } catch {
      // Ignore optional GC errors.
    }
  }
  return getProcessMemorySnapshot();
}

function parseHours(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(87_600, Math.floor(parsed));
}

export async function loadRetentionPolicy(): Promise<RetentionPolicyConfig> {
  const rows = await prisma.siteConfig.findMany({
    where: { key: { in: ['image_retention_hours', 'log_retention_hours'] } },
    select: { key: true, value: true },
  });
  const map = Object.fromEntries(rows.map(row => [row.key, row.value]));
  const imageRetentionHours = parseHours(map.image_retention_hours, DEFAULT_IMAGE_RETENTION_HOURS);
  const logRetentionHours = parseHours(map.log_retention_hours, DEFAULT_LOG_RETENTION_HOURS);
  return {
    autoEnabled: imageRetentionHours > 0 || logRetentionHours > 0,
    imageRetentionHours,
    logRetentionHours,
  };
}

export async function getRetentionRuntimeStatus(): Promise<RetentionRuntimeStatus> {
  const policy = await loadRetentionPolicy();
  return {
    ...policy,
    schedulerActive: Boolean(schedulerTimer || initialTimer),
    intervalMinutes: Math.round(AUTO_RETENTION_INTERVAL_MS / 60_000),
    lastRunAt: runtimeStats.lastRunAt,
    lastTrigger: runtimeStats.lastTrigger,
    lastDiscardedImages: runtimeStats.lastDiscardedImages,
    lastPrunedLogs: runtimeStats.lastPrunedLogs,
    lastFreedBytes: runtimeStats.lastFreedBytes,
  };
}

export async function measureDirectoryStats(rootDir: string, maxDepth = 3): Promise<DirectoryUsageStats> {
  let fileCount = 0;
  let totalBytes = 0;

  async function walk(currentDir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const childPath = `${currentDir}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(childPath, depth + 1);
      } else if (entry.isFile()) {
        try {
          const stat = await fs.lstat(childPath);
          if (stat.isFile()) {
            fileCount += 1;
            totalBytes += stat.size;
          }
        } catch {
          // Ignore files concurrently removed.
        }
      }
    }
  }

  await walk(rootDir, 0);
  return { fileCount, totalBytes };
}

async function statCandidateBytes(storageDir: string | null | undefined, urls: string[]): Promise<number> {
  const root = storageDir?.trim() || getUploadDirectory();
  let bytes = 0;
  for (const url of urls) {
    if (!url) continue;
    const filePath = localStoragePath(root, url);
    if (!filePath) continue;
    try {
      const stat = await fs.lstat(filePath);
      if (stat.isFile()) bytes += stat.size;
    } catch {
      // File may already be missing.
    }
  }
  return bytes;
}

function resolveScopeMinAgeMs(scope: CleanupScope, policy: RetentionPolicyConfig): number | null {
  if (scope === '24h') return 24 * 3600_000;
  if (scope === 'policy') {
    if (policy.imageRetentionHours <= 0) return null;
    return policy.imageRetentionHours * 3600_000;
  }
  return WASTE_IMAGE_MIN_AGE_MS;
}

function unkeptEligibleWhere(cutoffMs: number): Prisma.GeneratedImageWhereInput {
  return {
    OR: [
      {
        status: 'completed',
        keptAt: null,
        lifecycle: IMAGE_LIFECYCLE.active,
        galleryGroupId: null,
        createdAt: { lt: new Date(cutoffMs) },
        imageUrl: { not: '' },
      },
      {
        status: 'completed',
        keptAt: null,
        lifecycle: IMAGE_LIFECYCLE.discarded,
        galleryGroupId: null,
        OR: [{ imageUrl: { not: '' } }, { thumbnailUrl: { not: '' } }],
      },
    ],
  };
}

function prunableLogWhere(now: number, logRetentionHours: number): Prisma.GeneratedImageWhereInput | null {
  if (logRetentionHours <= 0) return null;
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const cutoffMs = Math.min(startOfToday.getTime(), now - logRetentionHours * 3600_000);
  return {
    createdAt: { lt: new Date(cutoffMs) },
    lifecycle: { not: IMAGE_LIFECYCLE.kept },
    keptAt: null,
    galleryGroupId: null,
    OR: [
      { status: 'failed' },
      {
        status: 'completed',
        lifecycle: IMAGE_LIFECYCLE.discarded,
        imageUrl: '',
        thumbnailUrl: '',
      },
    ],
  };
}

export function normalizeCleanupScope(raw: unknown): CleanupScope {
  if (raw === 'policy' || raw === '24h' || raw === 'all_unkept') return raw;
  return 'all_unkept';
}

export async function previewMediaCleanup(
  scope: CleanupScope = 'all_unkept',
  now = Date.now(),
): Promise<MediaCleanupPreview> {
  const policy = await loadRetentionPolicy();
  const minAgeMs = resolveScopeMinAgeMs(scope, policy);
  const logWhere = scope === 'policy' ? prunableLogWhere(now, policy.logRetentionHours) : null;
  if (minAgeMs === null) {
    const prunableLogCount = logWhere ? await prisma.generatedImage.count({ where: logWhere }) : 0;
    return {
      scope,
      eligibleCount: 0,
      estimatedBytes: 0,
      prunableLogCount,
      oldestCreatedAt: null,
      newestCreatedAt: null,
      minAgeMinutes: 0,
    };
  }
  const where = unkeptEligibleWhere(now - minAgeMs);

  const [eligibleCount, oldest, newest, sampleRows, prunableLogCount] = await Promise.all([
    prisma.generatedImage.count({ where }),
    prisma.generatedImage.findFirst({ where, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    prisma.generatedImage.findFirst({ where, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    prisma.generatedImage.findMany({
      where,
      take: WASTE_IMAGE_CLEANUP_LIMIT,
      orderBy: { createdAt: 'asc' },
      select: { id: true, imageUrl: true, thumbnailUrl: true, storageDir: true },
    }),
    logWhere ? prisma.generatedImage.count({ where: logWhere }) : Promise.resolve(0),
  ]);

  let estimatedBytes = 0;
  for (const row of sampleRows) {
    estimatedBytes += await statCandidateBytes(row.storageDir, imageArtifacts(row));
  }

  return {
    scope,
    eligibleCount,
    estimatedBytes,
    prunableLogCount,
    oldestCreatedAt: oldest?.createdAt || null,
    newestCreatedAt: newest?.createdAt || null,
    minAgeMinutes: Math.max(1, Math.round(minAgeMs / 60_000)),
  };
}

export async function executeMediaCleanup(
  options: { scope?: CleanupScope; trigger?: 'auto' | 'manual' } = {},
  now = Date.now(),
): Promise<MediaCleanupExecutionResult> {
  const scope = options.scope || 'all_unkept';
  const trigger = options.trigger || 'manual';

  if (activeCleanupPromise) {
    if (trigger === 'auto' || activeCleanupScope === scope) return activeCleanupPromise;
    await activeCleanupPromise.catch(() => undefined);
  }

  activeCleanupScope = scope;
  const run = (async () => {
    const policy = await loadRetentionPolicy();
    const minAgeMs = resolveScopeMinAgeMs(scope, policy);
    const shouldCleanImages = minAgeMs !== null;
    const deferredIds = activeDeferredCleanupIds(now);

    let scanned = 0;
    let discarded = 0;
    let failed = 0;
    let skipped = 0;
    let freedBytes = 0;
    const discardedIds: string[] = [];

    if (shouldCleanImages) {
      const baseWhere = unkeptEligibleWhere(now - minAgeMs);
      const imageWhere: Prisma.GeneratedImageWhereInput = deferredIds.length > 0
        ? { ...baseWhere, id: { notIn: deferredIds } }
        : baseWhere;
      const images = await prisma.generatedImage.findMany({
        where: imageWhere,
        take: WASTE_IMAGE_CLEANUP_LIMIT,
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          imageUrl: true,
          thumbnailUrl: true,
          storageDir: true,
          galleryGroupId: true,
          keptAt: true,
          lifecycle: true,
          discardedAt: true,
        },
      });
      scanned = images.length;
      const discardedAt = new Date(now);

      for (const image of images) {
        if (
          image.keptAt
          || image.galleryGroupId
          || (image.lifecycle !== IMAGE_LIFECYCLE.active && image.lifecycle !== IMAGE_LIFECYCLE.discarded)
        ) {
          skipped += 1;
          continue;
        }
        try {
          const claimed = await prisma.generatedImage.updateMany({
            where: {
              id: image.id,
              status: 'completed',
              keptAt: null,
              lifecycle: image.lifecycle,
              galleryGroupId: null,
              imageUrl: image.imageUrl,
              thumbnailUrl: image.thumbnailUrl,
            },
            data: {
              lifecycle: IMAGE_LIFECYCLE.discarded,
              discardedAt: image.discardedAt || discardedAt,
              isPublic: false,
            },
          });
          if (claimed.count !== 1) {
            skipped += 1;
            continue;
          }

          const storageDirectory = await resolveImageStorageDirectory(
            image.storageDir,
            imageArtifacts(image),
          );
          const candidateBytes = await statCandidateBytes(storageDirectory, imageArtifacts(image));
          const removal = await getImageStorage(storageDirectory).remove(imageArtifacts(image));
          if (removal.failedPaths.length > 0) {
            failed += 1;
            deferFailedCleanup(image.id, now);
            continue;
          }

          const updated = await prisma.generatedImage.updateMany({
            where: {
              id: image.id,
              status: 'completed',
              lifecycle: IMAGE_LIFECYCLE.discarded,
              galleryGroupId: null,
              imageUrl: image.imageUrl,
              thumbnailUrl: image.thumbnailUrl,
            },
            data: {
              imageUrl: '',
              thumbnailUrl: '',
              isPublic: false,
            },
          });
          if (updated.count === 0) {
            skipped += 1;
            continue;
          }
          deferredCleanupUntil.delete(image.id);
          discarded += 1;
          freedBytes += candidateBytes;
          discardedIds.push(image.id);
        } catch {
          failed += 1;
          deferFailedCleanup(image.id, now);
        }
      }

      if (discardedIds.length > 0) {
        await prisma.agentShot
          .updateMany({ where: { generationId: { in: discardedIds } }, data: { imageUrl: '' } })
          .catch(() => undefined);
      }
    }

    let prunableLogsDeleted = 0;
    if (trigger === 'auto' || scope === 'policy') {
      const logWhere = prunableLogWhere(now, policy.logRetentionHours);
      if (logWhere) {
        const logDeferredIds = activeDeferredCleanupIds(now);
        const queryLogWhere: Prisma.GeneratedImageWhereInput = logDeferredIds.length > 0
          ? { ...logWhere, id: { notIn: logDeferredIds } }
          : logWhere;
        // A failed attempt or older cleanup may have left its study preview behind.
        const rows = await prisma.generatedImage.findMany({ where: queryLogWhere, take: WASTE_IMAGE_CLEANUP_LIMIT,
          orderBy: { createdAt: 'asc' }, select: { id: true, storageDir: true, imageUrl: true, thumbnailUrl: true } });
        const cleared: string[] = [];
        for (const row of rows) {
          const urls = imageArtifacts(row);
          const dir = await resolveImageStorageDirectory(row.storageDir, urls);
          if (!(await getImageStorage(dir).remove(urls)).failedPaths.length) {
            deferredCleanupUntil.delete(row.id);
            cleared.push(row.id);
          } else {
            failed++;
            deferFailedCleanup(row.id, now);
          }
        }
        if (cleared.length) prunableLogsDeleted = (await prisma.generatedImage.deleteMany({ where: { ...logWhere, id: { in: cleared } } })).count;
      }
    }

    const memoryAfter = purgeNativeImageMemory();
    runtimeStats.lastRunAt = new Date(now).toISOString();
    runtimeStats.lastTrigger = trigger;
    runtimeStats.lastDiscardedImages = discarded;
    runtimeStats.lastPrunedLogs = prunableLogsDeleted;
    runtimeStats.lastFreedBytes = freedBytes;

    if (discarded > 0 || prunableLogsDeleted > 0) {
      logger.info(
        `media_retention_cleanup_finished (${trigger}/${scope}): discarded=${discarded}, freedBytes=${freedBytes}, prunedLogs=${prunableLogsDeleted}`,
      );
    }

    return {
      scope,
      scanned,
      discarded,
      failed,
      skipped,
      freedBytes,
      prunableLogsDeleted,
      memoryAfter,
    };
  })().finally(() => {
    if (activeCleanupPromise === run) {
      activeCleanupPromise = null;
      activeCleanupScope = null;
    }
  });

  activeCleanupPromise = run;
  return run;
}

export async function pruneOrphanChatAttachments(now = Date.now()): Promise<number> {
  if (!prisma.chatAttachment?.findMany) return 0;
  const policy = await loadRetentionPolicy();
  const retentionHours = policy.imageRetentionHours > 0 ? policy.imageRetentionHours : DEFAULT_IMAGE_RETENTION_HOURS;
  const cutoff = new Date(now - Math.max(24, retentionHours) * 3600_000);
  const candidates = await prisma.chatAttachment.findMany({
    where: { createdAt: { lt: cutoff }, messages: { none: {} } },
    orderBy: { createdAt: 'asc' },
    take: 50,
    select: { id: true, storageDir: true },
  });
  let removed = 0;
  for (const candidate of candidates) {
    try {
      await removeAttachmentCleanup({ id: candidate.id, storageDir: candidate.storageDir });
      const deleted = await prisma.chatAttachment.deleteMany({
        where: { id: candidate.id, messages: { none: {} } },
      });
      removed += deleted.count;
    } catch (error) {
      logger.warn(`Unable to prune orphan chat attachment ${candidate.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return removed;
}

export async function pruneExpiredFailedVideos(now = Date.now()): Promise<number> {
  if (!prisma.generatedVideo?.findMany) return 0;
  const policy = await loadRetentionPolicy();
  if (policy.logRetentionHours <= 0) return 0;
  const cutoff = new Date(now - policy.logRetentionHours * 3600_000);
  const candidates = await prisma.generatedVideo.findMany({
    where: { status: 'failed', createdAt: { lt: cutoff } },
    orderBy: { createdAt: 'asc' },
    take: 50,
    select: { id: true, videoUrl: true, storageDir: true },
  });
  let removed = 0;
  for (const video of candidates) {
    try {
      if (video.videoUrl?.startsWith('/videos/')) {
        const dir = await resolveVideoStorageDirectory(video.storageDir, video.videoUrl);
        const ok = await getVideoStorage(dir).remove(video.videoUrl);
        if (!ok) continue;
      }
      const deleted = await prisma.generatedVideo.deleteMany({ where: { id: video.id, status: 'failed' } });
      removed += deleted.count;
    } catch (error) {
      logger.warn(`Unable to prune expired failed video ${video.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return removed;
}

export const VIDEO_SOURCE_TTL_MS = 24 * 60 * 60_000;

export async function pruneExpiredVideoSourceFiles(
  now = Date.now(),
  ttlMs = VIDEO_SOURCE_TTL_MS,
): Promise<number> {
  const sourcesDir = path.join(getVideoUploadDirectory(), 'sources');
  let entries;
  try {
    entries = await fs.readdir(sourcesDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const cutoff = now - Math.max(0, ttlMs);
  let removed = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    const full = path.join(sourcesDir, entry.name);
    try {
      const st = await fs.lstat(full);
      if (st.isFile() && st.mtimeMs < cutoff) {
        await fs.rm(full, { force: true });
        removed += 1;
      }
    } catch {
      // Ignore files removed concurrently.
    }
  }
  if (removed > 0) {
    logger.info(`Pruned ${removed} expired temporary video source file(s)`);
  }
  return removed;
}

export function startMediaRetentionScheduler(): void {
  configureSharpMemoryBounds();
  if (schedulerTimer || initialTimer) return;

  const runSafe = () => {
    if (isMaintenanceActive()) return;
    void trackMaintenanceWork(async () => {
      await pruneStagedReferences().catch(() => logger.warn('Staged reference pruning deferred'));
      await pruneOrphanChatAttachments().catch(() => logger.warn('Orphan chat attachment pruning deferred'));
      await pruneExpiredFailedVideos().catch(() => logger.warn('Expired failed video pruning deferred'));
      await pruneExpiredVideoSourceFiles().catch(() => logger.warn('Expired video source file pruning deferred'));
      await executeMediaCleanup({ scope: 'policy', trigger: 'auto' }).catch(error => {
        logger.warn(`Automatic media retention cleanup skipped: ${error instanceof Error ? error.message : String(error)}`);
      });
    });
  };

  initialTimer = setTimeout(() => {
    initialTimer = undefined;
    runSafe();
  }, INITIAL_AUTO_DELAY_MS);
  initialTimer.unref();

  schedulerTimer = setInterval(runSafe, AUTO_RETENTION_INTERVAL_MS);
  schedulerTimer.unref();
}

export function stopMediaRetentionScheduler(): void {
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = undefined;
  }
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = undefined;
  }
  deferredCleanupUntil.clear();
}
