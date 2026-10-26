import { Router } from 'express';
import { param, query } from 'express-validator';
import { authMiddleware, AuthRequest, requireUserPermission, userAuthMiddleware, UserAuthRequest } from '../middleware/auth';
import { handleValidationErrors } from '../middleware/validation';
import { asyncHandler } from '../utils/asyncHandler';
import { createCreationSchemeService, SchemeRecord } from '../services/creationSchemes';

function view(row: SchemeRecord) { return { ...row, draft: JSON.parse(row.draft) }; }
export function createCreationSchemesRouter(service: ReturnType<typeof createCreationSchemeService>) {
  const router = Router();
  const admin = Router(); admin.use(authMiddleware);
  admin.get('/:id', param('id').isUUID(), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => res.json(view(await service.get({ adminId: req.adminId }, req.params.id)))));
  admin.put('/:id', param('id').isUUID(), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => res.json(view((await service.update({ adminId: req.adminId }, req.params.id, req.body))!))));
  router.use('/admin', admin);
  router.use(userAuthMiddleware);
  router.get('/', query('projectId').isUUID(), handleValidationErrors, asyncHandler<UserAuthRequest>(async (req, res) => res.json({ items: (await service.list({ userId: req.userId }, String(req.query.projectId))).map(view) })));
  router.get('/:id', param('id').isUUID(), handleValidationErrors, asyncHandler<UserAuthRequest>(async (req, res) => res.json(view(await service.get({ userId: req.userId }, req.params.id)))));
  router.post('/', requireUserPermission('canUseWorkspace'), asyncHandler<UserAuthRequest>(async (req, res) => res.status(201).json(view(await service.create({ userId: req.userId }, req.body)))));
  router.put('/:id', requireUserPermission('canUseWorkspace'), param('id').isUUID(), handleValidationErrors, asyncHandler<UserAuthRequest>(async (req, res) => res.json(view((await service.update({ userId: req.userId }, req.params.id, req.body))!))));
  return router;
}
