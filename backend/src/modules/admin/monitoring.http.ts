import { Router, Response } from 'express';
import { query } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  queryCombinedGenerationLogs,
  type AdminLogKindFilter,
  type AdminLogStatusFilter,
} from './logs.service';
import { sharedMonitor } from '../monitor/sharedMonitor';

export function registerMonitoringRoutes(adminRouter: Router): void {
  adminRouter.get(
    '/logs',
    query('page').optional().isInt({ min: 1, max: 100_000 }).withMessage('page must be a positive integer').toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('limit must be between 1 and 100').toInt(),
    query('kind').optional().isIn(['all', 'image', 'video']).withMessage('kind must be all, image, or video'),
    query('status').optional().isIn(['all', 'completed', 'failed', 'pending']).withMessage('status must be all, completed, failed, or pending'),
    query('q').optional().isString().trim().isLength({ max: 100 }).withMessage('q is too long'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const page = typeof req.query.page === 'number' ? req.query.page : 1;
      const limit = typeof req.query.limit === 'number' ? req.query.limit : 20;
      const rawKind = typeof req.query.kind === 'string' ? req.query.kind : 'all';
      const rawStatus = typeof req.query.status === 'string' ? req.query.status : 'all';
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const kind: AdminLogKindFilter = rawKind === 'image' || rawKind === 'video' ? rawKind : 'all';
      const status: AdminLogStatusFilter = rawStatus === 'completed' || rawStatus === 'failed' || rawStatus === 'pending'
        ? rawStatus
        : 'all';
      res.json(await queryCombinedGenerationLogs(page, limit, { kind, status, q }));
    }),
  );

  adminRouter.get('/monitor/realtime', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json((await sharedMonitor()).snapshot());
  }));

  adminRouter.get('/monitor/realtime/:callId', asyncHandler<AuthRequest>(async (req, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const id = String(req.params.callId || '').trim();
    const detail = (await sharedMonitor(id)).getCallDetail(id);
    if (!detail) {
      res.status(404).json({ error: '未找到该调用的实时监控详情' });
      return;
    }
    res.json(detail);
  }));
}
