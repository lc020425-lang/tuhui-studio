import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Router, Response } from 'express';
import { body, param } from 'express-validator';
import { prisma } from '../utils/prisma';
import { asyncHandler } from '../utils/asyncHandler';
import { generateRateLimit } from '../middleware/rateLimits';
import { handleValidationErrors } from '../middleware/validation';
import {
  isCustomProviderName,
  isSupportedProvider,
  normalizeProviderName,
  supportedProviderNames,
} from '../services/aiProviders';
import { generateImage, GenerateImageRequest } from '../services/generation';
import { generationProgressFromDiagnostics } from '../services/generationRunner';
import { expectedGenerationMs } from '../services/generationEstimates';
import { imageMaster } from '../services/imageArtifacts';
import { resolveImageStorageDirectory } from '../services/imageStorage';
import { imageUrlForAccess, thumbnailUrlForAccess } from '../services/imageAccess';
import {
  requireAnyUserPermission,
  userAuthMiddleware,
  UserAuthRequest,
} from '../middleware/auth';
import { withDatabaseRetry } from '../utils/databaseRetry';
import { setImagesKept } from '../services/imageLifecycle';
import {
  aspectRatioError,
  customAspectRatioError,
  IMAGE_ASPECT_RATIOS,
  IMAGE_SCALE_SIZES,
  isCustomImageAspectRatio,
  isImageAspectRatio,
  resolveImageModelPreset,
} from '../services/imageModelPresets';

import { loadStagedReferenceBuffers, stageStudioReference } from '../services/workspaceReferences';
import { videoImageUploadRateLimit } from '../middleware/rateLimits';

export const generateRouter = Router();

// Generation requests have a separate authenticated body policy in the module manifest.

const LEGACY_ALLOWED_SIZES = [
  '256x256', '512x512', '1024x1024', '1024x1280', '768x1024', '1024x1536',
  '1024x1792', '1024x768', '1536x1024', '1792x1024', '2048x2048', '4096x4096',
  '1024x1365', '1365x1024', '1088x1920', '1920x1088', '2560x1440', '1440x2560',
];
const ALLOWED_SIZES = new Set<string>([
  ...LEGACY_ALLOWED_SIZES,
  ...Object.values(IMAGE_SCALE_SIZES).flatMap(scale => Object.values(scale).map(size => `${size.width}x${size.height}`)),
  ...IMAGE_ASPECT_RATIOS.map(ratio => {
    const size = resolveImageModelPreset('custom', 'default', ratio, {});
    return `${size.width}x${size.height}`;
  }),
]);
const isConfiguredProviderIdentifier = (value: string) => isSupportedProvider(value) || isCustomProviderName(value);

function positiveIntOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function sanitizePublicStatusError(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]')
    .slice(0, 300);
}

function publicGenerationDiagnostics(value: string | undefined, attempts = 0) {
  const empty = {
    errorType: null,
    statusCode: null,
    retryable: false,
    upscaled: false,
    cropped: false,
    padded: false,
    requestedWidth: null as number | null,
    requestedHeight: null as number | null,
    originalWidth: null as number | null,
    originalHeight: null as number | null,
    outputWidth: null as number | null,
    outputHeight: null as number | null,
    phase: null as 'request' | 'generate' | 'download' | null,
    attempt: attempts > 0 ? attempts : null,
    timings: null as Record<string, number> | null,
    phaseStartedAt: null as number | null,
  };
  if (!value) return empty;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const diagnostics = parsed as Record<string, unknown>;
    const progress = generationProgressFromDiagnostics(value);
    return {
      errorType: typeof diagnostics.error_type === 'string' ? diagnostics.error_type : null,
      failureCode: typeof diagnostics.failure_code === 'string' ? diagnostics.failure_code : null,
      failureScope: typeof diagnostics.failure_scope === 'string' ? diagnostics.failure_scope : null,
      publicError: typeof diagnostics.public_error === 'string' ? diagnostics.public_error : null,
      statusCode: typeof diagnostics.status_code === 'number' ? diagnostics.status_code : null,
      retryable: diagnostics.retryable === true,
      upscaled: diagnostics.upscaled === true,
      cropped: diagnostics.cropped === true,
      padded: diagnostics.padded === true,
      requestedWidth: positiveIntOrNull(diagnostics.requested_width),
      requestedHeight: positiveIntOrNull(diagnostics.requested_height),
      originalWidth: positiveIntOrNull(diagnostics.original_width),
      originalHeight: positiveIntOrNull(diagnostics.original_height),
      outputWidth: positiveIntOrNull(diagnostics.output_width),
      outputHeight: positiveIntOrNull(diagnostics.output_height),
      phase: progress.phase ?? null,
      attempt: progress.attempt ?? empty.attempt,
      timings: progress.timings ?? null,
      phaseStartedAt: progress.phaseStartedAt ?? null,
    };
  } catch {
    return empty;
  }
}

