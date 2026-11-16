import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import { body, param, query } from 'express-validator';
import {
  authMiddleware,
  AuthRequest,
  USER_PERMISSION_KEYS,
  USER_PERMISSION_SELECT,
  UserPermissions,
  userPermissionsFromRecord,
} from '../middleware/auth';
import { handleValidationErrors } from '../middleware/validation';
import { prisma } from '../utils/prisma';
import { asyncHandler } from '../utils/asyncHandler';
import { logger } from '../utils/logger';
import {
  getImageStorage,
  getUploadDirectory,
  resolveImageStorageDirectory,
  setUploadDirectory,
  storageDirectoryForRecord,
} from '../services/imageStorage';
import path from 'path';
import { promises as fs } from 'fs';
import { HttpError } from '../utils/httpError';
import { environment } from '../config/environment';
import { editionAllowsUsername, isPersonalEdition } from '../config/applicationEdition';
import { readableProviderName } from '../services/providerLabels';
import { resolvePaidImageReview } from '../services/paidImageReview';
import { claimImageForHardDeletion } from '../services/paidCleanupGuard';
import { isVideoArchiveOnReviewHold, isLocalVideoUrl, videoArchiveNotice, videoMediaState, videoNeedsReview } from '../services/videoArchivePolicy';
import { paidImageProtectionEnabled } from '../services/paidImageRuntime';
import { siteConfigRevision } from '../services/siteConfigRevision';
import { assertPersistentMediaRoot } from '../services/persistentMediaRoot';
import { ACCOUNT_CLEANUP_PREFIX, AccountTransferRequiredError, deleteAccount, getAccountDeletionOptions } from '../services/accountDeletion';
import { imageUrlForAccess, thumbnailUrlForAccess } from '../services/imageAccess';
import { videoUrlForAccess } from '../services/videoAccess';
import {
  decryptSiteConfigSecret,
  encryptSiteConfigSecret,
  IMAGE_HOSTING_KEYS,
  MULTIMODAL_MODEL_KEYS,
  TEXT_MODEL_KEYS,
  WEB_SEARCH_KEYS,
} from '../utils/siteConfigSecret';
import { isCustomProviderName, isSupportedProvider, normalizeProviderName } from '../services/aiProviders';
import { randomUUID } from 'crypto';
import { generateProductSuiteTemplates, ProductSuitePromptItem } from '../services/visionPrompt';
import { setAiConcurrencyLimit } from '../services/aiConcurrency';
import { publishGenerationConcurrency } from '../queue/concurrencyChannel';
import {
  getVideoStorage,
  getVideoUploadDirectory,
  resolveVideoStorageDirectory,
  setVideoUploadDirectory,
} from '../services/videoStorage';
import {
  isProductSuitePromptItem,
  isProductSubcategoryPreset,
  PRODUCT_SUITE_PLATFORMS,
  readProductSuiteReferenceImages,
  removeProductSuitePresetDirectory,
  removeProductSuiteReferenceImages,
  serializeProductCategoryPreset,
  serializeProductSuitePreset,
  storeProductSuiteReferenceImages,
} from '../services/productSuitePresets';
import {
  cleanupWasteImages,
  getKeepRateStats,
  previewWasteImages,
} from '../services/imageLifecycle';
import {
  clearOutboundProxy,
  getOutboundProxyConfig,
  testOutboundProxy,
  updateOutboundProxy,
} from '../services/outboundProxy';

export const adminRouter = Router();
adminRouter.use(authMiddleware);

const RETIRED_SITE_CONFIG_KEYS = new Set(['jev_api_key', 'clear_jev_api_key', 'agent_review_default']);

const SITE_CONFIG_KEYS = new Set([
  'site_name', 'site_desc', 'allow_public', 'max_daily_gen',
  'default_provider', 'default_model',
  'doubao_api_key', 'doubao_model', 'doubao_vision_model', 'doubao_base_url',
  'doubao_text_api_key', 'doubao_text_model', 'doubao_text_base_url',
  'doubao_vision_api_key', 'doubao_vision_base_url',
  'clear_doubao_api_key', 'clear_doubao_text_api_key', 'clear_doubao_vision_api_key',
  TEXT_MODEL_KEYS.apiKey, TEXT_MODEL_KEYS.model, TEXT_MODEL_KEYS.baseUrl, TEXT_MODEL_KEYS.clearApiKey,
  MULTIMODAL_MODEL_KEYS.apiKey, MULTIMODAL_MODEL_KEYS.model, MULTIMODAL_MODEL_KEYS.baseUrl, MULTIMODAL_MODEL_KEYS.clearApiKey,
  IMAGE_HOSTING_KEYS.apiKey, IMAGE_HOSTING_KEYS.clearApiKey,
  WEB_SEARCH_KEYS.provider, WEB_SEARCH_KEYS.apiKey, WEB_SEARCH_KEYS.clearApiKey, WEB_SEARCH_KEYS.baseUrl,
  'upload_dir', 'video_upload_dir',
  'login_rate_limit', 'generate_rate_limit', 'max_ai_concurrency',
  'announcement_enabled', 'announcement_title', 'announcement_content', 'announcement_revision',
  'product_understanding_enabled',
]);

const DEFAULT_IMAGE_MODEL_KEYS = ['default_provider', 'default_model'] as const;
const PRODUCT_SUITE_REGIONS = ['domestic', 'overseas'];
const MAX_USER_DAILY_GENERATION_QUOTA = 100_000;
const MAX_STATS_RANGE_DAYS = 366;

