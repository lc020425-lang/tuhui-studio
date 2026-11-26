import { mkdtempSync, mkdirSync, utimesSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  configs: [] as Array<{ key: string; value: string }>,
  images: [] as Array<{
    id: string;
    status: string;
    keptAt: Date | null;
    lifecycle: string;
    galleryGroupId: string | null;
    imageUrl: string;
    thumbnailUrl: string;
    storageDir: string | null;
    createdAt: Date;
    discardedAt: Date | null;
    isPublic?: boolean;
  }>,
  shotClearedIds: [] as string[],
}));

vi.mock('../src/utils/prisma', () => ({
  prisma: {
    siteConfig: {
      findMany: vi.fn(async () => state.configs),
    },
    generatedImage: {
      count: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        if (!where) return state.images.length;
        return state.images.filter(row => {
          if (where.OR && Array.isArray(where.OR)) {
            const cutoff = (where.OR[0] as { createdAt?: { lt?: Date } })?.createdAt?.lt;
            if (cutoff) {
              return (
                row.status === 'completed'
                && row.keptAt === null
                && row.galleryGroupId === null
                && ((row.lifecycle === 'active' && row.imageUrl !== '' && row.createdAt < cutoff)
                  || (row.lifecycle === 'discarded' && row.imageUrl !== ''))
              );
            }
            const logCutoff = (where as { createdAt?: { lt?: Date } }).createdAt?.lt;
            if (logCutoff) {
              return (
                row.createdAt < logCutoff
                && row.keptAt === null
                && row.lifecycle !== 'kept'
                && row.galleryGroupId === null
                && (row.status === 'failed' || (row.status === 'completed' && row.lifecycle === 'discarded' && row.imageUrl === ''))
              );
            }
          }
          return false;
        }).length;
      }),
      findFirst: vi.fn(async () => state.images[0] ? { createdAt: state.images[0].createdAt } : null),
      findMany: vi.fn(async ({ where }: { where: { id?: { notIn?: string[] }; createdAt?:{lt:Date}; OR?: Array<{ createdAt?: { lt?: Date } }> } }) => {
        const excluded = new Set(where.id?.notIn || []);
        if(where.createdAt) return state.images.filter(row => !excluded.has(row.id) && row.createdAt < where.createdAt!.lt && row.keptAt === null && row.galleryGroupId === null && (row.status==='failed' || row.lifecycle==='discarded' && !row.imageUrl));
        const cutoff = where.OR?.[0]?.createdAt?.lt ?? new Date(0);
        return state.images.filter(
          row =>
            !excluded.has(row.id)
            && row.status === 'completed'
            && row.keptAt === null
            && row.galleryGroupId === null
            && ((row.lifecycle === 'active' && row.imageUrl !== '' && row.createdAt < cutoff)
              || (row.lifecycle === 'discarded' && row.imageUrl !== '')),
        );
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; lifecycle: string }; data: Record<string, unknown> }) => {
        const found = state.images.find(row => row.id === where.id && row.lifecycle === where.lifecycle && row.keptAt === null && row.galleryGroupId === null);
        if (!found) return { count: 0 };
        Object.assign(found, data);
        return { count: 1 };
      }),
      deleteMany: vi.fn(async ({ where }: { where: { id?:{in:string[]}; createdAt: { lt: Date } } }) => {
        const before = state.images.length;
        state.images = state.images.filter(
          row =>
            !(
              (!where.id || where.id.in.includes(row.id)) && row.createdAt < where.createdAt.lt
              && row.keptAt === null
              && row.lifecycle !== 'kept'
              && row.galleryGroupId === null
              && (row.status === 'failed' || (row.status === 'completed' && row.lifecycle === 'discarded' && row.imageUrl === ''))
            ),
        );
        return { count: before - state.images.length };
      }),
    },
    agentShot: {
      updateMany: vi.fn(async ({ where }: { where: { generationId: { in: string[] } } }) => {
        state.shotClearedIds.push(...where.generationId.in);
        return { count: where.generationId.in.length };
      }),
    },
  },
}));

import { LocalImageStorage, setUploadDirectory } from '../src/services/imageStorage';
import { setVideoUploadDirectory } from '../src/services/videoStorage';
import {
  executeMediaCleanup,
  loadRetentionPolicy,
  measureDirectoryStats,
  previewMediaCleanup,
  pruneExpiredVideoSourceFiles,
  stopMediaRetentionScheduler,
} from '../src/services/mediaRetention';

