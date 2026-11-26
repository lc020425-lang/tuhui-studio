import { Router, Response } from 'express';
import { query } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { readableProviderName } from '../../services/providerLabels';
import { imageUrlForAccess, thumbnailUrlForAccess } from '../../services/imageAccess';
import { getKeepRateStats } from '../../services/imageLifecycle';
import { parseStatsRange } from './statsRange';
import { MANAGED_USER_SELECT, serializeManagedUser } from './account.view';

const statsRangeValidation = [
  query('start').optional().matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('start must be YYYY-MM-DD'),
  query('end').optional().matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('end must be YYYY-MM-DD'),
];

export function registerAnalyticsRoutes(adminRouter: Router): void {
  adminRouter.get(
    '/dashboard',
    ...statsRangeValidation,
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const range = parseStatsRange(req.query as Record<string, unknown>);
      const createdAt = { gte: range.start, lt: range.endExclusive };
      // 用数据库聚合代替「全量查出再在内存里 filter」：记录数随生成量线性增长，
      // 这里只需要按状态计数，交给 PostgreSQL 做 group by 即可。
      const [imageStatusCounts, videoStatusCounts, todayImages, todayVideos, keptInRange, providers, recentImages, globalKeepRate, pendingApprovalCount] = await Promise.all([
        prisma.generatedImage.groupBy({ by: ['status'], where: { createdAt }, _count: { _all: true } }),
        prisma.generatedVideo.groupBy({ by: ['status'], where: { createdAt }, _count: { _all: true } }),
        prisma.generatedImage.count({ where: { createdAt: { gte: range.endDay, lt: range.endExclusive } } }),
        typeof prisma.generatedVideo?.count === 'function'
          ? prisma.generatedVideo.count({ where: { createdAt: { gte: range.endDay, lt: range.endExclusive } } })
          : Promise.resolve(0),
        prisma.generatedImage.count({ where: { status: 'completed', lifecycle: 'kept', keptAt: { gte: range.start, lt: range.endExclusive } } }),
        prisma.apiConfig.findMany({ select: { provider: true, isActive: true, displayName: true } }),
        prisma.generatedImage.findMany({
          where: process.env.ADMIN_HIDE_EMPTY_PROMPT_IMAGES === 'true' ? { createdAt, prompt: { not: '' } } : { createdAt },
          take: 10,
          orderBy: { createdAt: 'desc' },
          select: { id: true, prompt: true, provider: true, status: true, createdAt: true, thumbnailUrl: true, imageUrl: true, isPublic: true, accessToken: true },
        }),
        getKeepRateStats(),
        typeof prisma.user?.count === 'function'
          ? prisma.user.count({ where: { approvalStatus: 'pending' } })
          : Promise.resolve(0),
      ]);
      const PENDING_STATUSES = ['pending', 'running', 'queued', 'in_progress', 'processing'];
      const countByStatus = (rows: Array<{ status: string; _count: { _all: number } }>, statuses: string[]) =>
        rows.reduce((sum, row) => (statuses.includes(row.status) ? sum + row._count._all : sum), 0);
      const totalImages = imageStatusCounts.reduce((sum, row) => sum + row._count._all, 0);
      const totalVideos = videoStatusCounts.reduce((sum, row) => sum + row._count._all, 0);
      const providerLabels = new Map(providers.map(provider => [provider.provider, provider.displayName]));
      const imageSuccess = countByStatus(imageStatusCounts, ['completed']);
      const videoSuccess = countByStatus(videoStatusCounts, ['completed']);
      const kept = keptInRange;
      const failed = countByStatus(imageStatusCounts, ['failed']) + countByStatus(videoStatusCounts, ['failed']);
      const pending = countByStatus(imageStatusCounts, PENDING_STATUSES) + countByStatus(videoStatusCounts, PENDING_STATUSES);
      res.json({
        range: { start: range.startKey, end: range.endKey, days: range.days },
        totalImages,
        totalVideos,
        todayImages,
        todayVideos,
        rangeSummary: {
          total: totalImages + totalVideos,
          totalImages,
          totalVideos,
          imageSuccess,
          videoSuccess,
          kept,
          failed,
          pending,
          keepRate: imageSuccess > 0 ? Math.round((kept / imageSuccess) * 10_000) / 100 : 0,
        },
        keepRate: globalKeepRate,
        pendingApprovalCount,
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
      const [generatedImages, generatedVideos, keptRows, providerConfigs] = await Promise.all([
        prisma.generatedImage.findMany({
          where: { status: 'completed', createdAt: { gte: range.start, lt: range.endExclusive } },
          select: { provider: true, model: true, createdAt: true },
        }),
        typeof prisma.generatedVideo?.findMany === 'function'
          ? prisma.generatedVideo.findMany({
              where: { status: 'completed', createdAt: { gte: range.start, lt: range.endExclusive } },
              select: { provider: true, model: true, createdAt: true },
            })
          : Promise.resolve([]),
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
      generatedImages.forEach(item => bump(item.provider, item.model, range.dayKey(item.createdAt), 'generated'));
      generatedVideos.forEach(item => bump(item.provider, item.model, range.dayKey(item.createdAt), 'generated'));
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
      const [users, total, pendingUsers] = await Promise.all([
        prisma.user.findMany({
          where,
          skip: (page - 1) * limit,
          take: limit,
          orderBy: { createdAt: 'desc' },
          select: MANAGED_USER_SELECT,
        }),
        prisma.user.count({ where }),
        prisma.user.findMany({
          where: { approvalStatus: 'pending' },
          orderBy: { createdAt: 'asc' },
          select: MANAGED_USER_SELECT,
        }),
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
        pendingApprovals: pendingUsers.map(serializeManagedUser),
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
}