export function parseStatsRange(queryValue: Record<string, unknown>, defaultDays = 1) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const defaultStart = new Date(today);
  defaultStart.setDate(defaultStart.getDate() - (defaultDays - 1));
  const parseDay = (value: unknown, fallback: Date) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(fallback);
    const parsed = new Date(`${value}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? new Date(fallback) : parsed;
  };
  const start = parseDay(queryValue.start, defaultStart);
  const endDay = parseDay(queryValue.end, today);
  if (endDay < start) throw new HttpError(400, 'end must be on or after start');
  const days = Math.floor((endDay.getTime() - start.getTime()) / 86_400_000) + 1;
  if (days > MAX_STATS_RANGE_DAYS) throw new HttpError(400, `date range must not exceed ${MAX_STATS_RANGE_DAYS} days`);
  const endExclusive = new Date(endDay);
  endExclusive.setDate(endExclusive.getDate() + 1);
  const dayKey = (date: Date) => {
    const local = new Date(date);
    return [local.getFullYear(), String(local.getMonth() + 1).padStart(2, '0'), String(local.getDate()).padStart(2, '0')].join('-');
  };
  return { start, endDay, endExclusive, days, startKey: dayKey(start), endKey: dayKey(endDay), dayKey };
}

const statsRangeValidation = [
  query('start').optional().matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('start must be YYYY-MM-DD'),
  query('end').optional().matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('end must be YYYY-MM-DD'),
];

const MANAGED_USER_SELECT = {
  id: true,
  username: true,
  isActive: true,
  dailyGenerationQuota: true,
  imageExecution: true,
  createdAt: true,
  adminNote: { select: { note: true } },
  group: { select: { id: true, name: true } },
  ...USER_PERMISSION_SELECT,
} as const;

type ManagedUserRecord = {
  id: string;
  username: string;
  isActive: boolean;
  dailyGenerationQuota: number;
  imageExecution?: string | null;
  adminNote?: { note: string } | null;
  group?: { id: string; name: string } | null;
  createdAt: Date;
} & UserPermissions;

function serializeManagedUser(user: ManagedUserRecord) {
  return {
    id: user.id,
    username: user.username,
    isActive: user.isActive,
    dailyGenerationQuota: user.dailyGenerationQuota,
    imageExecution: 'server',
    adminNote: user.adminNote?.note || '',
    group: user.group || null,
    createdAt: user.createdAt,
    permissions: userPermissionsFromRecord(user),
  };
}

const presetFieldsValidator = [
  body('name').isString().trim().isLength({ min: 1, max: 80 }).withMessage('name must contain 1 to 80 characters'),
  body('region').isIn(PRODUCT_SUITE_REGIONS).withMessage('region must be domestic or overseas'),
  body('platform').isIn(PRODUCT_SUITE_PLATFORMS).withMessage('platform is not supported'),
  body('isActive').isBoolean().withMessage('isActive must be a boolean'),
  body('referenceImages').isArray({ min: 1, max: 4 }).withMessage('referenceImages must contain 1 to 4 images'),
  body('referenceImages.*').isString().withMessage('each reference image must be a string'),
  body('templates').isArray({ max: 12 }).withMessage('templates must contain at most 12 items'),
  body('templates.*').custom(isProductSuitePromptItem).withMessage('a template item is invalid'),
];

const categoryPresetFieldsValidator = [
  body('name').isString().trim().isLength({ min: 1, max: 60 }).withMessage('name must contain 1 to 60 characters'),
  body('isActive').isBoolean().withMessage('isActive must be a boolean'),
  body('templates').isArray({ min: 1, max: 12 }).withMessage('templates must contain 1 to 12 items'),
  body('templates.*').custom(isProductSuitePromptItem).withMessage('a template item is invalid'),
  body('subcategories')
    .optional()
    .isArray({ max: 30 }).withMessage('subcategories must contain at most 30 items')
    .bail()
    .custom(value => {
      if (!(value as unknown[]).every(isProductSubcategoryPreset)) {
        throw new Error('a subcategory or its template item is invalid');
      }
      const subcategories = value as Array<{ id: string; name: string }>;
      const ids = new Set(subcategories.map(item => item.id));
      const names = new Set(subcategories.map(item => item.name.trim().toLowerCase()));
      if (ids.size !== subcategories.length || names.size !== subcategories.length) {
        throw new Error('subcategory ids and names must be unique within a category');
      }
      return true;
    }),
];

function parseConfiguredModels(value: string): string[] {
  try {
    const models: unknown = JSON.parse(value);
    return Array.isArray(models) && models.every(model => typeof model === 'string')
      ? models
      : [];
  } catch {
    return [];
  }
}

async function validateDefaultImageModel(updates: Record<string, string>): Promise<void> {
  const updatesDefaultModel = DEFAULT_IMAGE_MODEL_KEYS.some(key => key in updates);
  if (!updatesDefaultModel) return;

  const existingConfigs = await prisma.siteConfig.findMany({
    where: { key: { in: [...DEFAULT_IMAGE_MODEL_KEYS] } },
    select: { key: true, value: true },
  });
  const existing = Object.fromEntries(existingConfigs.map(config => [config.key, config.value]));
  const submittedProvider = (updates.default_provider ?? existing.default_provider ?? '').trim();
  const submittedModel = (updates.default_model ?? existing.default_model ?? '').trim();

  if (!submittedProvider && !submittedModel) {
    updates.default_provider = '';
    updates.default_model = '';
    return;
  }
  if (!submittedProvider || !submittedModel) {
    throw new HttpError(400, 'Default provider and model must be configured together');
  }

  const provider = normalizeProviderName(submittedProvider);
  if (!isSupportedProvider(provider) && !isCustomProviderName(provider)) {
    throw new HttpError(400, `Default provider ${submittedProvider} is not supported`);
  }

  const providerConfig = await prisma.apiConfig.findUnique({
    where: { provider },
    select: { isActive: true, models: true },
  });
  if (!providerConfig?.isActive) {
    throw new HttpError(400, `Default provider ${provider} is not configured or enabled`);
  }

  const configuredModel = parseConfiguredModels(providerConfig.models)
    .find(model => model === submittedModel);
  if (!configuredModel) {
    throw new HttpError(400, `Model ${submittedModel} is not enabled for ${provider}`);
  }

  // Persist canonical provider names and the configured model spelling.
  updates.default_provider = provider;
  updates.default_model = configuredModel;
}

adminRouter.get(
  '/dashboard',
  ...statsRangeValidation,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const range = parseStatsRange(req.query as Record<string, unknown>);
    const createdAt = { gte: range.start, lt: range.endExclusive };
    // 用数据库聚合代替「全量查出再在内存里 filter」：记录数随生成量线性增长，
    // 这里只需要按状态计数，交给 PostgreSQL 做 group by 即可。
    const [imageStatusCounts, videoStatusCounts, todayImages, keptInRange, providers, recentImages, globalKeepRate] = await Promise.all([
      prisma.generatedImage.groupBy({ by: ['status'], where: { createdAt }, _count: { _all: true } }),
      prisma.generatedVideo.groupBy({ by: ['status'], where: { createdAt }, _count: { _all: true } }),
      prisma.generatedImage.count({ where: { createdAt: { gte: range.endDay, lt: range.endExclusive } } }),
      prisma.generatedImage.count({ where: { status: 'completed', lifecycle: 'kept', keptAt: { gte: range.start, lt: range.endExclusive } } }),
      prisma.apiConfig.findMany({ select: { provider: true, isActive: true, displayName: true } }),
      prisma.generatedImage.findMany({
        where: { createdAt }, take: 10, orderBy: { createdAt: 'desc' },
        select: { id: true, prompt: true, provider: true, status: true, createdAt: true, thumbnailUrl: true, imageUrl: true, isPublic: true, accessToken: true },
      }),
      getKeepRateStats(),
    ]);
    const PENDING_STATUSES = ['pending', 'running', 'queued', 'in_progress', 'processing'];
    const countByStatus = (rows: Array<{ status: string; _count: { _all: number } }>, statuses: string[]) =>
      rows.reduce((sum, row) => (statuses.includes(row.status) ? sum + row._count._all : sum), 0);
    const totalImages = imageStatusCounts.reduce((sum, row) => sum + row._count._all, 0);
    const totalVideos = videoStatusCounts.reduce((sum, row) => sum + row._count._all, 0);
    const providerLabels = new Map(providers.map(provider => [provider.provider, provider.displayName]));
    const imageSuccess = countByStatus(imageStatusCounts, ['completed']);
    const kept = keptInRange;
    const failed = countByStatus(imageStatusCounts, ['failed']) + countByStatus(videoStatusCounts, ['failed']);
    const pending = countByStatus(imageStatusCounts, PENDING_STATUSES) + countByStatus(videoStatusCounts, PENDING_STATUSES);
    res.json({
      range: { start: range.startKey, end: range.endKey, days: range.days },
      totalImages,
      todayImages,
      rangeSummary: {
        total: totalImages + totalVideos,
        imageSuccess,
        kept,
        failed,
        pending,
        keepRate: imageSuccess > 0 ? Math.round((kept / imageSuccess) * 10_000) / 100 : 0,
      },
      keepRate: globalKeepRate,
      providers,
      recentImages: recentImages.map(image => {
        const { isPublic: _isPublic, accessToken: _accessToken, ...item } = image;
        return { ...item, providerLabel: readableProviderName(image.provider, providerLabels.get(image.provider)), imageUrl: imageUrlForAccess(image), thumbnailUrl: thumbnailUrlForAccess(image) };
      }),
    });
  }),
);

adminRouter.get(
  '/usage/model-trends',
  ...statsRangeValidation,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const range = parseStatsRange(req.query as Record<string, unknown>);
    const [generated, keptRows, providerConfigs] = await Promise.all([
      prisma.generatedImage.findMany({
        where: { status: 'completed', createdAt: { gte: range.start, lt: range.endExclusive } },
        select: { provider: true, model: true, createdAt: true },
      }),
      prisma.generatedImage.findMany({
        where: { status: 'completed', lifecycle: 'kept', keptAt: { gte: range.start, lt: range.endExclusive } },
        select: { provider: true, model: true, keptAt: true },
      }),
      prisma.apiConfig.findMany({ select: { provider: true, displayName: true } }),
    ]);
    const labels = new Map(providerConfigs.map(item => [item.provider, item.displayName?.trim() || item.provider]));
    const totals = new Map<string, { provider: string; model: string; generated: number; kept: number }>();
    const points = new Map<string, { date: string; provider: string; model: string; generated: number; kept: number }>();
    const bump = (provider: string, model: string, date: string, field: 'generated' | 'kept') => {
      const key = `${provider}::${model}`;
      const total = totals.get(key) || { provider, model, generated: 0, kept: 0 };
      total[field] += 1;
      totals.set(key, total);
      const pointKey = `${date}::${key}`;
      const point = points.get(pointKey) || { date, provider, model, generated: 0, kept: 0 };
      point[field] += 1;
      points.set(pointKey, point);
    };
    generated.forEach(item => bump(item.provider, item.model, range.dayKey(item.createdAt), 'generated'));
    keptRows.forEach(item => item.keptAt && bump(item.provider, item.model, range.dayKey(item.keptAt), 'kept'));
    const models = Array.from(totals.values()).sort((a, b) => b.generated - a.generated || b.kept - a.kept).map(item => ({
      ...item,
      key: `${item.provider}::${item.model}`,
      providerLabel: readableProviderName(item.provider, labels.get(item.provider)),
      keepRate: item.generated > 0 ? Math.round((item.kept / item.generated) * 10_000) / 100 : 0,
    }));
    res.json({
      range: { start: range.startKey, end: range.endKey, days: range.days },
      models,
      points: Array.from(points.values()).sort((a, b) => a.date.localeCompare(b.date)),
    });
  }),
);

adminRouter.get(
  '/users/usage',
  query('page').optional().isInt({ min: 1, max: 100_000 }).withMessage('page must be a positive integer').toInt(),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('limit must be between 1 and 100').toInt(),
  query('search').optional().isString().trim().isLength({ max: 64 }).withMessage('search is too long'),
  ...statsRangeValidation,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const range = parseStatsRange(req.query as Record<string, unknown>, 30);
    const createdAt = { gte: range.start, lt: range.endExclusive };
    res.set('Cache-Control', 'no-store');
    const page = typeof req.query.page === 'number' ? req.query.page : 1;
    const limit = typeof req.query.limit === 'number' ? req.query.limit : 20;
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const where = search ? { username: { contains: search } } : {};
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: MANAGED_USER_SELECT,
      }),
      prisma.user.count({ where }),
    ]);

    const userIds = users.map(user => user.id);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const todayDate = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');
    const [
      imageTotals,
      imageStatusTotals,
      imageTodayTotals,
      imageModelTotals,
      imageModelStatusTotals,
      videoTotals,
      videoStatusTotals,
      videoTodayTotals,
      videoModelTotals,
      videoModelStatusTotals,
      reservedTodayTotals,
    ] = userIds.length > 0
      ? await Promise.all([
        prisma.generatedImage.groupBy({
          by: ['userId'],
          where: { userId: { in: userIds }, createdAt },
          _count: { _all: true },
          _max: { createdAt: true },
        }),
        prisma.generatedImage.groupBy({
          by: ['userId', 'status'],
          where: { userId: { in: userIds }, createdAt },
          _count: { _all: true },
        }),
        prisma.generatedImage.groupBy({
          by: ['userId'],
          where: { userId: { in: userIds }, createdAt: { gte: today, lt: tomorrow } },
          _count: { _all: true },
        }),
        prisma.generatedImage.groupBy({
          by: ['userId', 'provider', 'model'],
          where: { userId: { in: userIds }, createdAt },
          _count: { _all: true },
        }),
        prisma.generatedImage.groupBy({
          by: ['userId', 'provider', 'model', 'status'],
          where: { userId: { in: userIds }, createdAt },
          _count: { _all: true },
        }),
        prisma.generatedVideo.groupBy({
          by: ['userId'],
          where: { userId: { in: userIds }, createdAt },
          _count: { _all: true },
          _max: { createdAt: true },
        }),
        prisma.generatedVideo.groupBy({
          by: ['userId', 'status'],
          where: { userId: { in: userIds }, createdAt },
          _count: { _all: true },
        }),
        prisma.generatedVideo.groupBy({
          by: ['userId'],
          where: { userId: { in: userIds }, createdAt: { gte: today, lt: tomorrow } },
          _count: { _all: true },
        }),
        prisma.generatedVideo.groupBy({
          by: ['userId', 'provider', 'model'],
          where: { userId: { in: userIds }, createdAt },
          _count: { _all: true },
        }),
        prisma.generatedVideo.groupBy({
          by: ['userId', 'provider', 'model', 'status'],
          where: { userId: { in: userIds }, createdAt },
          _count: { _all: true },
        }),
        prisma.userDailyGenerationQuota.findMany({
          where: { userId: { in: userIds }, date: todayDate },
          select: { userId: true, count: true },
        }),
      ])
      : [[], [], [], [], [], [], [], [], [], [], []];

    const totalsByUser = new Map<string, { count: number; lastGeneratedAt: Date | null }>();
    for (const row of [...imageTotals, ...videoTotals]) {
      if (!row.userId) continue;
      const current = totalsByUser.get(row.userId) || { count: 0, lastGeneratedAt: null };
      const generatedAt = row._max.createdAt;
      totalsByUser.set(row.userId, {
        count: current.count + row._count._all,
        lastGeneratedAt: generatedAt && (!current.lastGeneratedAt || generatedAt > current.lastGeneratedAt)
          ? generatedAt
          : current.lastGeneratedAt,
      });
    }

    const todayByUser = new Map<string, number>();
    for (const row of [...imageTodayTotals, ...videoTodayTotals]) {
      if (!row.userId) continue;
      todayByUser.set(row.userId, (todayByUser.get(row.userId) || 0) + row._count._all);
    }

    const reservedTodayByUser = new Map(reservedTodayTotals.map(row => [row.userId, row.count]));
    const statusByUser = new Map<string, Record<string, number>>();
    for (const row of [...imageStatusTotals, ...videoStatusTotals]) {
      if (!row.userId) continue;
      const current = statusByUser.get(row.userId) || {};
      current[row.status] = (current[row.status] || 0) + row._count._all;
      statusByUser.set(row.userId, current);
    }

    // Per-user per-(provider+model) breakdown (images + videos)
    const modelBreakdownByUser = new Map<string, Array<{ provider: string; model: string; providerLabel?: string; count: number; completed: number; failed: number }>>();
    const addModelRow = (userId: string | null, provider: string, model: string, count: number, status?: string, providerLabel?: string) => {
      if (!userId || !provider || !model) return;
      const list = modelBreakdownByUser.get(userId) || [];
      const idx = list.findIndex(r => r.provider === provider && r.model === model);
      if (idx >= 0) {
        if (!status) list[idx].count += count;
        if (status === 'completed') list[idx].completed += count;
        if (status === 'failed') list[idx].failed += count;
      } else {
        list.push({
          provider,
          model,
          providerLabel: providerLabel || undefined,
          count,
          completed: status === 'completed' ? count : 0,
          failed: status === 'failed' ? count : 0,
        });
      }
      modelBreakdownByUser.set(userId, list);
    };

    // Collect providers used by these users to enrich labels
    const usedProviders = new Set<string>();
    for (const row of [...imageModelTotals, ...videoModelTotals, ...imageModelStatusTotals, ...videoModelStatusTotals]) {
      if (row.provider) usedProviders.add(row.provider);
    }
    const providerLabelMapForUsers = new Map<string, string>();
    if (usedProviders.size > 0) {
      const cfgs = await prisma.apiConfig.findMany({
        where: { provider: { in: Array.from(usedProviders) } },
        select: { provider: true, displayName: true },
      });
      for (const c of cfgs) {
        if (c.displayName && c.displayName.trim()) {
          providerLabelMapForUsers.set(c.provider, c.displayName.trim());
        }
      }
    }

    // totals (no status)
    for (const row of [...imageModelTotals, ...videoModelTotals]) {
      if (!row.userId) continue;
      const label = readableProviderName(row.provider, providerLabelMapForUsers.get(row.provider));
      addModelRow(row.userId, row.provider, row.model, row._count?._all || 0, undefined, label);
    }
    // status breakdown
    for (const row of [...imageModelStatusTotals, ...videoModelStatusTotals]) {
      if (!row.userId) continue;
      const label = readableProviderName(row.provider, providerLabelMapForUsers.get(row.provider));
      addModelRow(row.userId, row.provider, row.model, row._count?._all || 0, row.status, label);
    }

    res.json({
      items: users.map(user => {
        const totalUsage = totalsByUser.get(user.id);
        const statuses = statusByUser.get(user.id) || {};
        const modelList = (modelBreakdownByUser.get(user.id) || [])
          .sort((a, b) => b.count - a.count)
          .map(m => ({ ...m }));
        return {
          ...serializeManagedUser(user),
          usage: {
            today: reservedTodayByUser.get(user.id) ?? todayByUser.get(user.id) ?? 0,
            total: totalUsage?.count || 0,
            completed: statuses.completed || 0,
            failed: statuses.failed || 0,
            pending: (statuses.pending || 0)
              + (statuses.running || 0)
              + (statuses.queued || 0)
              + (statuses.in_progress || 0)
              + (statuses.processing || 0)
              + (statuses.deleting || 0),
            lastGeneratedAt: totalUsage?.lastGeneratedAt || null,
            models: modelList,
          },
        };
      }),
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      range: { start: range.startKey, end: range.endKey, days: range.days },
    });
  }),
);

// ─── Model usage rankings (admin only) ────────────────────────────────────────
// GET /admin/usage/models?model=...&limit=50
// Returns distinct (provider, model) list + per-model user ranking (top users by count)
adminRouter.get(
  '/usage/models',
  query('model').optional().isString().trim().isLength({ max: 128 }),
  query('limit').optional().isInt({ min: 1, max: 200 }).withMessage('limit must be 1-200').toInt(),
  ...statsRangeValidation,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const range = parseStatsRange(req.query as Record<string, unknown>, 30);
    const createdAt = { gte: range.start, lt: range.endExclusive };
    const modelFilter = typeof req.query.model === 'string' ? req.query.model : '';
    const limit = typeof req.query.limit === 'number' ? req.query.limit : 50;

    const separator = modelFilter.indexOf('::');
    const modelWhere = !modelFilter ? {} : separator < 0 ? { model: modelFilter } : {
      OR: [{ model: modelFilter }, { provider: modelFilter.slice(0, separator), model: modelFilter.slice(separator + 2) }],
    };
    const where = { createdAt, ...modelWhere };
    const [imageGroups, videoGroups, catalog] = await Promise.all([
      prisma.generatedImage.groupBy({ by: ['provider', 'model', 'userId', 'status'], where, _count: { _all: true } }),
      prisma.generatedVideo.groupBy({ by: ['provider', 'model', 'userId', 'status'], where, _count: { _all: true } }),
      // Filtering a ranking must not shrink the model selector's choices.
      modelFilter ? prisma.$queryRaw<Array<{ provider: string; model: string }>>`
        SELECT "provider", "model" FROM "GeneratedImage" WHERE "createdAt" >= ${range.start} AND "createdAt" < ${range.endExclusive}
        UNION
        SELECT "provider", "model" FROM "GeneratedVideo" WHERE "createdAt" >= ${range.start} AND "createdAt" < ${range.endExclusive}
      ` : Promise.resolve(null),
    ]);
    const groups = [...imageGroups, ...videoGroups];
    const modelSet = new Map<string, { provider: string; model: string }>();
    for (const row of catalog ?? groups) {
      if (!row.provider || !row.model) continue;
      modelSet.set(row.provider + '::' + row.model, { provider: row.provider, model: row.model });
    }
    const allModels = [...modelSet.values()].sort((a, b) => (a.provider + a.model).localeCompare(b.provider + b.model));
    const targets = (modelFilter ? allModels.filter(model => model.provider + '::' + model.model === modelFilter || model.model === modelFilter) : allModels).slice(0, 100);
    const targetKeys = new Set(targets.map(model => model.provider + '::' + model.model));
    type RankRow = { userId: string | null; username: string | null; count: number; completed: number; failed: number };
    const usage = new Map<string, Map<string, RankRow>>();
    for (const row of groups) {
      const key = row.provider + '::' + row.model;
      if (!row.userId || !targetKeys.has(key)) continue;
      const users = usage.get(key) || new Map<string, RankRow>();
      const current = users.get(row.userId) || { userId: row.userId, username: null, count: 0, completed: 0, failed: 0 };
      const count = row._count._all;
      current.count += count;
      if (row.status === 'completed') current.completed += count;
      if (row.status === 'failed') current.failed += count;
      users.set(row.userId, current); usage.set(key, users);
    }
    const userIds = [...new Set([...usage.values()].flatMap(users => [...users.keys()]))];
    const providerIds = [...new Set(allModels.map(model => model.provider))];
    const [userRows, providerConfigs] = await Promise.all([
      userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true } }) : [],
      providerIds.length ? prisma.apiConfig.findMany({ where: { provider: { in: providerIds } }, select: { provider: true, displayName: true } }) : [],
    ]);
    const nameById = new Map(userRows.map(user => [user.id, user.username]));
    const providerLabelMap = new Map(providerConfigs.map(config => [config.provider, config.displayName?.trim() || '']));
    const rankings = targets.map(model => {
      const users = [...(usage.get(model.provider + '::' + model.model)?.values() || [])];
      return {
        ...model,
        providerLabel: readableProviderName(model.provider, providerLabelMap.get(model.provider)),
        total: users.reduce((total, user) => total + user.count, 0),
        users: users.map(user => ({ ...user, username: nameById.get(user.userId!) || null })).sort((a, b) => b.count - a.count).slice(0, limit),
      };
    });

    // sort by total desc
    rankings.sort((a, b) => b.total - a.total);

    res.json({
      models: allModels.map(m => ({
        ...m,
        providerLabel: readableProviderName(m.provider, providerLabelMap.get(m.provider)),
      })),
      rankings,
      filter: modelFilter || null,
      range: { start: range.startKey, end: range.endKey, days: range.days },
    });
  }),
);

interface GenerationExperienceRow {
  execution: string;
  provider: string;
  model: string;
  width: number;
  height: number;
  total: number;
  completed: number;
  failed: number;
  viewed: number;
  viewP50: number | null;
  viewP90: number | null;
  generateP50: number | null;
}

const roundedMs = (value: number | null) => (value == null || !Number.isFinite(Number(value)) ? null : Math.round(Number(value)));

// Browser-direct vs server execution, compared on what users feel: time until the image was visible.
adminRouter.get(
  '/generation-experience',
  ...statsRangeValidation,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const range = parseStatsRange(req.query as Record<string, unknown>, 7);
    const rows = await prisma.$queryRaw<GenerationExperienceRow[]>`
      SELECT execution, provider, model, width, height,
             count(*)::int AS total,
             (count(*) FILTER (WHERE status = 'completed'))::int AS completed,
             (count(*) FILTER (WHERE status = 'failed'))::int AS failed,
             count("firstViewMs")::int AS viewed,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY "firstViewMs") AS "viewP50",
             percentile_cont(0.9) WITHIN GROUP (ORDER BY "firstViewMs") AS "viewP90",
             percentile_cont(0.5) WITHIN GROUP (ORDER BY duration) FILTER (WHERE status = 'completed') AS "generateP50"
      FROM "GeneratedImage"
      WHERE "createdAt" >= (${range.start}::timestamptz AT TIME ZONE 'UTC')
        AND "createdAt" < (${range.endExclusive}::timestamptz AT TIME ZONE 'UTC')
      GROUP BY execution, provider, model, width, height
      ORDER BY provider, model, width, height, execution`;
    const providers = [...new Set(rows.map(row => row.provider))];
    const configs = providers.length
      ? await prisma.apiConfig.findMany({ where: { provider: { in: providers } }, select: { provider: true, displayName: true } })
      : [];
    const labels = new Map(configs.map(config => [config.provider, config.displayName?.trim() || config.provider]));
    res.json({
      range: { start: range.startKey, end: range.endKey, days: range.days },
      items: rows.map(row => ({
        execution: row.execution === 'browser' ? 'browser' : 'server',
        provider: row.provider,
        providerLabel: readableProviderName(row.provider, labels.get(row.provider)),
        model: row.model,
        size: `${row.width}x${row.height}`,
        total: Number(row.total),
        completed: Number(row.completed),
        failed: Number(row.failed),
        viewed: Number(row.viewed),
        viewP50Ms: roundedMs(row.viewP50),
        viewP90Ms: roundedMs(row.viewP90),
        generateP50Ms: roundedMs(row.generateP50),
      })),
    });
  }),
);

adminRouter.post(
  '/users',
  body('username')
    .isString().withMessage('username must be a string')
    .trim()
    .isLength({ min: 3, max: 32 }).withMessage('username must contain 3 to 32 characters')
    .matches(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
    .withMessage('username may contain letters, numbers, dot, underscore, and hyphen'),
  body('password')
    .isString().withMessage('password must be a string')
    .isLength({ min: 8 }).withMessage('password must contain at least 8 characters')
    .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
    .withMessage('password must contain at most 72 UTF-8 bytes'),
  body('dailyGenerationQuota')
    .isInt({ min: 0, max: MAX_USER_DAILY_GENERATION_QUOTA })
    .withMessage(`dailyGenerationQuota must be an integer between 0 and ${MAX_USER_DAILY_GENERATION_QUOTA}`)
    .toInt(),
  body('isActive').optional().isBoolean().withMessage('isActive must be a boolean').toBoolean(),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const { username, password, dailyGenerationQuota, isActive = true } = req.body as {
      username: string;
      password: string;
      dailyGenerationQuota: number;
      isActive?: boolean;
    };
    if (isPersonalEdition()) throw new HttpError(403, '个人版不开放新增成员，请在部署配置中切换为团队版后使用');
    const [existing, reservedAdmin] = await Promise.all([
      prisma.user.findUnique({ where: { username } }),
      prisma.admin.findUnique({ where: { username }, select: { id: true } }),
    ]);
    if (existing || reservedAdmin) throw new HttpError(409, 'This username is already in use');

    const user = await prisma.user.create({
      data: {
        username,
        password: await bcrypt.hash(password, 12),
        imageExecution: 'server',
        dailyGenerationQuota,
        isActive,
      },
      select: MANAGED_USER_SELECT,
    });
    res.status(201).json(serializeManagedUser(user));
  }),
);

// Notes are private administrator metadata, never a user profile field.
adminRouter.put(
  '/users/:id/note',
  param('id').isUUID().withMessage('id must be a UUID'),
  body().custom(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== 1 || !Object.prototype.hasOwnProperty.call(value, 'note')) {
      throw new Error('provide the administrator note only');
    }
    return true;
  }),
  body('note').isString().withMessage('note must be a string').bail()
    .trim().isLength({ max: 500 }).withMessage('备注最多 500 字')
    .custom(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value))
    .withMessage('备注不能包含控制字符'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const note = req.body.note as string;
    const saved = await prisma.$transaction(async tx => {
      const user = await tx.user.findUnique({ where: { id: req.params.id }, select: { id: true } });
      if (!user) throw new HttpError(404, 'User not found');
      return tx.adminUserNote.upsert({
        where: { userId: user.id },
        create: { userId: user.id, note },
        update: { note },
        select: { userId: true, note: true, updatedAt: true },
      });
    }).catch(error => {
      if (error?.code === 'P2003' || error?.code === 'P2025') throw new HttpError(404, 'User not found');
      throw error;
    });
    res.set('Cache-Control', 'no-store').json({ userId: saved.userId, adminNote: saved.note, updatedAt: saved.updatedAt });
  }),
);

adminRouter.get('/paid-image-reviews', asyncHandler<AuthRequest>(async (_req,res:Response)=>{
  if(!paidImageProtectionEnabled()){res.json({items:[],enabled:false});return;}
  const items=await prisma.$queryRaw`SELECT i.id,i.provider,i.model,i."createdAt",d.state,d."requestId"
    FROM "GeneratedImage" i LEFT JOIN "PaidImageDispatch" d ON d."taskId"=i.id
    WHERE i.status='needs_review' ORDER BY i."createdAt" ASC LIMIT 100`;
  res.setHeader('Cache-Control','no-store');res.json({items,enabled:true});
}));
adminRouter.post('/paid-image-reviews/:id/resolve', param('id').isUUID(),
  body('decision').isIn(['confirmed_no_charge','confirmed_charged_unrecoverable']),
  body('evidence').isString().trim().isLength({min:12,max:1000}),handleValidationErrors,
  asyncHandler<AuthRequest>(async(req,res:Response)=>{
    if(!paidImageProtectionEnabled())throw new HttpError(409,'付费请求保护尚未启用');
    res.json(await resolvePaidImageReview(prisma,{taskId:req.params.id,adminId:req.adminId!,decision:req.body.decision,evidence:req.body.evidence}));
  }));

adminRouter.get('/account-cleanups', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  const rows = await prisma.siteConfig.findMany({where:{key:{startsWith:ACCOUNT_CLEANUP_PREFIX}},orderBy:{key:'asc'},take:201});
  const items = rows.slice(0,200).map(row => {
    const id = row.key.slice(ACCOUNT_CLEANUP_PREFIX.length);
    let username = id;
    try { const parsed = JSON.parse(row.value); if (typeof parsed.username === 'string') username = parsed.username; } catch { /* repairable manifest */ }
    return {id,username,message:'账号已删除，媒体清理待重试',retryable:true};
  });
  res.setHeader('Cache-Control','no-store');res.json({items,hasMore:rows.length>200});
}));

adminRouter.get('/user-groups', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  res.set('Cache-Control', 'no-store').json(await prisma.adminUserGroup.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }));
}));
adminRouter.post('/user-groups', body('name').isString().trim().isLength({ min: 1, max: 40 }), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res: Response) => {
  const name = String(req.body.name).trim();
  const group = await prisma.adminUserGroup.create({ data: { name }, select: { id: true, name: true } }).catch(error => {
    if (error?.code === 'P2002') throw new HttpError(409, '分组名称已存在');
    throw error;
  });
  res.status(201).json(group);
}));
adminRouter.delete('/user-groups/:id', param('id').isUUID(), query('mode').optional().isIn(['release', 'delete-users']), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res: Response) => {
  const mode = typeof req.query.mode === 'string' ? req.query.mode : '';
  const group = await prisma.adminUserGroup.findUnique({ where: { id: req.params.id }, include: { users: { select: { id: true, username: true } } } });
  if (!group) throw new HttpError(404, '分组不存在');
  if (group.users.length && !mode) throw new HttpError(409, '分组内仍有用户，请选择解放分组或连同用户删除');
  let deletedUsers = 0;
  if (mode === 'delete-users') {
    if (isPersonalEdition() && group.users.some(user => editionAllowsUsername(user.username))) throw new HttpError(400, '个人版不能删除拥有者账号');
    // Account deletion owns its transaction and storage cleanup. Keep it outside
    // this route's transaction so a later failure cannot commit a partial user delete.
    const pendingCleanup: Array<{ id: string; username: string }> = [];
    for (const user of group.users) {
      try {
        const outcome = await deleteAccount(user.id);
        deletedUsers += 1;
        if (!outcome.success) pendingCleanup.push({ id: user.id, username: user.username });
      } catch {
        res.status(409).json({ success: false, partial: deletedUsers > 0, deletedUsers, pendingCleanup,
          failedUser: { id: user.id, username: user.username }, error: '批量删除未全部完成；已删除账号不会回滚。请刷新列表并逐个检查剩余账号。' });
        return;
      }
    }
    if (pendingCleanup.length) {
      res.status(503).json({ success: false, partial: true, deletedUsers, pendingCleanup,
        error: '账号已删除，但部分媒体仍待清理；分组暂时保留。请按返回的用户 ID 重试单用户清理。' });
      return;
    }
  }
  await prisma.adminUserGroup.delete({ where: { id: group.id } }).catch(error => {
    if (error?.code === 'P2025') throw new HttpError(404, '分组不存在');
    if (error?.code === 'P2003' && mode !== 'delete-users') throw new HttpError(409, '分组内仍有用户，请选择解放分组或连同用户删除');
    throw error;
  });
  const result = { releasedUsers: mode === 'delete-users' ? 0 : group.users.length, deletedUsers };
  res.json({ success: true, ...result });
}));

adminRouter.route('/users/:id/image-api-keys')
  .get((_req, res: Response) => {
    res.set('Cache-Control', 'no-store').status(410).json({ error: '个人生图 Key 功能已退役，请在模型通道中统一配置平台 Key' });
  })
  .put((_req, res: Response) => {
    res.set('Cache-Control', 'no-store').status(410).json({ error: '个人生图 Key 功能已退役，请在模型通道中统一配置平台 Key' });
  });

adminRouter.patch(
  '/users/:id',
  param('id').isUUID().withMessage('id must be a UUID'),
  body().custom(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('request body must be an object');
    }
    const entries = Object.entries(value as Record<string, unknown>);
    const fields = ['dailyGenerationQuota', 'isActive', 'imageExecution', 'groupId'];
    if (entries.length < 1 || entries.length > fields.length || entries.some(([key]) => !fields.includes(key))) {
      throw new Error('update dailyGenerationQuota, isActive, imageExecution and/or groupId only');
    }
    return true;
  }),
  body('dailyGenerationQuota')
    .optional()
    .isInt({ min: 0, max: MAX_USER_DAILY_GENERATION_QUOTA })
    .withMessage(`dailyGenerationQuota must be an integer between 0 and ${MAX_USER_DAILY_GENERATION_QUOTA}`)
    .toInt(),
  body('isActive').optional().isBoolean().withMessage('isActive must be a boolean').toBoolean(),
  body('imageExecution').optional().equals('server').withMessage('图片统一由服务器生成'),
  body('groupId').optional({ nullable: true }).custom(value => value === null || (typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value))).withMessage('groupId must be a UUID or null'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const data: {
      dailyGenerationQuota?: number;
      isActive?: boolean;
      imageExecution?: string;
      groupId?: string | null;
      tokenVersion?: { increment: number };
    } = {};
    if (typeof req.body.dailyGenerationQuota === 'number') data.dailyGenerationQuota = req.body.dailyGenerationQuota;
    // Applies to new submissions only; tasks already accepted keep the mode they were created with.
    data.imageExecution = 'server';
    if ('groupId' in req.body) {
      if (req.body.groupId !== null && !await prisma.adminUserGroup.findUnique({ where: { id: req.body.groupId }, select: { id: true } })) throw new HttpError(400, '用户分组不存在');
      data.groupId = req.body.groupId;
    }
    const user = await prisma.$transaction(async tx => {
      const target = await tx.user.findUnique({ where: { id: req.params.id }, select: { username: true, isActive: true, tokenVersion: true } });
      if (!target) throw new HttpError(404, 'User not found');
      if (typeof req.body.isActive === 'boolean') {
        if (isPersonalEdition()) {
          if (req.body.isActive && !editionAllowsUsername(target.username)) {
            throw new HttpError(403, '个人版不能启用其他成员，请切换为团队版后使用');
          }
          if (!req.body.isActive && editionAllowsUsername(target.username)) {
            throw new HttpError(400, '个人版不能停用拥有者账号');
          }
        }
        // Quota-only edits and repeated saves must not invalidate a user's session.
        if (target.isActive !== req.body.isActive) {
          data.isActive = req.body.isActive;
          data.tokenVersion = { increment: 1 };
        }
      }
      return tx.user.update({
        where: { id: req.params.id, tokenVersion: target.tokenVersion },
        data,
        select: MANAGED_USER_SELECT,
      });
    }, { isolationLevel: 'Serializable' }).catch(error => {
      if (error && typeof error === 'object' && 'code' in error && ['P2025', 'P2034'].includes(String(error.code))) {
        throw new HttpError(409, '用户状态已变化，请刷新后重试');
      }
      throw error;
    });
    res.json(serializeManagedUser(user));
  }),
);

adminRouter.patch(
  '/users/:id/permissions',
  param('id').isUUID().withMessage('id must be a UUID'),
  body().custom(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('request body must be an object');
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (
      entries.length < 1
      || entries.length > USER_PERMISSION_KEYS.length
      || entries.some(([key, permission]) => (
        !USER_PERMISSION_KEYS.includes(key as typeof USER_PERMISSION_KEYS[number])
        || typeof permission !== 'boolean'
      ))
    ) {
      throw new Error('update one or more supported boolean permissions only');
    }
    return true;
  }),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const data = Object.fromEntries(
      USER_PERMISSION_KEYS
        .filter(key => typeof req.body[key] === 'boolean')
        .map(key => [key, req.body[key]]),
    ) as Partial<UserPermissions>;
    // Shared presets are independent of the retired product-suite navigation toggle.

    const user = await prisma.user.update({
      where: { id: req.params.id },
      data,
      select: MANAGED_USER_SELECT,
    }).catch(error => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
        throw new HttpError(404, 'User not found');
      }
      throw error;
    });
    res.json(serializeManagedUser(user));
  }),
);

adminRouter.post(
  '/users/:id/reset-password',
  param('id').isUUID().withMessage('id must be a UUID'),
  body('newPassword')
    .isString().withMessage('newPassword must be a string')
    .bail()
    .isLength({ min: 8 }).withMessage('newPassword must contain at least 8 characters')
    .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
    .withMessage('newPassword must contain at most 72 UTF-8 bytes'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { id: true, username: true, tokenVersion: true },
    });
    if (!user) throw new HttpError(404, 'User not found');

    const linkedAdmin = await prisma.admin.findUnique({
      where: { username: user.username },
      select: { id: true, tokenVersion: true },
    });
    if (linkedAdmin && String(req.body.newPassword).length < 12) {
      throw new HttpError(400, 'Administrator password must contain at least 12 characters');
    }

    const hash = await bcrypt.hash(req.body.newPassword as string, 12);
    await prisma.$transaction(async tx => {
      await tx.user.update({
        where: { id: user.id, tokenVersion: user.tokenVersion },
        data: {
          password: hash,
          tokenVersion: { increment: 1 },
        },
      });
      if (linkedAdmin) {
        await tx.admin.update({
          where: { id: linkedAdmin.id, tokenVersion: linkedAdmin.tokenVersion },
          data: {
            password: hash,
            tokenVersion: { increment: 1 },
            isBootstrap: false,
          },
        });
      }
    }).catch(error => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
        throw new HttpError(404, 'User not found');
      }
      throw error;
    });

    res.json({ success: true, username: user.username });
  }),
);

adminRouter.get(
  '/users/:id/deletion-options',
  param('id').isUUID().withMessage('id must be a UUID'),
  query('search').optional().isString().trim().isLength({ max: 64 }),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    res.set('Cache-Control', 'no-store').json(await getAccountDeletionOptions(req.params.id, search));
  }),
);

adminRouter.delete(
  '/users/:id',
  param('id').isUUID().withMessage('id must be a UUID'),
  query('transferToUserId').optional().isUUID().withMessage('transferToUserId must be a UUID'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    try {
      const recipient = typeof req.query.transferToUserId === 'string' ? req.query.transferToUserId : undefined;
      const result = await deleteAccount(req.params.id, recipient);
      res.status(result.success ? 200 : 503).json(result);
    } catch (error) {
      if (!(error instanceof AccountTransferRequiredError)) throw error;
      res.status(error.statusCode).json({ error: error.message, code: error.code, references: error.references });
    }
  }),
);

adminRouter.get(
  '/logs',
  query('page').optional().isInt({ min: 1, max: 100_000 }).withMessage('page must be a positive integer').toInt(),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('limit must be between 1 and 100').toInt(),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const page = typeof req.query.page === 'number' ? req.query.page : 1;
    const limit = typeof req.query.limit === 'number' ? req.query.limit : 20;
    const skip = (page - 1) * limit;
    const user = { select: { id: true, username: true, displayName: true } };
    const [pageRows, imageCount, videoCount, providerConfigs] = await Promise.all([
      prisma.$queryRaw<Array<{ id: string; kind: 'image' | 'video'; createdAt: Date }>>`
        SELECT "id", "kind", "createdAt" FROM (
          SELECT "id", 'image' AS "kind", "createdAt" FROM "GeneratedImage"
          UNION ALL
          SELECT "id", 'video' AS "kind", "createdAt" FROM "GeneratedVideo"
        ) AS "generation_logs"
        ORDER BY "createdAt" DESC, "id" DESC
        LIMIT ${limit} OFFSET ${skip}
      `,
      prisma.generatedImage.count(),
      prisma.generatedVideo.count(),
      prisma.apiConfig.findMany({ select: { provider: true, displayName: true } }),
    ]);
    const imageIds = pageRows.filter(row => row.kind === 'image').map(row => row.id);
    const videoIds = pageRows.filter(row => row.kind === 'video').map(row => row.id);
    const [images, videos] = await Promise.all([
      imageIds.length ? prisma.generatedImage.findMany({ where: { id: { in: imageIds } }, include: { user } }) : [],
      videoIds.length ? prisma.generatedVideo.findMany({ where: { id: { in: videoIds } }, include: { user } }) : [],
    ]);
    const providerLabels = new Map(providerConfigs.map(config => [config.provider, config.displayName]));
    const details = [
      ...images.map(image => {
        // jobPayload can still hold a pending task's source image; keep log pages small.
        const { isPublic, accessToken, browserToken: _browserToken, jobPayload: _jobPayload, user, ...item } = image;
        return {
          ...item,
          kind: 'image' as const,
          providerLabel: readableProviderName(image.provider, providerLabels.get(image.provider)),
          userId: image.userId,
          username: user?.username ?? null,
          userDisplayName: user?.displayName ?? null,
          imageUrl: imageUrlForAccess(image),
          thumbnailUrl: thumbnailUrlForAccess(image),
        };
      }),
      ...videos.map(video => ({
        id: video.id,
        prompt: video.prompt,
        provider: video.provider,
        providerLabel: readableProviderName(video.provider, providerLabels.get(video.provider)),
        model: video.model,
        userId: video.userId,
        username: video.user?.username ?? null,
        userDisplayName: video.user?.displayName ?? null,
        status: video.status,
        duration: video.completedAt
          ? Math.max(0, video.completedAt.getTime() - video.createdAt.getTime())
          : 0,
        createdAt: video.createdAt,
        kind: 'video' as const,
        videoUrl: videoMediaState(video) === 'available' ? videoUrlForAccess(video) : '',
        mediaState: videoMediaState(video), reviewRequired: videoNeedsReview(video),
        error: videoArchiveNotice(video) || video.error,
      })),
    ];
    const detailById = new Map(details.map(item => [item.kind + ':' + item.id, item]));
    const items = pageRows.flatMap(row => { const item = detailById.get(row.kind + ':' + row.id); return item ? [item] : []; });
    const total = imageCount + videoCount;
    res.json({
      items,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    });
  }),
);

adminRouter.get('/site-config', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  const configs = await prisma.siteConfig.findMany();
  const response = Object.fromEntries(configs
    .filter(config => !config.key.startsWith(ACCOUNT_CLEANUP_PREFIX) && !RETIRED_SITE_CONFIG_KEYS.has(config.key))
    .map(config => [config.key, config.value]));
  response._revision = siteConfigRevision(configs, SITE_CONFIG_KEYS);
  response.effective_login_rate_limit = response.login_rate_limit || String(environment.loginRateLimit);
  response.effective_generate_rate_limit = response.generate_rate_limit || String(environment.generateRateLimit);
  const secretKeys = [
    'doubao_api_key',
    'doubao_text_api_key',
    'doubao_vision_api_key',
    TEXT_MODEL_KEYS.apiKey,
    MULTIMODAL_MODEL_KEYS.apiKey,
    IMAGE_HOSTING_KEYS.apiKey,
    WEB_SEARCH_KEYS.apiKey,
  ];
  for (const key of secretKeys) {
    const configured = Boolean(decryptSiteConfigSecret(response[key] || '', key));
    response[`${key}_configured`] = String(configured);
    response[key] = '';
  }
  res.json(response);
}));

adminRouter.put(
  '/site-config',
  body().custom(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('request body must be an object');
    }
    if (typeof value._revision !== 'string' || !/^[a-f0-9]{64}$/.test(value._revision)) throw new HttpError(409, '配置版本缺失，请刷新页面后重试');
    const entries = Object.entries(value as Record<string, unknown>).filter(([key]) => key !== '_revision');
    if (entries.length === 0 || entries.length > SITE_CONFIG_KEYS.size) {
      throw new Error(`site config must contain 1 to ${SITE_CONFIG_KEYS.size} entries`);
    }
    for (const [key, entryValue] of entries) {
      if (!SITE_CONFIG_KEYS.has(key)) throw new Error(`unsupported site config key: ${key}`);
      if (typeof entryValue !== 'string') throw new Error(`${key} must be a string`);
      if (entryValue.length > 2000) throw new Error(`${key} is too long`);
    }
    if ('allow_public' in value && !['true', 'false'].includes(String(value.allow_public))) {
      throw new Error('allow_public must be true or false');
    }
    if ('announcement_enabled' in value && !['true', 'false'].includes(String(value.announcement_enabled))) {
      throw new Error('announcement_enabled must be true or false');
    }
    if ('product_understanding_enabled' in value && !['true', 'false'].includes(String(value.product_understanding_enabled))) {
      throw new Error('product_understanding_enabled must be true or false');
    }
    if (value.announcement_enabled === 'true') {
      const title = String(value.announcement_title || '').trim();
      const content = String(value.announcement_content || '').trim();
      if (!title || title.length > 80 || !content) {
        throw new Error('enabled announcement needs a title of 1 to 80 characters and content');
      }
    }
    for (const clearKey of [
      'clear_doubao_api_key',
      'clear_doubao_text_api_key',
      'clear_doubao_vision_api_key',
      TEXT_MODEL_KEYS.clearApiKey,
      MULTIMODAL_MODEL_KEYS.clearApiKey,
      IMAGE_HOSTING_KEYS.clearApiKey,
      WEB_SEARCH_KEYS.clearApiKey,
    ]) {
      if (clearKey in value && !['true', 'false'].includes(String(value[clearKey]))) {
        throw new Error(`${clearKey} must be true or false`);
      }
    }
    if ('max_daily_gen' in value) {
      const maxDaily = Number(value.max_daily_gen);
      if (!Number.isInteger(maxDaily) || maxDaily < 1 || maxDaily > 10_000) {
        throw new Error('max_daily_gen must be an integer between 1 and 10000');
      }
    }
    if ('max_ai_concurrency' in value) {
      const maxConcurrent = Number(value.max_ai_concurrency);
      if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 100) {
        throw new Error('max_ai_concurrency must be an integer between 1 and 100');
      }
    }
    for (const key of ['upload_dir', 'video_upload_dir']) {
      if (key in value) {
        const dir = String(value[key]).trim();
        if (dir && !path.isAbsolute(dir) && !dir.startsWith('./') && !dir.startsWith('.\\')) {
          throw new Error(`${key} must be an absolute path or start with ./`);
        }
      }
    }
    if ('login_rate_limit' in value) {
      const val = Number(value.login_rate_limit);
      if (!Number.isInteger(val) || val < 1 || val > 1000) {
        throw new Error('login_rate_limit must be an integer between 1 and 1000');
      }
    }
    if ('generate_rate_limit' in value) {
      const val = Number(value.generate_rate_limit);
      if (!Number.isInteger(val) || val < 1 || val > 1000) {
        throw new Error('generate_rate_limit must be an integer between 1 and 1000');
      }
    }
    if (WEB_SEARCH_KEYS.provider in value) {
      const provider = String(value[WEB_SEARCH_KEYS.provider]).trim().toLowerCase();
      if (provider && !['tavily', 'brave', 'searxng'].includes(provider)) {
        throw new Error('web_search_provider must be tavily, brave or searxng');
      }
    }
    if (WEB_SEARCH_KEYS.baseUrl in value) {
      const baseUrl = String(value[WEB_SEARCH_KEYS.baseUrl] || '').trim();
      if (baseUrl) {
        let parsed: URL;
        try { parsed = new URL(baseUrl); } catch { throw new Error('web_search_base_url must be an absolute HTTP(S) URL'); }
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
          throw new Error('web_search_base_url must be an absolute HTTP(S) URL without credentials');
        }
      }
    }
    return true;
  }),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const { _revision: expectedRevision, ...updates } = req.body as Record<string, string>;
    const secretConfigs = [
      { key: 'doubao_api_key', clearKey: 'clear_doubao_api_key' },
      { key: 'doubao_text_api_key', clearKey: 'clear_doubao_text_api_key' },
      { key: 'doubao_vision_api_key', clearKey: 'clear_doubao_vision_api_key' },
      { key: TEXT_MODEL_KEYS.apiKey, clearKey: TEXT_MODEL_KEYS.clearApiKey },
      { key: MULTIMODAL_MODEL_KEYS.apiKey, clearKey: MULTIMODAL_MODEL_KEYS.clearApiKey },
      { key: IMAGE_HOSTING_KEYS.apiKey, clearKey: IMAGE_HOSTING_KEYS.clearApiKey },
      { key: WEB_SEARCH_KEYS.apiKey, clearKey: WEB_SEARCH_KEYS.clearApiKey },
    ];
    if (WEB_SEARCH_KEYS.provider in updates) {
      updates[WEB_SEARCH_KEYS.provider] = (updates[WEB_SEARCH_KEYS.provider] || '').trim().toLowerCase() || 'tavily';
    }
    for (const { key, clearKey } of secretConfigs) {
      const clear = updates[clearKey] === 'true';
      const submitted = updates[key];
      delete updates[clearKey];
      if (clear) {
        updates[key] = '';
      } else if (submitted) {
        updates[key] = encryptSiteConfigSecret(submitted, key);
      } else {
        delete updates[key];
      }
    }

    // 保存前确认图片与视频目录可创建、可访问，避免热更新到无效目录。
    for (const key of ['upload_dir', 'video_upload_dir']) {
      if (key in updates) {
        const dir = updates[key].trim();
        if (dir) {
          const resolved = path.resolve(dir);
          try {
            await assertPersistentMediaRoot(resolved);
            await fs.mkdir(resolved, { recursive: true });
            await fs.access(resolved);
          } catch {
            res.status(400).json({ error: `无法创建或访问目录：${resolved}` });
            return;
          }
        }
      }
    }

    await validateDefaultImageModel(updates);

    await prisma.$transaction(async tx => {
      const current = await tx.siteConfig.findMany();
      if (siteConfigRevision(current, SITE_CONFIG_KEYS) !== expectedRevision) throw new HttpError(409, '配置已被其他页面修改，请刷新并重新应用改动');
      for (const [key, value] of Object.entries(updates)) await tx.siteConfig.upsert({where:{key},update:{value},create:{key,value}});
    }, { isolationLevel: 'Serializable' }).catch(error => {
      if (error?.code === 'P2034') throw new HttpError(409, '配置发生并发修改，请刷新后重试');
      throw error;
    });

    // 热更新上传目录（无需重启）
    if ('upload_dir' in updates) {
      setUploadDirectory(updates.upload_dir);
      await getImageStorage().ensureReady();
    }
    if ('video_upload_dir' in updates) {
      setVideoUploadDirectory(updates.video_upload_dir);
      await getVideoStorage().ensureReady();
    }
    if ('max_ai_concurrency' in updates) {
      const limit = Number(updates.max_ai_concurrency);
      setAiConcurrencyLimit(limit);
      // The generation worker owns the execution slots; broadcast the new limit so
      // it applies without a worker restart.
      await publishGenerationConcurrency(limit).catch(error => {
        logger.warn(`Unable to broadcast the AI concurrency limit to the generation worker: ${String(error)}`);
      });
    }
    res.json({ success: true });
  }),
);

// 存储信息（只读）：当前生效的图片/视频目录与记录数。
adminRouter.get('/storage-info', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  const [imageCount, completedCount, videoCount, completedVideoCount, localVideoCount] = await Promise.all([
    prisma.generatedImage.count(),
    prisma.generatedImage.count({ where: { status: 'completed' } }),
    prisma.generatedVideo.count(),
    prisma.generatedVideo.count({ where: { status: 'completed' } }),
    prisma.generatedVideo.count({ where: { videoUrl: { startsWith: '/videos/' } } }),
  ]);
  res.json({
    uploadDir: getUploadDirectory(),
    imageCount,
    completedCount,
    videoUploadDir: getVideoUploadDirectory(),
    videoCount,
    completedVideoCount,
    localVideoCount,
  });
}));

adminRouter.get('/waste-images', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  res.json(await previewWasteImages());
}));

adminRouter.post('/waste-images/cleanup', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  res.json(await cleanupWasteImages());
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

adminRouter.get('/product-suite-presets', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  const presets = await prisma.productSuitePreset.findMany({ orderBy: { updatedAt: 'desc' } });
  res.json(presets.map(serializeProductSuitePreset));
}));

adminRouter.post(
  '/product-suite-presets',
  ...presetFieldsValidator,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const id = randomUUID();
    const templates = req.body.templates as ProductSuitePromptItem[];
    try {
      const storageDirectory = getUploadDirectory();
      const stored = await storeProductSuiteReferenceImages(id, req.body.referenceImages as string[], storageDirectory);
      const preset = await prisma.productSuitePreset.create({
        data: {
          id,
          name: req.body.name,
          region: req.body.region,
          platform: req.body.platform,
          isActive: req.body.isActive,
          referenceImages: JSON.stringify(stored.urls),
          templates: JSON.stringify(templates),
          storageDir: storageDirectoryForRecord(storageDirectory),
        },
      });
      res.status(201).json(serializeProductSuitePreset(preset));
    } catch (error) {
      await removeProductSuitePresetDirectory(id, getUploadDirectory());
      throw error;
    }
  }),
);

adminRouter.put(
  '/product-suite-presets/:id',
  param('id').isUUID().withMessage('id must be a UUID'),
  ...presetFieldsValidator,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const existing = await prisma.productSuitePreset.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new HttpError(404, 'Product suite preset not found');
    const previous = serializeProductSuitePreset(existing);
    const storageDirectory = await resolveImageStorageDirectory(existing.storageDir, previous.referenceImages);
    const stored = await storeProductSuiteReferenceImages(req.params.id, req.body.referenceImages as string[], storageDirectory);
    try {
      const preset = await prisma.productSuitePreset.update({
        where: { id: req.params.id },
        data: {
          name: req.body.name,
          region: req.body.region,
          platform: req.body.platform,
          isActive: req.body.isActive,
          referenceImages: JSON.stringify(stored.urls),
          templates: JSON.stringify(req.body.templates as ProductSuitePromptItem[]),
          storageDir: storageDirectoryForRecord(storageDirectory),
        },
      });
      const removed = previous.referenceImages.filter(url => !stored.urls.includes(url));
      await removeProductSuiteReferenceImages(req.params.id, removed, storageDirectory);
      res.json(serializeProductSuitePreset(preset));
    } catch (error) {
      await removeProductSuiteReferenceImages(req.params.id, stored.createdUrls, storageDirectory);
      throw error;
    }
  }),
);

adminRouter.post(
  '/product-suite-presets/:id/generate-templates',
  param('id').isUUID().withMessage('id must be a UUID'),
  body('count').optional().isInt({ min: 6, max: 12 }).withMessage('count must be an integer from 6 to 12').toInt(),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const existing = await prisma.productSuitePreset.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new HttpError(404, 'Product suite preset not found');
    const preset = serializeProductSuitePreset(existing);
    const storageDirectory = await resolveImageStorageDirectory(existing.storageDir, preset.referenceImages);
    const referenceImages = await readProductSuiteReferenceImages(preset.id, preset.referenceImages, storageDirectory);
    const templates = await generateProductSuiteTemplates({
      name: preset.name,
      platform: preset.platform,
      count: typeof req.body.count === 'number' ? req.body.count : 10,
      referenceImages,
    });
    const updated = await prisma.productSuitePreset.update({
      where: { id: preset.id },
      data: { templates: JSON.stringify(templates) },
    });
    res.json(serializeProductSuitePreset(updated));
  }),
);

adminRouter.delete(
  '/product-suite-presets/:id',
  param('id').isUUID().withMessage('id must be a UUID'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const existing = await prisma.productSuitePreset.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new HttpError(404, 'Product suite preset not found');
    await prisma.productSuitePreset.delete({ where: { id: req.params.id } });
    const previous = serializeProductSuitePreset(existing);
    const storageDirectory = await resolveImageStorageDirectory(existing.storageDir, previous.referenceImages);
    await removeProductSuitePresetDirectory(req.params.id, storageDirectory);
    res.json({ success: true });
  }),
);

adminRouter.get('/product-suite-category-presets', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  const presets = await prisma.productCategoryPreset.findMany({ orderBy: { updatedAt: 'desc' } });
  res.json(presets.map(serializeProductCategoryPreset));
}));

adminRouter.post(
  '/product-suite-category-presets',
  ...categoryPresetFieldsValidator,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const name = (req.body.name as string).trim();
    const duplicate = await prisma.productCategoryPreset.findUnique({ where: { name } });
    if (duplicate) throw new HttpError(409, 'A category preset with this name already exists');
    const preset = await prisma.productCategoryPreset.create({
      data: {
        name,
        isActive: req.body.isActive,
        templates: JSON.stringify(req.body.templates as ProductSuitePromptItem[]),
        subcategories: JSON.stringify(req.body.subcategories || []),
      },
    });
    res.status(201).json(serializeProductCategoryPreset(preset));
  }),
);

adminRouter.put(
  '/product-suite-category-presets/:id',
  param('id').isUUID().withMessage('id must be a UUID'),
  ...categoryPresetFieldsValidator,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const existing = await prisma.productCategoryPreset.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new HttpError(404, 'Product category preset not found');
    const name = (req.body.name as string).trim();
    const duplicate = await prisma.productCategoryPreset.findFirst({ where: { name, id: { not: existing.id } } });
    if (duplicate) throw new HttpError(409, 'A category preset with this name already exists');
    const preset = await prisma.productCategoryPreset.update({
      where: { id: existing.id },
      data: {
        name,
        isActive: req.body.isActive,
        templates: JSON.stringify(req.body.templates as ProductSuitePromptItem[]),
        subcategories: req.body.subcategories === undefined
          ? existing.subcategories
          : JSON.stringify(req.body.subcategories),
      },
    });
    res.json(serializeProductCategoryPreset(preset));
  }),
);

adminRouter.delete(
  '/product-suite-category-presets/:id',
  param('id').isUUID().withMessage('id must be a UUID'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const existing = await prisma.productCategoryPreset.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new HttpError(404, 'Product category preset not found');
    await prisma.productCategoryPreset.delete({ where: { id: existing.id } });
    res.json({ success: true });
  }),
);

adminRouter.delete(
  '/images/:id',
  param('id').isUUID().withMessage('id must be a UUID'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const image = await claimImageForHardDeletion(prisma, req.params.id);
    const storageDirectory = await resolveImageStorageDirectory(
      image.storageDir,
      [image.imageUrl, image.thumbnailUrl],
    );
    const removal = await getImageStorage(storageDirectory)
      .remove([image.imageUrl, image.thumbnailUrl]);
    if (removal.failedPaths.length > 0) {
      throw new HttpError(503, 'Unable to delete stored image files; retry the request');
    }
    await prisma.generatedImage.delete({ where: { id: image.id, status: 'deleting' } }).catch(error => {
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
      select: { id: true, status: true, videoUrl: true, storageDir: true, archiveReviewRequired: true },
    });
    if (!video) throw new HttpError(404, 'Not found');
    if (isVideoArchiveOnReviewHold(video.id) || video.archiveReviewRequired || !['completed', 'failed'].includes(video.status)
      || (video.status === 'completed' && !isLocalVideoUrl(video.videoUrl))) {
      throw new HttpError(409, 'Video generation is still in progress or under review');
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
