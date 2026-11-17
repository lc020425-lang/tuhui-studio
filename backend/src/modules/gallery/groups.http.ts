import type { Response, Router } from 'express';
import { body, param } from 'express-validator';
import { randomUUID } from 'crypto';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { handleValidationErrors } from '../../middleware/validation';
import type { UserAuthRequest } from '../../middleware/auth';
import { HttpError } from '../../utils/httpError';
import { IMAGE_LIFECYCLE } from '../../services/imageLifecycle';
import {
  galleryQueryValidation,
  galleryWindowStart,
  imageWhereFor,
  MAX_GROUP_NAME_LENGTH,
  MAX_IMAGES_PER_GROUP,
  selectForOwner,
  withFavoriteState,
} from './gallery.shared';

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

export function registerGalleryGroupRoutes(router: Router): void {
  router.get(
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

  router.post(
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

  router.patch(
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

  router.delete(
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
}
