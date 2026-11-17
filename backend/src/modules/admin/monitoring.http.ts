import { Router, Response } from 'express';
import { query } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { imageUrlForAccess } from '../../services/imageAccess';
import { getAiConcurrencyStatus } from '../../services/aiConcurrency';
import { queryCombinedGenerationLogs } from './logs.service';
import { realtimeMonitorService } from '../monitor/monitor.service';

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
    realtimeMonitorService.setConcurrencyLimit(getAiConcurrencyStatus().limit);
    const current = realtimeMonitorService.snapshot();
    if (current.recent.length < 5) {
      try {
        const [recentRows, providerConfigs] = await Promise.all([
          prisma.generatedImage.findMany({
            where: { status: { in: ['completed', 'failed'] } },
            orderBy: { createdAt: 'desc' },
            take: 40,
            include: { user: { select: { username: true, displayName: true } } },
          }),
          prisma.apiConfig.findMany({ select: { provider: true, displayName: true } }),
        ]);
        const labelMap = new Map(providerConfigs.map(c => [c.provider, c.displayName]));
        realtimeMonitorService.seedFromHistory(
          recentRows.map(row => {
            let diag: Record<string, unknown> = {};
            try {
              const parsed: unknown = JSON.parse(row.diagnostics || '{}');
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                diag = parsed as Record<string, unknown>;
              }
            } catch { /* ignore */ }
            const timings =
              diag.timings && typeof diag.timings === 'object' && !Array.isArray(diag.timings)
                ? (diag.timings as Partial<Record<'request' | 'generate' | 'download', number>>)
                : {};
            return {
              id: row.id,
              provider: row.provider,
              providerLabel: labelMap.get(row.provider) || undefined,
              model: row.model,
              userLabel: row.user?.displayName || row.user?.username || '用户',
              promptPreview: row.prompt?.slice(0, 120) || '',
              imageUrl: row.status === 'completed' ? imageUrlForAccess(row) : null,
              status: row.status === 'completed' ? ('completed' as const) : ('failed' as const),
              durationMs: row.duration || 0,
              attempt: row.attempts || (typeof diag.attempt === 'number' ? diag.attempt : 1),
              timings,
              failureCode: typeof diag.failure_code === 'string' ? diag.failure_code : (typeof diag.error_type === 'string' ? diag.error_type : null),
              failureScope: typeof diag.failure_scope === 'string' ? diag.failure_scope : null,
              statusCode: typeof diag.status_code === 'number' ? diag.status_code : null,
              retryable: diag.retryable === true,
              upscaled: diag.upscaled === true,
              publicError: typeof diag.public_error === 'string' ? diag.public_error : (row.error || null),
              rawError: typeof diag.raw_error === 'string' ? diag.raw_error : (row.error || null),
              startedAt: row.createdAt.toISOString(),
              finishedAt: (row.completedAt || row.createdAt).toISOString(),
            };
          }),
        );
      } catch {
        // Non-fatal in unit test mocks where generatedImage.findMany may not be stubbed for monitor
      }
    }
    res.json(realtimeMonitorService.snapshot());
  }));

  adminRouter.get('/monitor/realtime/:callId', asyncHandler<AuthRequest>(async (req, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const detail = realtimeMonitorService.getCallDetail(String(req.params.callId || '').trim());
    if (!detail) {
      res.status(404).json({ error: '未找到该调用的实时监控详情' });
      return;
    }
    res.json(detail);
  }));
}
