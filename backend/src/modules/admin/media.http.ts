import { imageArtifacts } from '../../services/imageArtifacts';
import { Router, Response } from 'express';
import { param } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { getImageStorage, resolveImageStorageDirectory } from '../../services/imageStorage';
import { HttpError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { getVideoStorage, resolveVideoStorageDirectory } from '../../services/videoStorage';

export function registerMediaRoutes(adminRouter: Router): void {
  adminRouter.delete(
    '/images/:id',
    param('id').isUUID().withMessage('id must be a UUID'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const image = await prisma.generatedImage.update({
        where: {
          id: req.params.id,
          status: { in: ['completed', 'failed', 'deleting'] },
        },
        data: { status: 'deleting', isPublic: false },
        select: { id: true, imageUrl: true, thumbnailUrl: true, storageDir: true },
      }).catch(async error => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
          const existing = await prisma.generatedImage.findUnique({
            where: { id: req.params.id },
            select: { status: true },
          });
          if (!existing) throw new HttpError(404, 'Not found');
          throw new HttpError(409, 'Image generation is still in progress');
        }
        throw error;
      });
      const storageDirectory = await resolveImageStorageDirectory(
        image.storageDir,
        imageArtifacts(image),
      );
      const removal = await getImageStorage(storageDirectory)
        .remove(imageArtifacts(image));
      if (removal.failedPaths.length > 0) {
        throw new HttpError(503, 'Unable to delete stored image files; retry the request');
      }
      await prisma.generatedImage.delete({ where: { id: req.params.id } }).catch(error => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') return;
        throw error;
      });
      res.json({ success: true });
    }),
  );

  adminRouter.delete(
    '/videos/:id',
    param('id').isUUID().withMessage('id must be a UUID'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const video = await prisma.generatedVideo.findUnique({
        where: { id: req.params.id },
        select: { id: true, userId: true, provider: true, model: true, status: true, videoUrl: true, storageDir: true },
      });
      if (!video) throw new HttpError(404, 'Not found');
      if (!['completed', 'failed'].includes(video.status)) {
        throw new HttpError(409, 'Video generation is still in progress');
      }
      if (video.videoUrl.startsWith('/videos/')) {
        const storageDirectory = await resolveVideoStorageDirectory(video.storageDir, video.videoUrl);
        if (!await getVideoStorage(storageDirectory).remove(video.videoUrl)) {
          throw new HttpError(503, 'Unable to delete stored video files; retry the request');
        }
      }
      await prisma.generatedVideo.delete({ where: { id: video.id } }).catch(error => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') return;
        throw error;
      });
      logger.info(
        `Video generation deleted by admin [${video.provider}] id=${video.id} adminId=${req.adminId || 'unknown'} userId=${video.userId} model=${video.model} status=${video.status}`,
      );
      res.json({ success: true });
    }),
  );

  adminRouter.get('/feedback', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    const items = await prisma.feedback.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, username: true, content: true, createdAt: true },
    });
    res.json({ items });
  }));

  adminRouter.delete(
    '/feedback/:id',
    param('id').isUUID().withMessage('id must be a UUID'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const existing = await prisma.feedback.findUnique({ where: { id: req.params.id }, select: { id: true } });
      if (!existing) throw new HttpError(404, 'Not found');
      await prisma.feedback.delete({ where: { id: req.params.id } });
      res.json({ success: true });
    }),
  );
}
