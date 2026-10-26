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

export async function setImagesKept(
  userId: string,
  ids: string[],
  keep: boolean,
): Promise<KeepImageResult[]> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return [];

  const images = await prisma.generatedImage.findMany({
    where: { id: { in: uniqueIds }, userId },
    select: KEEP_SELECT,
  });
  if (images.length !== uniqueIds.length) {
    throw new HttpError(404, 'One or more images were not found');
  }

  const now = new Date();
  const results: KeepImageResult[] = [];
  for (const image of images) {
    if (image.status !== 'completed') {
      throw new HttpError(409, 'Only completed images can be saved');
    }
    if (image.lifecycle === IMAGE_LIFECYCLE.discarded) {
      throw new HttpError(409, 'Discarded images cannot be saved');
    }

    let lifecycle: ImageLifecycle = image.lifecycle as ImageLifecycle;
    let keptAt = image.keptAt;
    if (keep) {
      if (lifecycle !== IMAGE_LIFECYCLE.kept) {
        const updated = await prisma.generatedImage.update({
          where: { id: image.id },
          data: {
            lifecycle: IMAGE_LIFECYCLE.kept,
            keptAt: now,
            discardedAt: null,
          },
          select: { lifecycle: true, keptAt: true },
        });
        lifecycle = updated.lifecycle as ImageLifecycle;
        keptAt = updated.keptAt;
      }
    } else if (image.galleryGroupId) {
      throw new HttpError(409, 'Images in a gallery group stay saved until the group is dissolved');
    } else if (lifecycle === IMAGE_LIFECYCLE.kept) {
      const updated = await prisma.generatedImage.update({
        where: { id: image.id },
        data: {
          lifecycle: IMAGE_LIFECYCLE.active,
          keptAt: null,
          discardedAt: null,
        },
        select: { lifecycle: true, keptAt: true },
      });
      lifecycle = updated.lifecycle as ImageLifecycle;
      keptAt = updated.keptAt;
    }

    results.push({
      id: image.id,
      kept: lifecycle === IMAGE_LIFECYCLE.kept,
      lifecycle,
      keptAt,
    });
  }
  return results;
}

export async function previewWasteImages(now = Date.now()): Promise<WasteImagePreview> {
  const where = wasteImageWhere(now);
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
    where: wasteImageWhere(now),
    take: WASTE_IMAGE_CLEANUP_LIMIT,
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      imageUrl: true,
      thumbnailUrl: true,
      storageDir: true,
      galleryGroupId: true,
      lifecycle: true,
    },
  });

  let discarded = 0;
  let failed = 0;
  let skipped = 0;
  const discardedAt = new Date(now);

  for (const image of images) {
    if (image.galleryGroupId || image.lifecycle !== IMAGE_LIFECYCLE.active) {
      skipped += 1;
      continue;
    }
    try {
      const storageDirectory = await resolveImageStorageDirectory(
        image.storageDir,
        [image.imageUrl, image.thumbnailUrl],
      );
      const removal = await getImageStorage(storageDirectory).remove([image.imageUrl, image.thumbnailUrl]);
      if (removal.failedPaths.length > 0) {
        failed += 1;
        continue;
      }
      const updated = await prisma.generatedImage.updateMany({
        where: {
          id: image.id,
          status: 'completed',
          lifecycle: IMAGE_LIFECYCLE.active,
          galleryGroupId: null,
        },
        data: {
          lifecycle: IMAGE_LIFECYCLE.discarded,
          discardedAt,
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
