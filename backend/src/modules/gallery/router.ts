import { Router } from 'express';
import { requireUserPermission, userAuthMiddleware } from '../../middleware/auth';
import { registerGalleryAssetRoutes } from './assets.http';
import { registerGalleryCollectionRoutes, registerGalleryFilterRoutes, registerGalleryItemRoutes } from './browse.http';
import { registerGalleryGroupRoutes } from './groups.http';

export const galleryRouter = Router();
galleryRouter.use(userAuthMiddleware);
// Workspace-owned retained assets and filter options precede the gallery permission gate.
registerGalleryAssetRoutes(galleryRouter);
registerGalleryFilterRoutes(galleryRouter);
galleryRouter.use(requireUserPermission('canUseGallery'));
// Literal /folders, /videos and /groups mounts MUST precede /:id.
registerGalleryCollectionRoutes(galleryRouter);
registerGalleryGroupRoutes(galleryRouter);
registerGalleryItemRoutes(galleryRouter);
