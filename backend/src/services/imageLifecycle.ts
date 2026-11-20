import { imageArtifacts } from './imageArtifacts';
import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { HttpError } from '../utils/httpError';
import {
  getImageStorage,
  resolveImageStorageDirectory,
} from './imageStorage';

export const IMAGE_LIFECYCLE = {
  active: 'active',
  kept: 'kept',
  discarded: 'discarded',
} as const;

export type ImageLifecycle = typeof IMAGE_LIFECYCLE[keyof typeof IMAGE_LIFECYCLE];

export const WASTE_IMAGE_MIN_AGE_MS = 5 * 60 * 1000;
export const WASTE_IMAGE_CLEANUP_LIMIT = 500;

export interface KeepImageResult {
  id: string;
  kept: boolean;
  lifecycle: ImageLifecycle;
  keptAt: Date | null;
}

export interface WasteImagePreview {
  eligibleCount: number;
  oldestCreatedAt: Date | null;
  newestCreatedAt: Date | null;
  minAgeMinutes: number;
}

export interface WasteImageCleanupResult {
  scanned: number;
  discarded: number;
  failed: number;
  skipped: number;
}

export interface KeepRateStats {
  successCount: number;
  keptCount: number;
  discardedCount: number;
  pendingKeepCount: number;
  wasteEligibleCount: number;
  keepRate: number;
  todaySuccessCount: number;
  todayKeptCount: number;
  todayKeepRate: number;
}

const KEEP_SELECT = {
  id: true,
  userId: true,
  status: true,
  lifecycle: true,
  galleryGroupId: true,
  keptAt: true,
} as const;

function keepRate(keptCount: number, successCount: number): number {
  if (successCount <= 0) return 0;
  return Number((keptCount / successCount).toFixed(4));
}

function wasteCutoff(now = Date.now()): Date {
  return new Date(now - WASTE_IMAGE_MIN_AGE_MS);
}

export function wasteImageWhere(now = Date.now()): Prisma.GeneratedImageWhereInput {
  return {
    status: 'completed',
    lifecycle: IMAGE_LIFECYCLE.active,
    galleryGroupId: null,
    createdAt: { lt: wasteCutoff(now) },
    imageUrl: { not: '' },
  };
}

function cleanupImageWhere(now: number): Prisma.GeneratedImageWhereInput {
  return {
    OR: [
      wasteImageWhere(now),
      // A discarded row retains its URLs until the physical deletion succeeds.
      // It is a durable cleanup claim, so a failed/partial removal can be retried
      // after a process restart without making the image available again.
      {
        status: 'completed',
        lifecycle: IMAGE_LIFECYCLE.discarded,
        galleryGroupId: null,
        OR: [{ imageUrl: { not: '' } }, { thumbnailUrl: { not: '' } }],
      },
    ],
  };
}

export async function setImagesKept(
  userId: string,
  ids: string[],
  keep: boolean,
): Promise<KeepImageResult[]> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return [];

  return prisma.$transaction(async tx => {
    const images = await tx.generatedImage.findMany({
      where: { id: { in: uniqueIds }, userId },
      select: KEEP_SELECT,
    });
    if (images.length !== uniqueIds.length) {
      throw new HttpError(404, 'One or more images were not found');
    }
    // Validate the whole batch before writing; an error must not leave earlier
    // items saved/unsaved even though the request reports failure.
    for (const image of images) {
      if (image.status !== 'completed') throw new HttpError(409, 'Only completed images can be saved');
      if (image.lifecycle !== IMAGE_LIFECYCLE.active && image.lifecycle !== IMAGE_LIFECYCLE.kept) {
        throw new HttpError(409, 'Discarded images cannot be saved');
      }
      if (!keep && image.galleryGroupId) {
        throw new HttpError(409, 'Images in a gallery group stay saved until the group is dissolved');
      }
    }

    const now = new Date();
    const results: KeepImageResult[] = [];
    for (const image of images) {
      const lifecycle = keep ? IMAGE_LIFECYCLE.kept : IMAGE_LIFECYCLE.active;
      const keptAt = keep ? image.keptAt || now : null;
      const changed = await tx.generatedImage.updateMany({
        where: {
          id: image.id,
          userId,
          status: 'completed',
          lifecycle: image.lifecycle,
          galleryGroupId: image.galleryGroupId,
        },
        data: { lifecycle, keptAt, discardedAt: null },
      });
      // Cleanup/grouping may have won after our read. Never overwrite its claim
      // with an unconditional update, including an apparently idempotent save.
      if (changed.count !== 1) throw new HttpError(409, 'Image changed while saving; refresh and retry');
      results.push({ id: image.id, kept: keep, lifecycle, keptAt });
    }
    return results;
  }, { isolationLevel: 'Serializable' }).catch(error => {
    if (error?.code === 'P2034') throw new HttpError(409, 'Image changed while saving; refresh and retry');
    throw error;
  });
}