generateRouter.post('/references', userAuthMiddleware, requireAnyUserPermission('canUseWorkspace'), videoImageUploadRateLimit, asyncHandler<UserAuthRequest>(async (req,res) => {
  res.json(await stageStudioReference(req.userId!, req.body.image));
}));

// Restore an existing temporary upload only at the owner's request. Reading a
// draft must neither stage a second copy nor extend the original 24h expiry.
generateRouter.get(
  '/references/:id',
  userAuthMiddleware,
  requireAnyUserPermission('canUseWorkspace'),
  param('id').isUUID(),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const [reference] = await loadStagedReferenceBuffers(req.userId!, [req.params.id]);
    res.setHeader('Content-Disposition', 'attachment');
    res.type(reference.mime).send(reference.bytes);
  }),
);

generateRouter.post(
  '/',
  userAuthMiddleware,
  requireAnyUserPermission('canUseWorkspace', 'canUseProductSuite'),
  generateRateLimit,
  body('prompt')
    .isString().withMessage('prompt must be a string')
    .trim()
    .isLength({ min: 1, max: 32000 }).withMessage('prompt must contain 1 to 32000 characters'),
  body('negPrompt')
    .optional()
    .isString().withMessage('negPrompt must be a string')
    .trim()
    .isLength({ max: 2000 }).withMessage('negPrompt must contain at most 2000 characters'),
  body('provider')
    .isString().withMessage('provider must be a string')
    .customSanitizer(value => normalizeProviderName(String(value)))
    .custom(isConfiguredProviderIdentifier)
    .withMessage(`provider must be one of: ${supportedProviderNames.join(', ')}, logical or a configured custom provider`),
  body('model')
    .isString().withMessage('model must be a string')
    .trim()
    .isLength({ min: 1, max: 128 }).withMessage('model must contain 1 to 128 characters'),
  body('keepMaster').optional().custom(value => typeof value === 'boolean').withMessage('keepMaster must be a boolean'),
  body('limitFileSize').optional().custom(value => typeof value === 'boolean').withMessage('limitFileSize must be a boolean'),
  body('style').optional().isString().trim().isLength({ max: 80 }).withMessage('style is too long'),
  body('productCategory').optional().isString().trim().isLength({ max: 80 }).withMessage('productCategory is too long'),
  body('aspectRatio').optional().custom(isImageAspectRatio).withMessage(aspectRatioError()),
  body('customAspectRatio').optional().custom(isCustomImageAspectRatio).withMessage(customAspectRatioError()),
  body().custom((_value, { req }) => {
    if (req.body.aspectRatio !== undefined && req.body.customAspectRatio !== undefined) {
      throw new Error('aspectRatio and customAspectRatio cannot be submitted together');
    }
    return true;
  }),
  body('width').if((_value, { req }) => req.body.aspectRatio === undefined && req.body.customAspectRatio === undefined).optional().isInt().withMessage('width must be an integer').toInt(),
  body('height').if((_value, { req }) => req.body.aspectRatio === undefined && req.body.customAspectRatio === undefined).optional().isInt().withMessage('height must be an integer').toInt(),
  body('resolution').optional().isIn(['1k', '2k', '4k']).withMessage('resolution must be 1k, 2k or 4k'),
  body('quality').optional().isIn(['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'standard', 'hd'])
    .withMessage('quality must be auto, low, medium, high, xhigh, max, standard or hd'),
  body('outputFormat').optional().isIn(['png', 'jpeg', 'webp', 'gif'])
    .withMessage('outputFormat must be png, jpeg, webp or gif'),
  body('outputCompression').optional().isInt({ min: 0, max: 100 })
    .withMessage('outputCompression must be an integer from 0 to 100').toInt(),
  body('frameCount').optional().isInt({ min: 1, max: 120 })
    .withMessage('frameCount must be an integer from 1 to 120').toInt(),
  body('frameDurationMs').optional().isInt({ min: 10, max: 10000 })
    .withMessage('frameDurationMs must be an integer from 10 to 10000').toInt(),
  body('background').optional().isIn(['auto', 'opaque', 'transparent'])
    .withMessage('background must be auto, opaque or transparent'),
  body('inputFidelity').optional().isIn(['low', 'high'])
    .withMessage('inputFidelity must be low or high'),
  body('moderation').optional().isIn(['auto', 'low'])
    .withMessage('moderation must be auto or low'),
  body().custom((_value, { req }) => {
    if (req.body.background === 'transparent' && req.body.outputFormat === 'jpeg') {
      throw new Error('透明背景仅支持 PNG 或 WebP 输出格式，不支持 JPEG');
    }
    if ((req.body.frameCount !== undefined || req.body.frameDurationMs !== undefined) && req.body.outputFormat !== 'gif') {
      throw new Error('frameCount and frameDurationMs are only supported when outputFormat is gif');
    }
    return true;
  }),
  body('responseFormat').optional().isIn(['b64_json', 'url'])
    .withMessage('responseFormat must be b64_json or url'),
  body('sourceImage')
    .optional()
    .isString().withMessage('sourceImage must be a string')
    .customSanitizer(value => typeof value === 'string'
      ? value.replace(/^data:image\/jpg;/i, 'data:image/jpeg;')
      : value)
    .custom(value => {
      if (!value) return true;
      if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(value)) {
        throw new Error('sourceImage must be a PNG, JPEG, WebP, or GIF data URI');
      }
      // Max ~14MB base64 ≈ 10MB raw image
      if (Buffer.byteLength(value, 'utf8') > 14 * 1024 * 1024) {
        throw new Error('sourceImage exceeds the 10 MB size limit');
      }
      return true;
    }),
  body('referenceIds').optional().isArray({ min: 1, max: 16 }),
  body('referenceIds.*').isUUID(),
  body().custom((_value,{req}) => !req.body.referenceIds || !(req.body.sourceImages || req.body.sourceImage || req.body.mask)).withMessage('referenceIds cannot be combined with inline images'),
  body('sourceImages')
    .optional()
    .isArray({ min: 1, max: 16 }).withMessage('sourceImages must be an array of 1 to 16 images')
    .custom((items: unknown[]) => {
      let totalBytes = 0;
      for (const item of items) {
        if (typeof item !== 'string') throw new Error('Each item in sourceImages must be a string');
        const normalized = item.replace(/^data:image\/jpg;/i, 'data:image/jpeg;');
        if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(normalized)) {
          throw new Error('Each item in sourceImages must be a PNG, JPEG, WebP, or GIF data URI');
        }
        const len = Buffer.byteLength(normalized, 'utf8');
        if (len > 14 * 1024 * 1024) {
          throw new Error('A reference image in sourceImages exceeds the 10 MB size limit');
        }
        totalBytes += len;
      }
      if (totalBytes > 40 * 1024 * 1024) {
        throw new Error('Total sourceImages size exceeds the 30 MB limit');
      }
      return true;
    }),
  body('maskMode').optional().isIn(['native', 'guided']).withMessage('Invalid mask edit mode'),
  body('mask')
    .optional()
    .isString().withMessage('mask must be a string')
    .custom(value => {
      if (!value) return true;
      if (!/^data:image\/png;base64,/i.test(value)) throw new Error('mask must be a PNG data URI');
      if (Buffer.byteLength(value, 'utf8') > 8 * 1024 * 1024) throw new Error('mask exceeds the 6 MB size limit');
      return true;
    }),
  body().custom((_value, { req }) => {
    if (req.body.mask && !req.body.sourceImage) throw new Error('mask requires sourceImage');
    return true;
  }),
  body('strength')
    .if((_value, { req }) => req.body.aspectRatio === undefined && req.body.customAspectRatio === undefined)
    .optional()
    .isFloat({ min: 0.01, max: 1 }).withMessage('strength must be between 0.01 and 1').toFloat(),
  body('seed')
    .if((_value, { req }) => req.body.aspectRatio === undefined && req.body.customAspectRatio === undefined)
    .optional()
    .isInt({ min: 0, max: 2_147_483_647 }).withMessage('seed must be an integer from 0 to 2147483647').toInt(),
  body('idempotencyKey')
    .optional()
    .isString().withMessage('idempotencyKey must be a string')
    .trim()
    .isLength({ max: 128 }).withMessage('idempotencyKey must contain at most 128 characters'),
  body('action')
    .optional()
    .isIn(['workspace', 'model-design']).withMessage('action must be workspace or model-design'),
  body().custom((_value, { req }) => {
    if (
      req.body.aspectRatio !== undefined
      || req.body.customAspectRatio !== undefined
      || (req.body.width === undefined && req.body.height === undefined)
    ) {
      return true;
    }
    const width = req.body.width ?? 1024;
    const height = req.body.height ?? 1024;
    return ALLOWED_SIZES.has(`${width}x${height}`);
  }).withMessage('width and height combination is not supported'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const hasRatio = req.body.aspectRatio !== undefined || req.body.customAspectRatio !== undefined;
    const request: GenerateImageRequest = {
      ...(req.body.referenceIds ? {referenceIds:req.body.referenceIds} : {}),
      prompt:      req.body.prompt,
      negPrompt:   req.body.negPrompt || '',
      provider:    req.body.provider,
      model:       req.body.model,
      aspectRatio: req.body.aspectRatio,
      customAspectRatio: req.body.customAspectRatio,
      style:       typeof req.body.style === 'string' && req.body.style.trim() ? req.body.style.trim() : 'default',
      productCategory: req.body.productCategory,
      ...(hasRatio || req.body.width === undefined ? {} : { width: req.body.width }),
      ...(hasRatio || req.body.height === undefined ? {} : { height: req.body.height }),
      quality:     req.body.quality,
      outputFormat: req.body.outputFormat,
      outputCompression: req.body.outputCompression,
      ...(req.body.frameCount !== undefined ? { frameCount: req.body.frameCount } : {}),
      ...(req.body.frameDurationMs !== undefined ? { frameDurationMs: req.body.frameDurationMs } : {}),
      ...(req.body.background ? { background: req.body.background } : {}),
      ...(req.body.inputFidelity ? { inputFidelity: req.body.inputFidelity } : {}),
      ...(req.body.moderation ? { moderation: req.body.moderation } : {}),
      responseFormat: req.body.responseFormat,
      resolution:  req.body.resolution,
      limitFileSize: req.body.limitFileSize,
      ...(req.body.keepMaster === true ? { keepMaster: true } : {}),
      sourceImage: req.body.sourceImage || (Array.isArray(req.body.sourceImages) && req.body.sourceImages.length > 0 ? String(req.body.sourceImages[0]).replace(/^data:image\/jpg;/i, 'data:image/jpeg;') : undefined),
      ...(Array.isArray(req.body.sourceImages) && req.body.sourceImages.length > 0
        ? { sourceImages: (req.body.sourceImages as string[]).map(item => item.replace(/^data:image\/jpg;/i, 'data:image/jpeg;')) }
        : {}),
      mask:        req.body.mask,
      maskMode:    req.body.maskMode,
      strength:    req.body.strength,
      seed:        req.body.seed,
      idempotencyKey: typeof req.body.idempotencyKey === 'string' && req.body.idempotencyKey.trim()
        ? req.body.idempotencyKey.trim()
        : req.get('Idempotency-Key') || undefined,
    };
    const action = req.body.action === 'model-design' ? 'model-design' : undefined;
    const result = await generateImage(request, req.ip || '', req.userId!, action ? { action } : {});
    res.json(result);
  }),
);

