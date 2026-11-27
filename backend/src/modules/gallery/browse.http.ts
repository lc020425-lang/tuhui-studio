import type { Response, Router } from 'express';
import { param, query } from 'express-validator';
import { Prisma } from '@prisma/client';
import rateLimit from 'express-rate-limit';
import { isPersonalEdition } from '../../config/applicationEdition';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { asyncHandler } from '../../utils/asyncHandler';
import { handleValidationErrors } from '../../middleware/validation';
import type { UserAuthRequest } from '../../middleware/auth';
import { imageUrlForAccess } from '../../services/imageAccess';
import { videoUrlForAccess } from '../../services/videoAccess';
import { IMAGE_LIFECYCLE } from '../../services/imageLifecycle';
import { encodeGalleryCursor, galleryCursorWhere, galleryFilters } from '../../services/galleryQuery';
import {
  buildGalleryProviderOptions,
  favoriteWhere,
  galleryQueryValidation,
  galleryWindowStart,
  imageWhereFor,
  selectForOwner,
  videoWhereFor,
  withFavoriteState,
  withoutProviderModelFilter,
} from './gallery.shared';

const favoriteRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7' as const,
  legacyHeaders: false,
  message: { error: 'Too many favorite changes; try again later' },
});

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

export function registerGalleryFilterRoutes(router: Router): void {
  // Returns distinct channels and their corresponding models for the current gallery scope,
  // ignoring active provider/model filters so users can switch channels without resetting first.
  router.get(
    '/filters',
    ...galleryQueryValidation,
    query('assetsOnly').optional().isBoolean().withMessage('assetsOnly must be a boolean').toBoolean(),
    handleValidationErrors,
    asyncHandler<UserAuthRequest>(async (req, res: Response) => {
      const userId = req.userId!;
      const rawAssetsOnly: unknown = req.query.assetsOnly;
      const assetsOnly = rawAssetsOnly === true || rawAssetsOnly === 'true' || rawAssetsOnly === '1';
      if (assetsOnly) {
        if (!req.userPermissions?.canUseWorkspace) {
          throw new HttpError(403, 'You do not have permission to access workspace assets');
        }
        const scopeQuery = withoutProviderModelFilter(req.query as Record<string, unknown>);
        const where: Prisma.GeneratedImageWhereInput = {
          userId,
          status: 'completed',
          lifecycle: IMAGE_LIFECYCLE.kept,
          AND: [galleryFilters(scopeQuery)],
          ...favoriteWhere(userId, req.query.favorite),
          ...(typeof req.query.tag === 'string' && req.query.tag ? { tags: { contains: req.query.tag } } : {}),
        };
        const grouped = await prisma.generatedImage.groupBy({
          by: ['provider', 'model'],
          where,
          _count: { _all: true },
        });
        res.json({ providers: await buildGalleryProviderOptions(grouped) });
        return;
      }

      if (!req.userPermissions?.canUseGallery) {
        throw new HttpError(403, 'You do not have permission to access gallery');
      }
      const scopeQuery = withoutProviderModelFilter(req.query as Record<string, unknown>);
      if (req.query.mediaType === 'video') {
        const grouped = await prisma.generatedVideo.groupBy({
          by: ['provider', 'model'],
          where: videoWhereFor(userId, scopeQuery),
          _count: { _all: true },
        });
        res.json({ providers: await buildGalleryProviderOptions(grouped) });
        return;
      }
      const grouped = await prisma.generatedImage.groupBy({
        by: ['provider', 'model'],
        where: imageWhereFor(userId, scopeQuery),
        _count: { _all: true },
      });
      res.json({ providers: await buildGalleryProviderOptions(grouped) });
    }),
  );
}

export function registerGalleryCollectionRoutes(router: Router): void {
  // Aggregate all visible images, including custom groups, before any image pagination.
  router.get(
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

  router.get(
    '/videos',
    galleryQueryValidation,
    handleValidationErrors,
    asyncHandler<UserAuthRequest>(async (req, res: Response) => {
      const userId = req.userId!;
      const limit = typeof req.query.limit === 'number' ? req.query.limit : 20;
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const where = videoWhereFor(userId, req.query);

      const cursorWhere = await galleryCursorWhere(cursor, id =>
        prisma.generatedVideo.findFirst({ where: { AND: [where, { id }] }, select: { id: true, createdAt: true } }),
      );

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

  router.get(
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
      const cursorWhere = await galleryCursorWhere(cursor, id =>
        prisma.generatedImage.findFirst({ where: { AND: [where, { id }] }, select: { id: true, createdAt: true } }),
      );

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
}

export function registerGalleryItemRoutes(router: Router): void {
  router.get(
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
        select: {
          id: true,
          prompt: true,
          negPrompt: true,
          provider: true,
          model: true,
          mode: true,
          quality: true,
          style: true,
          width: true,
          height: true,
          isPublic: true,
          accessToken: true,
          jobPayload: true,
        },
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

  router.get(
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

  router.patch(
    '/:id/favorite',
    favoriteRateLimit,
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
}
