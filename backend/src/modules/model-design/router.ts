import { Router } from 'express';
import { body, param, query } from 'express-validator';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { HttpError } from '../../utils/httpError';
import { handleValidationErrors } from '../../middleware/validation';
import { requireUserPermission, userAuthMiddleware, type UserAuthRequest } from '../../middleware/auth';
import { videoImageUploadRateLimit } from '../../middleware/rateLimits';
import { stageReferenceBuffer } from '../../services/workspaceReferences';
import {
  MODEL_ASSET_KINDS,
  MODEL_ASSET_SCOPES,
  createModelAsset,
  deleteModelAsset,
  listModelAssets,
  readModelAssetBytes,
  resolveModelAssetFile,
  updateModelAsset,
  type ModelAssetKind,
  type ModelAssetScope,
} from './assets.service';
import {
  fetchExternalMediaBytes,
  getModelDesignStatus,
  invalidateExternalLibraryCache,
  queryCostumeCatalog,
  queryPortraitCatalog,
  queryPoseCatalog,
} from './externalLibrary.service';
import {
  verifyExternalMediaSignature,
  verifyModelAssetSignature,
  type ModelAssetVariant,
} from './mediaSign';

export const modelDesignRouter = Router();

async function isUserAdmin(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
  if (!user) return false;
  const admin = await prisma.admin.findUnique({ where: { username: user.username }, select: { id: true } });
  return Boolean(admin);
}

// ── Signed Media Endpoints (used by <img> and same-origin Canvas stitching) ──

modelDesignRouter.get(
  '/media/asset/:id',
  param('id').isUUID().withMessage('invalid asset id'),
  query('variant').optional().isIn(['original', 'thumb', 'depth']),
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const variant = (req.query.variant as ModelAssetVariant | undefined) || 'original';
    if (!verifyModelAssetSignature(req.params.id, variant, req.query.sig, req.query.exp)) {
      res.sendStatus(404);
      return;
    }
    const { filePath, mimeType } = await resolveModelAssetFile(req.params.id, variant);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.sendFile(filePath, error => {
      if (error && !res.headersSent) res.sendStatus(404);
    });
  }),
);

modelDesignRouter.get(
  '/external-media',
  query('ref').isString().trim().isLength({ min: 1, max: 512 }),
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const ref = String(req.query.ref || '');
    if (!verifyExternalMediaSignature(ref, req.query.sig, req.query.exp)) {
      res.sendStatus(404);
      return;
    }
    const { bytes, mimeType } = await fetchExternalMediaBytes(ref);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.send(bytes);
  }),
);

// ── Authenticated API Routes ─────────────────────────────────────────────────

modelDesignRouter.use(userAuthMiddleware, requireUserPermission('canUseWorkspace'));

modelDesignRouter.get('/status', asyncHandler<UserAuthRequest>(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await getModelDesignStatus(req.userId!));
}));

modelDesignRouter.post('/refresh-cache', asyncHandler<UserAuthRequest>(async (req, res) => {
  invalidateExternalLibraryCache();
  res.json(await getModelDesignStatus(req.userId!));
}));

modelDesignRouter.get(
  '/catalog/:kind',
  param('kind').isIn(['poses', 'costumes', 'portraits', 'products']),
  query('source').optional().isIn(['all', 'team', 'external']),
  query('q').optional().isString().isLength({ max: 120 }),
  query('category').optional().isString().isLength({ max: 80 }),
  query('subCategory').optional().isString().isLength({ max: 80 }),
  query('catalogSource').optional().isString().isLength({ max: 40 }),
  query('primaryCategory').optional().isString().isLength({ max: 20 }),
  query('angle').optional().isString().isLength({ max: 32 }),
  query('tag').optional().isString().isLength({ max: 60 }),
  query('featured').optional().isIn(['true', 'false']),
  query('popular').optional().isIn(['true', 'false']),
  query('sfw').optional().isIn(['true', 'false']),
  query('grouped').optional().isIn(['true', 'false']),
  query('page').optional().isInt({ min: 1, max: 500 }).toInt(),
  query('pageSize').optional().isInt({ min: 12, max: 120 }).toInt(),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const kind = req.params.kind;
    const params = {
      source: (req.query.source as 'all' | 'team' | 'external' | undefined) || 'all',
      q: typeof req.query.q === 'string' ? req.query.q : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      subCategory: typeof req.query.subCategory === 'string' ? req.query.subCategory : '',
      catalogSource: typeof req.query.catalogSource === 'string' ? req.query.catalogSource : '',
      primaryCategory: typeof req.query.primaryCategory === 'string' ? req.query.primaryCategory : '',
      angle: typeof req.query.angle === 'string' ? req.query.angle : '',
      tag: typeof req.query.tag === 'string' ? req.query.tag : '',
      featured: req.query.featured === 'true',
      popular: req.query.popular === 'true',
      sfw: req.query.sfw !== 'false',
      grouped: req.query.grouped !== 'false',
      page: typeof req.query.page === 'number' ? req.query.page : 1,
      pageSize: typeof req.query.pageSize === 'number' ? req.query.pageSize : 36,
    };

    if (kind === 'poses') {
      res.json(await queryPoseCatalog(req.userId!, params));
      return;
    }
    if (kind === 'costumes') {
      res.json(await queryCostumeCatalog(req.userId!, params));
      return;
    }
    if (kind === 'portraits') {
      res.json(await queryPortraitCatalog(req.userId!, params));
      return;
    }
    // products: purely from team/personal custom asset library
    const items = await listModelAssets(req.userId!, {
      kind: 'product',
      q: params.q,
      category: params.category,
      sfw: params.sfw,
    });
    res.json({
      items,
      page: 1,
      pageSize: items.length || 36,
      total: items.length,
      totalPages: 1,
      facets: {
        categories: [...new Set(items.map(i => i.category).filter(Boolean))].map(value => ({
          value,
          count: items.filter(i => i.category === value).length,
        })),
      },
    });
  }),
);

