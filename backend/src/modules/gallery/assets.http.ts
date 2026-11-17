import type { Response, Router } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { handleValidationErrors } from '../../middleware/validation';
import { requireUserPermission, type UserAuthRequest } from '../../middleware/auth';
import { IMAGE_LIFECYCLE } from '../../services/imageLifecycle';
import { encodeGalleryCursor, galleryCursorWhere, galleryFilters } from '../../services/galleryQuery';
import {
  assetsQueryValidation,
  favoriteWhere,
  selectForOwner,
  withFavoriteState,
} from './gallery.shared';

/** Deliberately saved personal assets are independent of public gallery access and its 7-day window. */
export function registerGalleryAssetRoutes(router: Router): void {
  router.get(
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
      const cursorWhere = await galleryCursorWhere(cursor, id =>
        prisma.generatedImage.findFirst({ where: { AND: [where, { id }] }, select: { id: true, createdAt: true } }),
      );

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
}