generateRouter.get(
  '/by-idempotency/:key',
  param('key').isString().trim().isLength({ min: 1, max: 128 }),
  handleValidationErrors, userAuthMiddleware,
  requireAnyUserPermission('canUseWorkspace', 'canUseProductSuite'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const image = await withDatabaseRetry('Find accepted generation', () => prisma.generatedImage.findUnique({
      where: { userId_idempotencyKey: { userId: req.userId!, idempotencyKey: req.params.key } },
      select: { id: true },
    }));
    if (!image) { res.status(404).json({ error: '尚未找到该提交记录' }); return; }
    res.json(image);
  }),
);

generateRouter.get(
  '/status/:id',
  param('id').isUUID().withMessage('id must be a UUID'),
  handleValidationErrors,
  userAuthMiddleware,
  requireAnyUserPermission('canUseWorkspace', 'canUseProductSuite'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const image = await withDatabaseRetry('Read generation status', () => (
      prisma.generatedImage.findUnique({
        where: { id: req.params.id, userId: req.userId! },
        select: {
          id: true,
          status: true,
          imageUrl: true,
          error: true,
          diagnostics: true,
          attempts: true,
          duration: true,
          execution: true,
          isPublic: true,
          accessToken: true,
          thumbnailUrl: true,
          provider: true,
          model: true,
          width: true,
          height: true,
        },
      })
    ));
    if (!image) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const { isPublic: _isPublic, accessToken: _accessToken, diagnostics, attempts, thumbnailUrl: _thumbnail, provider, model, width, height, ...status } = image;
    const expectedMs = status.status === 'pending' || status.status === 'running'
      ? expectedGenerationMs({ provider, model, width, height, execution: status.execution })
      : undefined;
    const diag = publicGenerationDiagnostics(diagnostics, attempts);
    const { outputWidth, outputHeight, ...publicDiag } = diag;
    const resolvedWidth = outputWidth ?? positiveIntOrNull(width);
    const resolvedHeight = outputHeight ?? positiveIntOrNull(height);
    const requestedWidth = publicDiag.requestedWidth
      ?? (status.status === 'pending' || status.status === 'running' ? positiveIntOrNull(width) : null);
    const requestedHeight = publicDiag.requestedHeight
      ?? (status.status === 'pending' || status.status === 'running' ? positiveIntOrNull(height) : null);
    res.json({
      ...status,
      ...publicDiag,
      width: resolvedWidth,
      height: resolvedHeight,
      requestedWidth,
      requestedHeight,
      error: status.error
        ? (('publicError' in publicDiag && publicDiag.publicError) || sanitizePublicStatusError(status.error))
        : status.error,
      ...(image.status === 'completed' && imageMaster(image.imageUrl, image.id) ? { masterAvailable: true } : {}),
      imageUrl: imageUrlForAccess(image),
      // A small preview the page can show at once while the full-size original loads.
      thumbnailUrl: thumbnailUrlForAccess(image),
      ...(expectedMs !== undefined ? { expectedMs } : {}),
    });
  }),
);

