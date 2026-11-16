import { Router, Response } from 'express';
import { isPersonalEdition } from '../config/applicationEdition';
import { body, param, query } from 'express-validator';
import { Prisma } from '@prisma/client';
import rateLimit from 'express-rate-limit';
import { randomUUID } from 'crypto';
import { prisma } from '../utils/prisma';
import { asyncHandler } from '../utils/asyncHandler';
import { handleValidationErrors } from '../middleware/validation';
import { requireUserPermission, userAuthMiddleware, UserAuthRequest } from '../middleware/auth';
import { HttpError } from '../utils/httpError';
import { imageUrlForAccess, thumbnailUrlForAccess } from '../services/imageAccess';
import { videoUrlForAccess } from '../services/videoAccess';
import { videoArchiveExcludedIds } from '../services/videoArchivePolicy';
import { IMAGE_LIFECYCLE } from '../services/imageLifecycle';
import { encodeGalleryCursor, galleryCursorWhere, galleryFilters, galleryFilterValidation, validGalleryCursor, type GalleryFilters } from '../services/galleryQuery';

export const galleryRouter = Router();
galleryRouter.use(userAuthMiddleware);

const MAX_IMAGES_PER_GROUP = 50;
const MAX_GROUP_NAME_LENGTH = 80;
const GALLERY_RETENTION_DAYS = 7;

export function galleryWindowStart(now = new Date()): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (GALLERY_RETENTION_DAYS - 1));
  return start;
}

const assetsQueryValidation = [
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('limit must be between 1 and 100').toInt(),
  query('search').optional().isString().trim().isLength({ max: 200 }).withMessage('search is too long'),
  query('cursor').optional().custom(validGalleryCursor).withMessage('游标格式无效'),
  query('favorite').optional().isBoolean().withMessage('favorite must be a boolean').toBoolean(),
  ...galleryFilterValidation,
];

const galleryQueryValidation = [
  ...assetsQueryValidation,
  query('mediaType').optional().isIn(['image', 'video']).withMessage('mediaType must be image or video'),
  query('page').optional().isInt({ min: 1, max: 100_000 }).withMessage('page must be a positive integer').toInt(),
  query('mine').optional().isBoolean().withMessage('mine must be a boolean').toBoolean(),
  query('ownerId').optional().isString().bail().matches(/^(?:unassigned|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i).withMessage('ownerId must be a UUID or unassigned'),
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

const favoriteRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7' as const,
  legacyHeaders: false,
  message: { error: 'Too many favorite changes; try again later' },
});

function selectForOwner(userId: string) {
  return {
    ...GALLERY_SELECT,
    favorites: { where: { visitorId: userId }, select: { id: true } },
  } as const;
}

function withFavoriteState<T extends {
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
    imageUrl: imageUrlForAccess(image),
    thumbnailUrl: thumbnailUrlForAccess(image),
    kept: image.lifecycle === IMAGE_LIFECYCLE.kept,
    isFavorite: favorites.length > 0,
  };
}

function favoriteWhere(userId: string, value: unknown): Prisma.GeneratedImageWhereInput {
  return value === true || value === 'true' ? { favorites: { some: { visitorId: userId } } } : {};
}

function imageWhereFor(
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
    AND: [galleryFilters(queryValue),
      ...(ownerId ? [{ userId: ownerId === 'unassigned' ? null : ownerId }] : []),
      ...(typeof queryValue.tag === 'string' && queryValue.tag ? [{ tags: { contains: queryValue.tag } }] : [])],
    ...favoriteWhere(userId, queryValue.favorite),
  };
}

function videoWhereFor(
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
    videoUrl: { startsWith: '/videos/' },
    archiveReviewRequired: false,
    ...(videoArchiveExcludedIds.length ? { id: { notIn: videoArchiveExcludedIds } } : {}),
    createdAt: { gte: galleryWindowStart() },
    ...(filters.length ? { AND: filters } : {}),
  };
}

