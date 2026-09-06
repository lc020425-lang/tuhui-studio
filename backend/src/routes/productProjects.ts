import { Router } from 'express';
import { param, query } from 'express-validator';
import { authMiddleware, AuthRequest, requireUserPermission, userAuthMiddleware, UserAuthRequest } from '../middleware/auth';
import { handleValidationErrors } from '../middleware/validation';
import { asyncHandler } from '../utils/asyncHandler';
import { createProductProjectService, ProjectRecord } from '../services/productProjects';

function view(row: ProjectRecord) {
  return { ...row, productRules: JSON.parse(row.productRules) };
}

export function createProductProjectsRouter(service: ReturnType<typeof createProductProjectService>): Router {
  const router = Router();
  const admin = Router();
  admin.use(authMiddleware);
  admin.get('/', query('page').optional().isInt({ min: 1, max: 100000 }), query('pageSize').optional().isInt({ min: 1, max: 100 }), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
    const result = await service.list({ adminId: req.adminId }, Number(req.query.page || 1), Number(req.query.pageSize || 20));
    res.json({ ...result, items: result.items.map(view) });
  }));
  admin.get('/:id', param('id').isUUID(), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
    res.json(view(await service.get({ adminId: req.adminId }, req.params.id)));
  }));
  admin.put('/:id', param('id').isUUID(), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
    res.json(view((await service.update({ adminId: req.adminId }, req.params.id, req.body.revision, req.body))!));
  }));
  router.use('/admin', admin);
  router.use(userAuthMiddleware);
  router.get('/', query('page').optional().isInt({ min: 1, max: 100000 }), query('pageSize').optional().isInt({ min: 1, max: 100 }), handleValidationErrors, asyncHandler<UserAuthRequest>(async (req, res) => {
    const result = await service.list({ userId: req.userId, adminId: req.adminId }, Number(req.query.page || 1), Number(req.query.pageSize || 20));
    res.json({ ...result, items: result.items.map(view) });
  }));
  router.get('/:id', param('id').isUUID(), handleValidationErrors, asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(view(await service.get({ userId: req.userId, adminId: req.adminId }, req.params.id)));
  }));
  router.post('/', requireUserPermission('canUseWorkspace'), asyncHandler<UserAuthRequest>(async (req, res) => {
    res.status(201).json(view(await service.create({ userId: req.userId, adminId: req.adminId }, req.body)));
  }));
  router.put('/:id', requireUserPermission('canUseWorkspace'), param('id').isUUID(), handleValidationErrors, asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(view((await service.update({ userId: req.userId, adminId: req.adminId }, req.params.id, req.body.revision, req.body))!));
  }));
  return router;
}