// A public rendition or its sharing token never grants access to the larger,
// potentially uncropped bytes. The path is derived from the owned attempt only.
generateRouter.get(
  '/:id/master',
  param('id').isUUID(),
  handleValidationErrors,
  userAuthMiddleware,
  requireAnyUserPermission('canUseWorkspace', 'canUseProductSuite', 'canUseGallery'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const image = await withDatabaseRetry('Read image master', () => prisma.generatedImage.findUnique({
      where: { id: req.params.id, userId: req.userId!, status: 'completed', lifecycle: { not: 'discarded' } },
      select: { id: true, imageUrl: true, storageDir: true },
    }));
    const master = image && imageMaster(image.imageUrl, image.id);
    const unavailable = () => res.status(404).json({ error: '高清原图不存在或已清理' });
    if (!image || !master) {
      unavailable();
      return;
    }
    const root = await resolveImageStorageDirectory(image.storageDir, ['/uploads/' + master.name]);
    const file = path.join(root, master.name);
    try {
      const info = await fs.lstat(file);
      if (!info.isFile()) { unavailable(); return; }
      const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev) {
          unavailable();
          return;
        }
        res.attachment('tuhui-' + image.id + '-master.' + master.extension);
        res.setHeader('Content-Length', opened.size);
        await pipeline(handle.createReadStream(), res);
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (res.destroyed) return;
      if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code || '')) {
        unavailable();
        return;
      }
      throw error;
    }
  }),
);