const groupCreateValidation = [
  body('name').optional().isString().trim().isLength({ min: 1, max: MAX_GROUP_NAME_LENGTH })
    .withMessage(`name must contain 1 to ${MAX_GROUP_NAME_LENGTH} characters`),
  body('imageIds').isArray({ min: 2, max: MAX_IMAGES_PER_GROUP })
    .withMessage(`imageIds must contain 2 to ${MAX_IMAGES_PER_GROUP} IDs`),
  body('imageIds.*').isUUID().withMessage('imageIds must contain UUIDs'),
  body('imageIds').custom(value => Array.isArray(value) && new Set(value).size === value.length)
    .withMessage('imageIds must not contain duplicates'),
  body('coverImageId').optional().isUUID().withMessage('coverImageId must be a UUID'),
  body().custom((value: unknown) => {
    const payload = value as { imageIds?: string[]; coverImageId?: string };
    if (payload.coverImageId && !payload.imageIds?.includes(payload.coverImageId)) {
      throw new Error('coverImageId must be included in imageIds');
    }
    return true;
  }),
];

const groupUpdateValidation = [
  param('groupId').isUUID().withMessage('groupId must be a UUID'),
  body().custom(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('request body must be an object');
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length < 1 || entries.length > 2 || entries.some(([key]) => !['name', 'coverImageId'].includes(key))) {
      throw new Error('update name and/or coverImageId only');
    }
    return true;
  }),
  body('name').optional().isString().trim().isLength({ min: 1, max: MAX_GROUP_NAME_LENGTH })
    .withMessage(`name must contain 1 to ${MAX_GROUP_NAME_LENGTH} characters`),
  body('coverImageId').optional().isUUID().withMessage('coverImageId must be a UUID'),
];

// Deliberately saved personal assets are independent of public gallery access and its window.
galleryRouter.get(
  '/assets',
  requireUserPermission('canUseWorkspace'),
  assetsQueryValidation,
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const userId = req.userId!;
    const limit = typeof req.query.limit === 'number' ? req.query.limit : 20;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const where: Prisma.GeneratedImageWhereInput = {
      userId,
      status: 'completed',
      lifecycle: IMAGE_LIFECYCLE.kept,
      AND: [galleryFilters(req.query)],
      ...favoriteWhere(userId, req.query.favorite),
      ...(typeof req.query.tag === 'string' && req.query.tag ? { tags: { contains: req.query.tag } } : {}),
    };
    const cursorWhere = await galleryCursorWhere(cursor, id => prisma.generatedImage.findFirst({ where: { AND: [where, { id }] }, select: { id: true, createdAt: true } }));

    const [items, total] = await Promise.all([
      prisma.generatedImage.findMany({
        where: { AND: [where, cursorWhere] },
        take: limit + 1,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: selectForOwner(userId),
      }),
      prisma.generatedImage.count({ where }),
    ]);

    res.json({
      items: items.slice(0, limit).map(item => withFavoriteState(item, userId)),
      total,
      nextCursor: items.length > limit ? encodeGalleryCursor(items[limit - 1]) : null,
    });
  }),
);

galleryRouter.use(requireUserPermission('canUseGallery'));

