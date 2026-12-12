import { query } from 'express-validator';
import { Prisma } from '@prisma/client';
import { isPersonalEdition } from '../../config/applicationEdition';
import { prisma } from '../../utils/prisma';
import { imageMaster } from '../../services/imageArtifacts';
import { imageUrlForAccess, thumbnailUrlForAccess } from '../../services/imageAccess';
import { IMAGE_LIFECYCLE } from '../../services/imageLifecycle';
import { readableProviderName } from '../../services/providerLabels';
import {
  galleryFilters,
  galleryFilterValidation,
  validGalleryCursor,
  type GalleryFilters,
} from '../../services/galleryQuery';

export interface GalleryModelOption {
  model: string;
  count: number;
}

export interface GalleryProviderOption {
  provider: string;
  providerLabel: string;
  count: number;
  models: GalleryModelOption[];
}

export const MAX_IMAGES_PER_GROUP = 50;
export const MAX_GROUP_NAME_LENGTH = 80;
const GALLERY_RETENTION_DAYS = 7;

export function galleryWindowStart(now = new Date()): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (GALLERY_RETENTION_DAYS - 1));
  return start;
}

export const assetsQueryValidation = [
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('limit must be between 1 and 100').toInt(),
  query('search').optional().isString().trim().isLength({ max: 200 }).withMessage('search is too long'),
  query('cursor').optional().custom(validGalleryCursor).withMessage('游标格式无效'),
  query('favorite').optional().isBoolean().withMessage('favorite must be a boolean').toBoolean(),
  ...galleryFilterValidation,
];