generateRouter.post(
  '/:id/viewed',
  param('id').isUUID().withMessage('id must be a UUID'),
  body('firstViewMs').isInt({ min: 0, max: 3_600_000 }).withMessage('firstViewMs must be 0 to 3600000').toInt(),
  handleValidationErrors,
  userAuthMiddleware,
  requireAnyUserPermission('canUseWorkspace', 'canUseProductSuite'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    // Only the first report counts, so later re-renders or other tabs cannot skew the comparison.
    await prisma.generatedImage.updateMany({
      where: { id: req.params.id, userId: req.userId!, firstViewMs: null },
      data: { firstViewMs: req.body.firstViewMs as number },
    });
    res.json({ success: true });
  }),
);

generateRouter.post(
  '/keep',
  body('ids').isArray({ min: 1, max: 50 }).withMessage('ids must contain 1 to 50 image IDs'),
  body('ids.*').isUUID().withMessage('ids must contain UUIDs'),
  body('keep').optional().isBoolean().withMessage('keep must be a boolean').toBoolean(),
  handleValidationErrors,
  userAuthMiddleware,
  requireAnyUserPermission('canUseWorkspace', 'canUseProductSuite'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const keep = req.body.keep !== false;
    const items = await setImagesKept(req.userId!, req.body.ids as string[], keep);
    res.json({ items });
  }),
);

generateRouter.post(
  '/:id/keep',
  param('id').isUUID().withMessage('id must be a UUID'),
  body('keep').optional().isBoolean().withMessage('keep must be a boolean').toBoolean(),
  handleValidationErrors,
  userAuthMiddleware,
  requireAnyUserPermission('canUseWorkspace', 'canUseProductSuite'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const keep = req.body.keep !== false;
    const [item] = await setImagesKept(req.userId!, [req.params.id], keep);
    res.json(item);
  }),
);