// Aggregate all visible images, including custom groups, before any image pagination.
galleryRouter.get(
  '/folders',
  galleryQueryValidation,
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const userId = req.userId!;
    if (req.query.mediaType === 'video') {
      const counts = await prisma.generatedVideo.groupBy({
        by: ['userId'],
        where: videoWhereFor(userId, req.query),
        _count: { _all: true },
      });
      const ownerIds = counts.map(folder => folder.userId);
      const owners = ownerIds.length ? await prisma.user.findMany({
        where: { id: { in: ownerIds } },
        select: { id: true, username: true },
      }) : [];
      const names = new Map(owners.map(owner => [owner.id, owner.username]));
      const folders = counts.map(folder => ({
        ownerId: folder.userId,
        ownerName: names.get(folder.userId) || '未知用户',
        imageCount: folder._count._all,
        isMine: folder.userId === userId,
      }));
      res.json({ folders, total: folders.reduce((sum, folder) => sum + folder.imageCount, 0) });
      return;
    }
    const counts = await prisma.generatedImage.groupBy({
      by: ['userId'],
      where: imageWhereFor(userId, req.query),
      _count: { _all: true },
    });
    const ownerIds = counts.flatMap(folder => folder.userId ? [folder.userId] : []);
    const owners = ownerIds.length ? await prisma.user.findMany({
      where: { id: { in: ownerIds } },
      select: { id: true, username: true },
    }) : [];
    const names = new Map(owners.map(owner => [owner.id, owner.username]));
    const folders = counts.map(folder => ({
      ownerId: folder.userId,
      ownerName: folder.userId ? names.get(folder.userId) || '未知用户' : '未知用户',
      imageCount: folder._count._all,
      isMine: folder.userId === userId,
    }));
    folders.sort((left, right) => {
      if (left.ownerId === null) return right.ownerId === null ? 0 : 1;
      if (right.ownerId === null) return -1;
      return left.ownerName.localeCompare(right.ownerName, 'zh-CN', { numeric: true, sensitivity: 'base' })
        || left.ownerId.localeCompare(right.ownerId);
    });
    res.json({ folders, total: folders.reduce((sum, folder) => sum + folder.imageCount, 0) });
  }),
);


galleryRouter.get(
  '/videos',
  galleryQueryValidation,
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const userId = req.userId!;
    const limit = typeof req.query.limit === 'number' ? req.query.limit : 20;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const where = videoWhereFor(userId, req.query);

    const cursorWhere = await galleryCursorWhere(cursor, id => prisma.generatedVideo.findFirst({ where: { AND: [where, { id }] }, select: { id: true, createdAt: true } }));

    const [videos, total] = await Promise.all([
      prisma.generatedVideo.findMany({
        where: { AND: [where, cursorWhere] },
        take: limit + 1,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          userId: true,
          prompt: true,
          provider: true,
          model: true,
          width: true,
          height: true,
          numFrames: true,
          frameRate: true,
          createdAt: true,
          videoUrl: true,
          user: { select: { username: true } },
        },
      }),
      prisma.generatedVideo.count({ where }),
    ]);
    const hasMore = videos.length > limit;
    const items = videos.slice(0, limit).map(video => {
      const { user, ...item } = video;
      return {
        ...item,
        videoUrl: videoUrlForAccess(video),
        ownerName: user?.username || '未知用户',
        isMine: video.userId === userId,
      };
    });
    res.json({
      items,
      total,
      nextCursor: hasMore ? encodeGalleryCursor(videos[limit - 1]) : null,
    });
  }),
);

galleryRouter.get(
  '/',
  galleryQueryValidation,
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const userId = req.userId!;
    const page = typeof req.query.page === 'number' ? req.query.page : 1;
    const limit = typeof req.query.limit === 'number' ? req.query.limit : 20;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const baseWhere = imageWhereFor(userId, req.query);
    const where: Prisma.GeneratedImageWhereInput = { ...baseWhere, galleryGroupId: null };
    const cursorWhere = await galleryCursorWhere(cursor, id => prisma.generatedImage.findFirst({ where: { AND: [where, { id }] }, select: { id: true, createdAt: true } }));

    const [items, total] = await Promise.all([
      prisma.generatedImage.findMany({
        where: { AND: [where, cursorWhere] },
        take: limit + 1,
        ...(!cursor ? { skip: (page - 1) * limit } : {}),
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: selectForOwner(userId),
      }),
      prisma.generatedImage.count({ where }),
    ]);

    const nextCursor = items.length > limit ? encodeGalleryCursor(items[limit - 1]) : null;
    res.json({
      items: items.slice(0, limit).map(item => withFavoriteState(item, userId)),
      total,
      page,
      totalPages: Math.ceil(total / limit),
      nextCursor,
    });
  }),
);