export async function previewWasteImages(now = Date.now()): Promise<WasteImagePreview> {
  const where = cleanupImageWhere(now);
  const [eligibleCount, oldest, newest] = await Promise.all([
    prisma.generatedImage.count({ where }),
    prisma.generatedImage.findFirst({
      where,
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
    prisma.generatedImage.findFirst({
      where,
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
  ]);
  return {
    eligibleCount,
    oldestCreatedAt: oldest?.createdAt || null,
    newestCreatedAt: newest?.createdAt || null,
    minAgeMinutes: Math.round(WASTE_IMAGE_MIN_AGE_MS / 60_000),
  };
}

export async function cleanupWasteImages(now = Date.now()): Promise<WasteImageCleanupResult> {
  const images = await prisma.generatedImage.findMany({
    where: cleanupImageWhere(now),
    take: WASTE_IMAGE_CLEANUP_LIMIT,
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      imageUrl: true,
      thumbnailUrl: true,
      storageDir: true,
      galleryGroupId: true,
      lifecycle: true,
      discardedAt: true,
    },
  });

  let discarded = 0;
  let failed = 0;
  let skipped = 0;
  const discardedAt = new Date(now);

  for (const image of images) {
    if (image.galleryGroupId || (image.lifecycle !== IMAGE_LIFECYCLE.active && image.lifecycle !== IMAGE_LIFECYCLE.discarded)) {
      skipped += 1;
      continue;
    }
    try {
      // Claim in the database before touching files. A simultaneous save/group
      // either commits first (this CAS skips it) or observes discarded and fails.
      // Do not put filesystem removal inside a transaction: rolling back a DB
      // transaction cannot restore already-deleted bytes.
      const claimed = await prisma.generatedImage.updateMany({
        where: {
          id: image.id,
          status: 'completed',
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
      const removal = await getImageStorage(storageDirectory).remove(imageArtifacts(image));
      if (removal.failedPaths.length > 0) {
        failed += 1;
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
      discarded += 1;
    } catch {
      failed += 1;
    }
  }

  return {
    scanned: images.length,
    discarded,
    failed,
    skipped,
  };
}

export async function getKeepRateStats(now = Date.now()): Promise<KeepRateStats> {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const completed = { status: 'completed' as const };
  const [
    successCount,
    keptCount,
    discardedCount,
    pendingKeepCount,
    wasteEligibleCount,
    todaySuccessCount,
    todayKeptCount,
  ] = await Promise.all([
    prisma.generatedImage.count({ where: completed }),
    prisma.generatedImage.count({ where: { ...completed, lifecycle: IMAGE_LIFECYCLE.kept } }),
    prisma.generatedImage.count({ where: { ...completed, lifecycle: IMAGE_LIFECYCLE.discarded } }),
    prisma.generatedImage.count({
      where: {
        ...completed,
        lifecycle: IMAGE_LIFECYCLE.active,
        createdAt: { gte: wasteCutoff(now) },
      },
    }),
    prisma.generatedImage.count({ where: wasteImageWhere(now) }),
    prisma.generatedImage.count({ where: { ...completed, createdAt: { gte: today } } }),
    prisma.generatedImage.count({
      where: { ...completed, lifecycle: IMAGE_LIFECYCLE.kept, createdAt: { gte: today } },
    }),
  ]);

  return {
    successCount,
    keptCount,
    discardedCount,
    pendingKeepCount,
    wasteEligibleCount,
    keepRate: keepRate(keptCount, successCount),
    todaySuccessCount,
    todayKeptCount,
    todayKeepRate: keepRate(todayKeptCount, todaySuccessCount),
  };
}