export const galleryQueryValidation = [
  ...assetsQueryValidation,
  query('mediaType').optional().isIn(['image', 'video']).withMessage('mediaType must be image or video'),
  query('page').optional().isInt({ min: 1, max: 100_000 }).withMessage('page must be a positive integer').toInt(),
  query('mine').optional().isBoolean().withMessage('mine must be a boolean').toBoolean(),
  query('ownerId')
    .optional()
    .isString()
    .bail()
    .matches(/^(?:unassigned|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
    .withMessage('ownerId must be a UUID or unassigned'),
];

const GALLERY_SELECT = {
  id: true,
  prompt: true,
  style: true,
  width: true,
  height: true,
  imageUrl: true,
  thumbnailUrl: true,
  provider: true,
  model: true,
  createdAt: true,
  lifecycle: true,
  keptAt: true,
  isPublic: true,
  accessToken: true,
  galleryGroupId: true,
  userId: true,
  tags: true,
  user: { select: { username: true } },
} as const;

export function selectForOwner(userId: string) {
  return {
    ...GALLERY_SELECT,
    favorites: { where: { visitorId: userId }, select: { id: true } },
  } as const;
}

export function withFavoriteState<T extends {
  id: string;
  favorites: Array<unknown>;
  isPublic: boolean;
  accessToken: string;
  imageUrl: string;
  thumbnailUrl: string;
  prompt: string;
  style: string;
  tags?: string;
  lifecycle: string;
  keptAt: Date | null;
  userId: string | null;
  user?: { username: string } | null;
}>(image: T, currentUserId: string) {
  const { favorites, isPublic: _isPublic, accessToken: _accessToken, user, tags: _tags, ...item } = image;
  return {
    ...item,
    ownerName: user?.username || '未知用户',
    isMine: image.userId === currentUserId,
    ...(image.userId === currentUserId && imageMaster(image.imageUrl, image.id) ? { masterAvailable: true } : {}),
    imageUrl: imageUrlForAccess(image),
    thumbnailUrl: thumbnailUrlForAccess(image),
    kept: image.lifecycle === IMAGE_LIFECYCLE.kept,
    isFavorite: favorites.length > 0,
  };
}

export function favoriteWhere(userId: string, value: unknown): Prisma.GeneratedImageWhereInput {
  return value === true || value === 'true' ? { favorites: { some: { visitorId: userId } } } : {};
}

export function imageWhereFor(
  userId: string,
  queryValue: GalleryFilters & { favorite?: unknown; mine?: unknown; ownerId?: unknown },
): Prisma.GeneratedImageWhereInput {
  const mine = queryValue.mine === true || queryValue.mine === 'true';
  const ownerId = typeof queryValue.ownerId === 'string' ? queryValue.ownerId : undefined;
  return {
    status: 'completed',
    ...(isPersonalEdition() ? { userId } : { isPublic: true }),
    lifecycle: { not: IMAGE_LIFECYCLE.discarded },
    createdAt: { gte: galleryWindowStart() },
    ...(mine ? { userId } : {}),
    // 与归属、公开窗口共同取交集，不能被日期或owner筛选覆盖。
    AND: [
      galleryFilters(queryValue),
      ...(ownerId ? [{ userId: ownerId === 'unassigned' ? null : ownerId }] : []),
      ...(typeof queryValue.tag === 'string' && queryValue.tag ? [{ tags: { contains: queryValue.tag } }] : []),
    ],
    ...favoriteWhere(userId, queryValue.favorite),
  };
}

export function videoWhereFor(
  userId: string,
  queryValue: GalleryFilters & { favorite?: unknown; ownerId?: unknown },
): Prisma.GeneratedVideoWhereInput {
  const favorite = queryValue.favorite === true || queryValue.favorite === 'true';
  const ownerId = typeof queryValue.ownerId === 'string' ? queryValue.ownerId : undefined;
  const { lifecycle, ...commonFilters } = galleryFilters(queryValue);
  const filters: Prisma.GeneratedVideoWhereInput[] = [commonFilters];
  if (lifecycle) filters.push({ id: { in: [] } });
  if (typeof queryValue.tag === 'string' && queryValue.tag) filters.push({ id: { in: [] } });
  if (ownerId) filters.push(ownerId === 'unassigned' ? { id: { in: [] } } : { userId: ownerId });
  if (favorite) filters.push({ id: { in: [] } });
  return {
    userId,
    status: 'completed',
    videoUrl: { not: '' },
    createdAt: { gte: galleryWindowStart() },
    ...(filters.length ? { AND: filters } : {}),
  };
}

export function withoutProviderModelFilter<T extends Record<string, unknown>>(queryValue: T): T {
  const { provider: _provider, model: _model, ...rest } = queryValue;
  return rest as T;
}

export async function buildGalleryProviderOptions(
  rows: Array<{ provider: string; model: string; _count: { _all: number } }>,
): Promise<GalleryProviderOption[]> {
  const grouped = new Map<string, { count: number; models: Map<string, number> }>();
  for (const row of rows) {
    const provider = typeof row.provider === 'string' ? row.provider.trim() : '';
    const model = typeof row.model === 'string' ? row.model.trim() : '';
    const count = row._count?._all || 0;
    if (!provider || count <= 0) continue;
    let bucket = grouped.get(provider);
    if (!bucket) {
      bucket = { count: 0, models: new Map() };
      grouped.set(provider, bucket);
    }
    bucket.count += count;
    if (model) {
      bucket.models.set(model, (bucket.models.get(model) || 0) + count);
    }
  }

  const providerIds = [...grouped.keys()];
  if (!providerIds.length) return [];

  const configs = typeof prisma.apiConfig?.findMany === 'function'
    ? await prisma.apiConfig.findMany({
        where: { provider: { in: providerIds } },
        select: { provider: true, displayName: true },
      })
    : [];
  const labelMap = new Map(configs.map(config => [config.provider, config.displayName]));

  return providerIds
    .map(provider => {
      const bucket = grouped.get(provider)!;
      const models: GalleryModelOption[] = [...bucket.models.entries()]
        .map(([model, count]) => ({ model, count }))
        .sort((a, b) => b.count - a.count || a.model.localeCompare(b.model));
      return {
        provider,
        providerLabel: readableProviderName(provider, labelMap.get(provider)),
        count: bucket.count,
        models,
      };
    })
    .sort((a, b) => b.count - a.count || a.providerLabel.localeCompare(b.providerLabel, 'zh-CN', { sensitivity: 'base' }));
}