galleryRouter.get(
  '/groups',
  galleryQueryValidation,
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const userId = req.userId!;
    const where = imageWhereFor(userId, req.query);
    const groups = await prisma.galleryGroup.findMany({
      where: { images: { some: where } },
      orderBy: { updatedAt: 'desc' },
      include: {
        images: {
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: selectForOwner(userId),
        },
      },
    });
    res.json(groups.map(group => {
      const images = group.images.map(image => withFavoriteState(image, userId));
      const cover = images.find(image => image.id === group.coverImageId) || images[0];
      return {
        id: group.id,
        name: group.name,
        coverImageId: cover?.id || null,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
        imageCount: images.length,
        isMine: group.userId === userId,
        cover,
        images,
      };
    }));
  }),
);

galleryRouter.post(
  '/groups',
  groupCreateValidation,
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const { imageIds, name, coverImageId } = req.body as {
      imageIds: string[];
      name?: string;
      coverImageId?: string;
    };
    const groupId = randomUUID();
    const group = await prisma.$transaction(async tx => {
      const images = await tx.generatedImage.findMany({
        where: {
          id: { in: imageIds },
          userId: req.userId!,
          status: 'completed',
          lifecycle: { not: IMAGE_LIFECYCLE.discarded },
          createdAt: { gte: galleryWindowStart() },
          galleryGroupId: null,
        },
        select: { id: true },
      });
      if (images.length !== imageIds.length) {
        throw new HttpError(409, 'One or more images are unavailable or already grouped');
      }

      const created = await tx.galleryGroup.create({
        data: {
          id: groupId,
          userId: req.userId!,
          name: name || 'Untitled group',
          coverImageId: coverImageId || imageIds[0],
        },
      });
      const assignment = await tx.generatedImage.updateMany({
        where: {
          id: { in: imageIds },
          userId: req.userId!,
          status: 'completed',
          lifecycle: { not: IMAGE_LIFECYCLE.discarded },
          createdAt: { gte: galleryWindowStart() },
          galleryGroupId: null,
        },
        data: {
          galleryGroupId: groupId,
          lifecycle: IMAGE_LIFECYCLE.kept,
          keptAt: new Date(),
          discardedAt: null,
        },
      });
      if (assignment.count !== imageIds.length) {
        throw new HttpError(409, 'One or more images changed while the group was being created');
      }
      return created;
    });
    res.status(201).json(group);
  }),
);

galleryRouter.patch(
  '/groups/:groupId',
  groupUpdateValidation,
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const group = await prisma.galleryGroup.findFirst({
      where: { id: req.params.groupId, userId: req.userId! },
      select: { id: true },
    });
    if (!group) throw new HttpError(404, 'Gallery group not found');

    const data: { name?: string; coverImageId?: string } = {};
    if (typeof req.body.name === 'string') data.name = req.body.name;
    if (typeof req.body.coverImageId === 'string') {
      const cover = await prisma.generatedImage.findFirst({
        where: {
          id: req.body.coverImageId,
          userId: req.userId!,
          galleryGroupId: group.id,
          status: 'completed',
        },
        select: { id: true },
      });
      if (!cover) throw new HttpError(400, 'coverImageId must belong to this group');
      data.coverImageId = cover.id;
    }

    const updated = await prisma.galleryGroup.update({ where: { id: group.id }, data });
    res.json(updated);
  }),
);

galleryRouter.delete(
  '/groups/:groupId',
  param('groupId').isUUID().withMessage('groupId must be a UUID'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const group = await prisma.galleryGroup.findFirst({
      where: { id: req.params.groupId, userId: req.userId! },
      select: { id: true },
    });
    if (!group) throw new HttpError(404, 'Gallery group not found');
    await prisma.$transaction([
      prisma.generatedImage.updateMany({
        where: { userId: req.userId!, galleryGroupId: group.id },
        data: { galleryGroupId: null },
      }),
      prisma.galleryGroup.delete({ where: { id: group.id } }),
    ]);
    res.json({ success: true });
  }),
);