modelDesignRouter.get(
  '/assets',
  query('kind').optional().isIn([...MODEL_ASSET_KINDS]),
  query('q').optional().isString().isLength({ max: 120 }),
  query('category').optional().isString().isLength({ max: 80 }),
  query('scope').optional().isIn(['all', 'mine', 'team']),
  query('sfw').optional().isIn(['true', 'false']),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const items = await listModelAssets(req.userId!, {
      kind: req.query.kind as ModelAssetKind | undefined,
      q: typeof req.query.q === 'string' ? req.query.q : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      scope: (req.query.scope as 'all' | 'mine' | 'team' | undefined) || 'all',
      sfw: req.query.sfw !== 'false',
    });
    res.json({ items, total: items.length });
  }),
);

modelDesignRouter.post(
  '/assets',
  videoImageUploadRateLimit,
  body('kind').isIn([...MODEL_ASSET_KINDS]).withMessage('不支持的素材类型'),
  body('name').isString().trim().isLength({ min: 1, max: 80 }).withMessage('素材名称需为 1–80 字符'),
  body('category').optional().isString().isLength({ max: 48 }),
  body('subCategory').optional().isString().isLength({ max: 48 }),
  body('tags').optional().isArray({ max: 16 }),
  body('promptHint').optional().isString().isLength({ max: 800 }),
  body('image').optional().isString(),
  body('depthImage').optional().isString(),
  body('fromGenerationId').optional().isUUID(),
  body('scope').optional().isIn([...MODEL_ASSET_SCOPES]),
  body('isNsfw').optional().isBoolean(),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    const created = await createModelAsset(req.userId!, {
      kind: req.body.kind as ModelAssetKind,
      name: String(req.body.name),
      category: typeof req.body.category === 'string' ? req.body.category : '',
      subCategory: typeof req.body.subCategory === 'string' ? req.body.subCategory : '',
      tags: Array.isArray(req.body.tags) ? req.body.tags : [],
      promptHint: typeof req.body.promptHint === 'string' ? req.body.promptHint : '',
      image: typeof req.body.image === 'string' ? req.body.image : undefined,
      depthImage: typeof req.body.depthImage === 'string' ? req.body.depthImage : undefined,
      fromGenerationId: typeof req.body.fromGenerationId === 'string' ? req.body.fromGenerationId : undefined,
      scope: req.body.scope as ModelAssetScope | undefined,
      isNsfw: req.body.isNsfw === true,
    });
    res.status(201).json(created);
  }),
);

modelDesignRouter.patch(
  '/assets/:id',
  param('id').isUUID(),
  body('name').optional().isString().trim().isLength({ min: 1, max: 80 }),
  body('category').optional().isString().isLength({ max: 48 }),
  body('subCategory').optional().isString().isLength({ max: 48 }),
  body('tags').optional().isArray({ max: 16 }),
  body('promptHint').optional().isString().isLength({ max: 800 }),
  body('scope').optional().isIn([...MODEL_ASSET_SCOPES]),
  body('isNsfw').optional().isBoolean(),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    const admin = await isUserAdmin(req.userId!);
    const updated = await updateModelAsset(req.params.id, req.userId!, admin, {
      ...(req.body.name !== undefined ? { name: String(req.body.name) } : {}),
      ...(req.body.category !== undefined ? { category: String(req.body.category) } : {}),
      ...(req.body.subCategory !== undefined ? { subCategory: String(req.body.subCategory) } : {}),
      ...(req.body.tags !== undefined ? { tags: req.body.tags } : {}),
      ...(req.body.promptHint !== undefined ? { promptHint: String(req.body.promptHint) } : {}),
      ...(req.body.scope !== undefined ? { scope: req.body.scope as ModelAssetScope } : {}),
      ...(req.body.isNsfw !== undefined ? { isNsfw: Boolean(req.body.isNsfw) } : {}),
    });
    res.json(updated);
  }),
);

modelDesignRouter.delete(
  '/assets/:id',
  param('id').isUUID(),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    const admin = await isUserAdmin(req.userId!);
    await deleteModelAsset(req.params.id, req.userId!, admin);
    res.json({ deleted: true });
  }),
);

modelDesignRouter.post(
  '/stage-reference',
  videoImageUploadRateLimit,
  body('source').isIn(['asset', 'external']),
  body('assetId').optional().isUUID(),
  body('variant').optional().isIn(['original', 'depth']),
  body('externalRef').optional().isString().trim().isLength({ min: 1, max: 512 }),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    let bytes: Buffer;
    if (req.body.source === 'asset') {
      if (!req.body.assetId) throw new HttpError(400, '缺少素材 ID');
      const variant = req.body.variant === 'depth' ? 'depth' : 'original';
      bytes = await readModelAssetBytes(String(req.body.assetId), variant, req.userId!);
    } else {
      if (!req.body.externalRef) throw new HttpError(400, '缺少外部参考图路径');
      const fetched = await fetchExternalMediaBytes(String(req.body.externalRef));
      bytes = fetched.bytes;
    }
    const staged = await stageReferenceBuffer(req.userId!, bytes);
    res.json(staged);
  }),
);
