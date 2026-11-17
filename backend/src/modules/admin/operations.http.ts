import { Router, Response } from 'express';
import { body, query } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  executeMediaCleanup,
  normalizeCleanupScope,
  previewMediaCleanup,
  purgeNativeImageMemory,
} from '../../services/mediaRetention';
import { clearOutboundProxy, getOutboundProxyConfig, testOutboundProxy, updateOutboundProxy } from '../../services/outboundProxy';
import { getAdminStorageSummary } from './storage.service';

export function registerOperationsRoutes(adminRouter: Router): void {
  // 存储信息（只读）：当前生效的图片/视频目录、磁盘体积、进程内存与自动清理状态。
  adminRouter.get('/storage-info', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    res.json(await getAdminStorageSummary());
  }));

  adminRouter.get(
    '/waste-images',
    query('scope').optional().isIn(['policy', '24h', 'all_unkept']).withMessage('invalid cleanup scope'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      res.json(await previewMediaCleanup(normalizeCleanupScope(req.query.scope)));
    }),
  );

  adminRouter.post(
    '/waste-images/cleanup',
    body('scope').optional().isIn(['policy', '24h', 'all_unkept']).withMessage('invalid cleanup scope'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      res.json(await executeMediaCleanup({
        scope: normalizeCleanupScope(req.body?.scope),
        trigger: 'manual',
      }));
    }),
  );

  adminRouter.post('/memory/trim', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    res.json({ success: true, processMemory: purgeNativeImageMemory() });
  }));

  adminRouter.get('/outbound-proxy', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    res.json(await getOutboundProxyConfig());
  }));

  adminRouter.put(
    '/outbound-proxy',
    body('url').optional().isString().trim().isLength({ max: 2048 }).withMessage('url is too long'),
    body('username').optional().isString().trim().isLength({ max: 128 }).withMessage('username is too long'),
    body('password').optional().isString().isLength({ max: 256 }).withMessage('password is too long'),
    body('enabled').optional().isBoolean().withMessage('enabled must be a boolean').toBoolean(),
    body('clearPassword').optional().isBoolean().withMessage('clearPassword must be a boolean').toBoolean(),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      res.json(await updateOutboundProxy({
        url: req.body.url,
        username: req.body.username,
        password: req.body.password,
        enabled: req.body.enabled,
        clearPassword: req.body.clearPassword,
      }));
    }),
  );

  adminRouter.post(
    '/outbound-proxy/test',
    body('url').optional().isString().trim().isLength({ max: 2048 }).withMessage('url is too long'),
    body('username').optional().isString().trim().isLength({ max: 128 }).withMessage('username is too long'),
    body('password').optional().isString().isLength({ max: 256 }).withMessage('password is too long'),
    body('clearPassword').optional().isBoolean().withMessage('clearPassword must be a boolean').toBoolean(),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const hasDraft = req.body.url !== undefined
        || req.body.username !== undefined
        || req.body.password !== undefined
        || req.body.clearPassword !== undefined;
      res.json(await testOutboundProxy(hasDraft ? {
        url: req.body.url,
        username: req.body.username,
        password: req.body.password,
        clearPassword: req.body.clearPassword,
      } : undefined));
    }),
  );

  adminRouter.delete('/outbound-proxy', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    res.json(await clearOutboundProxy());
  }));
}