interface StudyRecord {
  prompt?: unknown;
  negPrompt?: unknown;
  provider?: unknown;
  model?: unknown;
  mode?: unknown;
  referenceUrl?: unknown;
  referenceRetained?: unknown;
}

function studyFromPayload(value: string | null | undefined): StudyRecord {
  try {
    const parsed = JSON.parse(value || '{}') as { study?: StudyRecord };
    return parsed.study && typeof parsed.study === 'object' ? parsed.study : {};
  } catch {
    return {};
  }
}

galleryRouter.get(
  '/:id/study',
  param('id').isUUID().withMessage('id must be a UUID'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const userId = req.userId!;
    const image = await prisma.generatedImage.findFirst({
      where: {
        id: req.params.id,
        status: 'completed',
        ...(isPersonalEdition() ? { userId } : { isPublic: true }),
        lifecycle: { not: IMAGE_LIFECYCLE.discarded },
      },
      select: { id: true, prompt: true, negPrompt: true, provider: true, model: true, mode: true, quality: true, style: true, width: true, height: true, isPublic: true, accessToken: true, jobPayload: true },
    });
    if (!image) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const study = studyFromPayload(image.jobPayload);
    const referenceUrl = typeof study.referenceUrl === 'string' && study.referenceUrl.startsWith('/uploads/study-references/')
      ? study.referenceUrl
      : '';
    const readableReference = referenceUrl
      ? imageUrlForAccess({ imageUrl: referenceUrl, isPublic: image.isPublic, accessToken: image.accessToken })
      : '';
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      prompt: typeof study.prompt === 'string' && study.prompt ? study.prompt : image.prompt,
      negPrompt: typeof study.negPrompt === 'string' ? study.negPrompt : image.negPrompt,
      provider: typeof study.provider === 'string' && study.provider ? study.provider : image.provider,
      model: typeof study.model === 'string' && study.model ? study.model : image.model,
      mode: typeof study.mode === 'string' ? study.mode : image.mode,
      quality: image.quality,
      style: image.style,
      width: image.width,
      height: image.height,
      referenceUrl: readableReference,
      referenceAvailable: Boolean(readableReference) || study.referenceRetained === true,
      referenceShared: true,
      retained: Boolean(study.prompt) || Boolean(readableReference),
    });
  }),
);

galleryRouter.get(
  '/:id',
  param('id').isUUID().withMessage('id must be a UUID'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const userId = req.userId!;
    const image = await prisma.generatedImage.findFirst({
      where: {
        id: req.params.id,
        status: 'completed',
        ...(isPersonalEdition() ? { userId } : { isPublic: true }),
        lifecycle: { not: IMAGE_LIFECYCLE.discarded },
        createdAt: { gte: galleryWindowStart() },
      },
      select: selectForOwner(userId),
    });
    if (!image) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(withFavoriteState(image, userId));
  }),
);

galleryRouter.patch(
  '/:id/favorite',
  favoriteRateLimit,
  param('id').isUUID().withMessage('id must be a UUID'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const userId = req.userId!;
    const image = await prisma.generatedImage.findFirst({
      where: { id: req.params.id, status: 'completed', ...(isPersonalEdition() ? { userId } : { isPublic: true }), lifecycle: { not: IMAGE_LIFECYCLE.discarded } },
      select: { id: true },
    });
    if (!image) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const favorite = await prisma.galleryFavorite.findUnique({
      where: { imageId_visitorId: { imageId: image.id, visitorId: userId } },
      select: { id: true },
    });
    if (favorite) {
      await prisma.galleryFavorite.delete({ where: { id: favorite.id } });
      res.json({ isFavorite: false });
      return;
    }

    await prisma.galleryFavorite.create({ data: { imageId: image.id, visitorId: userId } });
    res.json({ isFavorite: true });
  }),
);
