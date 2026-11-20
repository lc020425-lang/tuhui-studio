import { Router, Response } from 'express';
import { query } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { asyncHandler } from '../../utils/asyncHandler';
import { queryCombinedGenerationLogs } from './logs.service';
import { sharedMonitor } from '../monitor/sharedMonitor';

export function registerMonitoringRoutes(adminRouter: Router): void {
  adminRouter.get(
    '/logs',
    query('page').optional().isInt({ min: 1, max: 100_000 }).withMessage('page must be a positive integer').toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('limit must be between 1 and 100').toInt(),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const page = typeof req.query.page === 'number' ? req.query.page : 1;
      const limit = typeof req.query.limit === 'number' ? req.query.limit : 20;
      res.json(await queryCombinedGenerationLogs(page, limit));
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