describe('automated and manual media retention & memory cleanup', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'tuhui-retention-'));
    setUploadDirectory(tempDir);
    state.configs = [];
    state.images = [];
    state.shotClearedIds = [];
  });

  afterEach(() => {
    stopMediaRetentionScheduler();
    setUploadDirectory(null);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('defaults to 168h image retention and 720h log retention, and disables auto mode when set to 0', async () => {
    expect(await loadRetentionPolicy()).toEqual({
      autoEnabled: true,
      imageRetentionHours: 168,
      logRetentionHours: 720,
    });
    state.configs = [
      { key: 'image_retention_hours', value: '0' },
      { key: 'log_retention_hours', value: '0' },
    ];
    expect(await loadRetentionPolicy()).toEqual({
      autoEnabled: false,
      imageRetentionHours: 0,
      logRetentionHours: 0,
    });
  });

  it('cleans expired unkept files, calculates freed bytes, and strictly protects kept/grouped images', async () => {
    const now = Date.now();
    const expiredFile = path.join(tempDir, 'expired-1.png');
    const keptFile = path.join(tempDir, 'kept-1.png');
    writeFileSync(expiredFile, Buffer.alloc(4096, 1));
    writeFileSync(keptFile, Buffer.alloc(8192, 2));

    state.configs = [
      { key: 'image_retention_hours', value: '24' },
      { key: 'log_retention_hours', value: '48' },
    ];
    state.images = [
      {
        id: 'expired-1',
        status: 'completed',
        keptAt: null,
        lifecycle: 'active',
        galleryGroupId: null,
        imageUrl: '/uploads/expired-1.png',
        thumbnailUrl: '',
        storageDir: tempDir,
        createdAt: new Date(now - 30 * 3600_000),
        discardedAt: null,
      },
      {
        id: 'kept-1',
        status: 'completed',
        keptAt: new Date(now - 100 * 3600_000),
        lifecycle: 'kept',
        galleryGroupId: null,
        imageUrl: '/uploads/kept-1.png',
        thumbnailUrl: '',
        storageDir: tempDir,
        createdAt: new Date(now - 200 * 3600_000),
        discardedAt: null,
      },
      {
        id: 'old-failed-log',
        status: 'failed',
        keptAt: null,
        lifecycle: 'active',
        galleryGroupId: null,
        imageUrl: '',
        thumbnailUrl: '',
        storageDir: null,
        createdAt: new Date(now - 72 * 3600_000),
        discardedAt: null,
      },
    ];

    const statsBefore = await measureDirectoryStats(tempDir);
    expect(statsBefore).toEqual({ fileCount: 2, totalBytes: 12288 });

    const preview = await previewMediaCleanup('policy', now);
    expect(preview.eligibleCount).toBe(1);
    expect(preview.estimatedBytes).toBe(4096);
    expect(preview.prunableLogCount).toBe(1);

    const result = await executeMediaCleanup({ scope: 'policy', trigger: 'auto' }, now);
    expect(result).toMatchObject({
      scope: 'policy',
      scanned: 1,
      discarded: 1,
      failed: 0,
      freedBytes: 4096,
      prunableLogsDeleted: 1,
    });
    expect(result.memoryAfter.rssBytes).toBeGreaterThan(0);
    expect(existsSync(expiredFile)).toBe(false);
    expect(existsSync(keptFile)).toBe(true);
    expect(state.shotClearedIds).toEqual(['expired-1']);
  });

  it('respects image_retention_hours=0 in policy preview and manual policy cleanup without falling back to 168h', async () => {
    const now = Date.now();
    const oldFile = path.join(tempDir, 'old-unkept.png');
    writeFileSync(oldFile, Buffer.alloc(2048, 3));
    state.configs = [
      { key: 'image_retention_hours', value: '0' },
      { key: 'log_retention_hours', value: '0' },
    ];
    state.images = [
      {
        id: 'old-unkept',
        status: 'completed',
        keptAt: null,
        lifecycle: 'active',
        galleryGroupId: null,
        imageUrl: '/uploads/old-unkept.png',
        thumbnailUrl: '',
        storageDir: tempDir,
        createdAt: new Date(now - 300 * 3600_000),
        discardedAt: null,
      },
    ];

    const preview = await previewMediaCleanup('policy', now);
    expect(preview).toMatchObject({ eligibleCount: 0, estimatedBytes: 0, minAgeMinutes: 0 });
    const execResult = await executeMediaCleanup({ scope: 'policy', trigger: 'manual' }, now);
    expect(execResult).toMatchObject({ scanned: 0, discarded: 0 });
    expect(existsSync(oldFile)).toBe(true);
  });

  it('backs off persistently failing image deletions so newer expired images are never head-of-line blocked', async () => {
    const now = Date.now();
    const poisonFile = path.join(tempDir, 'poison-pill.png');
    const goodFile = path.join(tempDir, 'good-expired.png');
    writeFileSync(poisonFile, Buffer.alloc(1024, 1));
    writeFileSync(goodFile, Buffer.alloc(1024, 4));
    state.configs = [{ key: 'image_retention_hours', value: '24' }];
    state.images = [
      {
        id: 'poison-pill',
        status: 'completed',
        keptAt: null,
        lifecycle: 'active',
        galleryGroupId: null,
        imageUrl: '/uploads/poison-pill.png',
        thumbnailUrl: '',
        storageDir: tempDir,
        createdAt: new Date(now - 60 * 3600_000),
        discardedAt: null,
      },
      {
        id: 'good-expired',
        status: 'completed',
        keptAt: null,
        lifecycle: 'active',
        galleryGroupId: null,
        imageUrl: '/uploads/good-expired.png',
        thumbnailUrl: '',
        storageDir: tempDir,
        createdAt: new Date(now - 40 * 3600_000),
        discardedAt: null,
      },
    ];

    const originalRemove = LocalImageStorage.prototype.remove;
    const removeSpy = vi.spyOn(LocalImageStorage.prototype, 'remove').mockImplementation(async function (this: LocalImageStorage, urls) {
      if (urls.includes('/uploads/poison-pill.png')) {
        return { removed: 0, missing: 0, failedPaths: ['/uploads/poison-pill.png'] };
      }
      return originalRemove.call(this, urls);
    });
    try {
      const first = await executeMediaCleanup({ scope: 'policy', trigger: 'auto' }, now);
      expect(first.failed).toBe(1);
      expect(first.discarded).toBe(1);
      expect(existsSync(goodFile)).toBe(false);

      const newerFile = path.join(tempDir, 'newer-expired.png');
      writeFileSync(newerFile, Buffer.alloc(512, 5));
      state.images.push({
        id: 'newer-expired',
        status: 'completed',
        keptAt: null,
        lifecycle: 'active',
        galleryGroupId: null,
        imageUrl: '/uploads/newer-expired.png',
        thumbnailUrl: '',
        storageDir: tempDir,
        createdAt: new Date(now - 30 * 3600_000),
        discardedAt: null,
      });

      const second = await executeMediaCleanup({ scope: 'policy', trigger: 'auto' }, now + 60_000);
      expect(second.scanned).toBe(1);
      expect(second.failed).toBe(0);
      expect(second.discarded).toBe(1);
      expect(existsSync(newerFile)).toBe(false);
    } finally {
      removeSpy.mockRestore();
    }
  });

  it('prunes expired temporary files in videos/sources while keeping fresh uploads', async () => {
    const videoDir = path.join(tempDir, 'videos-root');
    const sourcesDir = path.join(videoDir, 'sources');
    mkdirSync(sourcesDir, { recursive: true });
    setVideoUploadDirectory(videoDir);
    try {
      const now = Date.now();
      const stale = path.join(sourcesDir, 'stale.mp4');
      const fresh = path.join(sourcesDir, 'fresh.mp4');
      writeFileSync(stale, Buffer.from('stale'));
      writeFileSync(fresh, Buffer.from('fresh'));
      const oldDate = new Date(now - 30 * 3600_000);
      const freshDate = new Date(now - 2 * 3600_000);
      utimesSync(stale, oldDate, oldDate);
      utimesSync(fresh, freshDate, freshDate);

      const removed = await pruneExpiredVideoSourceFiles(now);
      expect(removed).toBe(1);
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
    } finally {
      setVideoUploadDirectory(null);
    }
  });
});
