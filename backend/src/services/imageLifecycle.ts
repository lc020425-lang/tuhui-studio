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
  imageUrl: true,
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

  return prisma.$transaction(async tx => {
    const images = await tx.generatedImage.findMany({
      where: { id: { in: uniqueIds }, userId },
      select: KEEP_SELECT,
    });
    if (images.length !== uniqueIds.length) {
      throw new HttpError(404, 'One or more images were not found');
    }

    // Validate the entire batch before writing. A deletion claim is irreversible:
    // even a failed/partial file removal must never become keepable again.
    for (const image of images) {
      if (image.status !== 'completed') throw new HttpError(409, 'Only completed images can be saved');
      if ((image.lifecycle !== IMAGE_LIFECYCLE.active && image.lifecycle !== IMAGE_LIFECYCLE.kept) || !image.imageUrl) {
        throw new HttpError(409, 'Discarded or unavailable images cannot be saved');
      }
      if (!keep && image.galleryGroupId) {
        throw new HttpError(409, 'Images in a gallery group stay saved until the group is dissolved');
      }
    }

    const now = new Date();
    const from = keep ? IMAGE_LIFECYCLE.active : IMAGE_LIFECYCLE.kept;
    const to = keep ? IMAGE_LIFECYCLE.kept : IMAGE_LIFECYCLE.active;
    const changedIds = images.filter(image => image.lifecycle === from).map(image => image.id);
    if (changedIds.length > 0) {
      const where: Prisma.GeneratedImageWhereInput = {
        id: { in: changedIds }, userId, status: 'completed', lifecycle: from,
        imageUrl: { not: '' },
        ...(!keep ? { galleryGroupId: null } : {}),
      };
      const updated = await tx.generatedImage.updateMany({
        where,
        data: { lifecycle: to, keptAt: keep ? now : null, discardedAt: null },
      });
      if (updated.count !== changedIds.length) {
        throw new HttpError(409, 'Images changed while saving; reload before retrying');
      }
    }
    // Preserve existing kept timestamps and the established unique-result API.
    return images.map((image): KeepImageResult => ({
      id: image.id,
      kept: keep,
      lifecycle: to,
      keptAt: keep ? (image.lifecycle === IMAGE_LIFECYCLE.kept ? image.keptAt : now) : null,
    }));
  });
}

// Preview and execution must agree, including partially removed/crash-interrupted
// tombstones. Otherwise an administrator could see zero work and never retry IO.
function wasteCleanupWhere(now: number): Prisma.GeneratedImageWhereInput {
  const pendingRemoval: Prisma.GeneratedImageWhereInput = {
    status: 'completed', lifecycle: IMAGE_LIFECYCLE.discarded, galleryGroupId: null,
    OR: [{ imageUrl: { not: '' } }, { thumbnailUrl: { not: '' } }],
  };
  return { OR: [wasteImageWhere(now), pendingRemoval] };
}
export async function previewWasteImages(now = Date.now()): Promise<WasteImagePreview> {
  const where = wasteCleanupWhere(now);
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
  const candidates = wasteCleanupWhere(now);
  const images = await prisma.generatedImage.findMany({
    where: candidates,
    take: WASTE_IMAGE_CLEANUP_LIMIT,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, imageUrl: true, thumbnailUrl: true, storageDir: true,
      lifecycle: true, discardedAt: true,
    },
  });

  let discarded = 0;
  let failed = 0;
  let skipped = 0;
  for (const image of images) {
    try {
      // Commit the claim BEFORE touching files. Keep and group assignment use
      // lifecycle predicates, so whichever transaction wins excludes the other.
      const snapshot: Prisma.GeneratedImageWhereInput = {
        id: image.id, imageUrl: image.imageUrl, thumbnailUrl: image.thumbnailUrl,
        storageDir: image.storageDir,
      };
      const claimed = await prisma.generatedImage.updateMany({
        where: { AND: [snapshot, candidates], lifecycle: image.lifecycle },
        data: {
          lifecycle: IMAGE_LIFECYCLE.discarded,
          discardedAt: image.discardedAt || new Date(now),
          keptAt: null,
          isPublic: false,
        },
      });
      if (claimed.count !== 1) {
        skipped += 1;
        continue;
      }

      const storageDirectory = await resolveImageStorageDirectory(image.storageDir, [image.imageUrl, image.thumbnailUrl]);
      const removal = await getImageStorage(storageDirectory).remove([image.imageUrl, image.thumbnailUrl]);
      if (removal.failedPaths.length > 0) {
        // Some paths may already be gone. Keep the hidden tombstone and original
        // paths for a later retry; never restore active/kept or public visibility.
        failed += 1;
        continue;
      }
      const updated = await prisma.generatedImage.updateMany({
        where: { ...snapshot, status: 'completed', lifecycle: IMAGE_LIFECYCLE.discarded, galleryGroupId: null },
        data: { imageUrl: '', thumbnailUrl: '' },
      });
      if (updated.count === 1) discarded += 1;
      else skipped += 1; // Another cleanup may have completed the same tombstone.
    } catch {
      // A committed claim survives IO/metadata failure and process interruption.
      failed += 1;
    }
  }
  return { scanned: images.length, discarded, failed, skipped };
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
