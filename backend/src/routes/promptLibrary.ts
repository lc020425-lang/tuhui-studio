import { Router, Request, Response } from 'express';
import { query } from 'express-validator';
import rateLimit from 'express-rate-limit';
import { authMiddleware, userAuthMiddleware, requireUserPermission, AuthRequest } from '../middleware/auth';
import { body } from 'express-validator';
import { prisma } from '../utils/prisma';
import {
  defaultPromptLibraryFetchProxy,
  defaultPromptLibrarySources,
  normalizePromptLibraryFetchProxy,
  normalizePromptLibrarySources,
  PROMPT_LIBRARY_CONFIG_KEY,
  PROMPT_LIBRARY_FETCH_PROXY_KEY,
  promptLibraryService,
} from '../services/promptLibrary';
import { handleValidationErrors } from '../middleware/validation';
import { asyncHandler } from '../utils/asyncHandler';

export const promptLibraryRouter = Router();

const userPromptLibraryAuth = [userAuthMiddleware, requireUserPermission('canUseWorkspace')];

const refreshRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 6,
  standardHeaders: 'draft-7' as const,
  legacyHeaders: false,
  message: { error: '提示词库刷新过于频繁，请稍后再试' },
});

const searchValidation = [
  query('keyword').optional().isString().trim().isLength({ max: 200 }).withMessage('keyword must contain at most 200 characters'),
  query('source').optional().isString().trim().isLength({ max: 100 }).withMessage('source must contain at most 100 characters'),
  query('tags').optional().isString().isLength({ max: 500 }).withMessage('tags must contain at most 500 characters'),
  query('page').optional().isInt({ min: 1, max: 100_000 }).withMessage('page must be a positive integer').toInt(),
  query('pageSize').optional().isInt({ min: 1, max: 100 }).withMessage('pageSize must be from 1 to 100').toInt(),
];

function parseTags(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return Array.from(new Set(
    value.split(',').map(tag => tag.trim()).filter(Boolean),
  )).slice(0, 20);
}

async function sendPromptLibrary(req: Request, res: Response, forceRefresh: boolean) {
  const result = await promptLibraryService.search({
    keyword: typeof req.query.keyword === 'string' ? req.query.keyword : '',
    sourceId: typeof req.query.source === 'string' ? req.query.source : '',
    tags: parseTags(req.query.tags),
    page: typeof req.query.page === 'number' ? req.query.page : Number(req.query.page) || 1,
    pageSize: typeof req.query.pageSize === 'number' ? req.query.pageSize : Number(req.query.pageSize) || 20,
    forceRefresh,
  });
  res.json(result);
}

promptLibraryRouter.get(
  '/',
  ...userPromptLibraryAuth,
  ...searchValidation,
  handleValidationErrors,
  asyncHandler(async (req: Request, res: Response) => {
    await sendPromptLibrary(req, res, false);
  }),
);

promptLibraryRouter.post(
  '/refresh',
  ...userPromptLibraryAuth,
  refreshRateLimit,
  ...searchValidation,
  handleValidationErrors,
  asyncHandler(async (req: Request, res: Response) => {
    await sendPromptLibrary(req, res, true);
  }),
);

const sourceValidators = [
  body('sources').isArray({ min: 0, max: 50 }).withMessage('sources must contain at most 50 entries'),
  body('sources.*.id').optional().isString().matches(/^[a-z0-9][a-z0-9_-]{1,63}$/).withMessage('source id is invalid'),
  body('sources.*.name').isString().trim().isLength({ min: 1, max: 100 }).withMessage('source name is required'),
  body('sources.*.url').isURL({ protocols: ['http', 'https'], require_protocol: true }).withMessage('source URL must be HTTP(S)'),
  body('sources.*.homepage').optional({ nullable: true }).isURL({ protocols: ['http', 'https'], require_protocol: true }).withMessage('homepage must be HTTP(S)'),
  body('sources.*.enabled').optional().isBoolean().toBoolean(),
];

promptLibraryRouter.get('/admin/sources', authMiddleware, asyncHandler<AuthRequest>(async (_req, res) => {
  const configured = await promptLibraryService.loadConfiguredSources();
  res.json({
    sources: configured,
    defaults: defaultPromptLibrarySources(),
    fetchProxy: promptLibraryService.getFetchProxy(),
    fetchProxyDefault: defaultPromptLibraryFetchProxy(),
  });
}));

const fetchProxyValidators = [
  body('enabled').isBoolean().toBoolean(),
  body('prefix').optional({ nullable: true }).isString().trim().isLength({ max: 300 }).withMessage('prefix must contain at most 300 characters'),
];

promptLibraryRouter.put('/admin/sources', authMiddleware, ...sourceValidators, handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
  const sources = normalizePromptLibrarySources(req.body.sources);
  if (sources.length === 0) throw new Error('至少配置一个有效提示词来源');
  await prisma.siteConfig.upsert({
    where: { key: PROMPT_LIBRARY_CONFIG_KEY },
    update: { value: JSON.stringify(sources) },
    create: { key: PROMPT_LIBRARY_CONFIG_KEY, value: JSON.stringify(sources) },
  });
  promptLibraryService.setSources(sources);
  res.json({ success: true, sources, fetchProxy: promptLibraryService.getFetchProxy() });
}));

promptLibraryRouter.put('/admin/fetch-proxy', authMiddleware, ...fetchProxyValidators, handleValidationErrors, asyncHandler<AuthRequest>(async (req, res) => {
  const fetchProxy = normalizePromptLibraryFetchProxy({
    enabled: req.body.enabled,
    prefix: req.body.prefix,
  });
  await prisma.siteConfig.upsert({
    where: { key: PROMPT_LIBRARY_FETCH_PROXY_KEY },
    update: { value: JSON.stringify(fetchProxy) },
    create: { key: PROMPT_LIBRARY_FETCH_PROXY_KEY, value: JSON.stringify(fetchProxy) },
  });
  promptLibraryService.setFetchProxy(fetchProxy);
  res.json({ success: true, fetchProxy });
}));

promptLibraryRouter.post('/admin/refresh', authMiddleware, asyncHandler<AuthRequest>(async (_req, res) => {
  const result = await promptLibraryService.search({ forceRefresh: true, page: 1, pageSize: 1 });
  res.json({ success: true, sources: result.sources, total: result.total, partial: result.partial });
}));

