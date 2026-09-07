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
import { imageUrlForAccess } from '../services/imageAccess';
import {
  requireAnyUserPermission,
  userAuthMiddleware,
  UserAuthRequest,
} from '../middleware/auth';
import { withDatabaseRetry } from '../utils/databaseRetry';
import { setImagesKept } from '../services/imageLifecycle';
import { verifiedImageSize } from '../services/generationImageSize';

export const generateRouter = Router();

// 注意：/api/generate 的 JSON body 上限(20MB)在 app.ts 里单独挂载，
// 以容纳图生图的 base64 图片；其余路由仍受全局 64kb 限制。

const ALLOWED_SIZES = new Set(['256x256', '512x512', '1024x1024', '2048x2048', '1792x1024', '1024x1792', '4096x4096']);
const isConfiguredProviderIdentifier = (value: string) => isSupportedProvider(value) || isCustomProviderName(value);

function publicGenerationDiagnostics(value: string | undefined) {
  if (!value) return { errorType: null, statusCode: null, retryable: false };
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { errorType: null, statusCode: null, retryable: false };
    }
    const diagnostics = parsed as Record<string, unknown>;
    return {
      errorType: typeof diagnostics.error_type === 'string' ? diagnostics.error_type : null,
      statusCode: typeof diagnostics.status_code === 'number' ? diagnostics.status_code : null,
      retryable: diagnostics.retryable === true,
    };
  } catch {
    return { errorType: null, statusCode: null, retryable: false };
  }
}

generateRouter.post(
  '/',
  generateRateLimit,
  body('prompt')
    .isString().withMessage('prompt must be a string')
    .trim()
    .isLength({ min: 1, max: 4000 }).withMessage('prompt must contain 1 to 4000 characters'),
  body('negPrompt')
    .optional()
    .isString().withMessage('negPrompt must be a string')
    .trim()
    .isLength({ max: 2000 }).withMessage('negPrompt must contain at most 2000 characters'),
  body('provider')
    .isString().withMessage('provider must be a string')
    .customSanitizer(value => normalizeProviderName(String(value)))
    .custom(isConfiguredProviderIdentifier)
    .withMessage(`provider must be one of: ${supportedProviderNames.join(', ')} or a configured custom provider`),
  body('model')
    .isString().withMessage('model must be a string')
    .trim()
    .isLength({ min: 1, max: 128 }).withMessage('model must contain 1 to 128 characters'),
  body('style').optional().isString().trim().isLength({ max: 80 }).withMessage('style is too long'),
  body('productCategory').optional().isString().trim().isLength({ max: 80 }).withMessage('productCategory is too long'),
  body('width').optional().isInt().withMessage('width must be an integer').toInt(),
  body('height').optional().isInt().withMessage('height must be an integer').toInt(),
  body('quality').optional().isIn(['low', 'medium', 'high', 'standard', 'hd']).withMessage('quality must be low, medium, high, standard or hd'),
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
    .optional()
    .isFloat({ min: 0.01, max: 1 }).withMessage('strength must be between 0.01 and 1').toFloat(),
  body('seed')
    .optional()
    .isInt({ min: 0, max: 2_147_483_647 }).withMessage('seed must be an integer from 0 to 2147483647').toInt(),
  body().custom((_value, { req }) => {
    const width = req.body.width ?? 1024;
    const height = req.body.height ?? 1024;
    return ALLOWED_SIZES.has(`${width}x${height}`);
  }).withMessage('width and height combination is not supported'),
  handleValidationErrors,
  userAuthMiddleware,
  requireAnyUserPermission('canUseWorkspace', 'canUseProductSuite'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const request: GenerateImageRequest = {
      prompt:      req.body.prompt,
      negPrompt:   req.body.negPrompt || '',
      provider:    req.body.provider,
      model:       req.body.model,
      style:       typeof req.body.style === 'string' && req.body.style.trim() ? req.body.style.trim() : 'default',
      productCategory: req.body.productCategory,
      width:       req.body.width  ?? 1024,
      height:      req.body.height ?? 1024,
      quality:     req.body.quality || 'standard',
      sourceImage: req.body.sourceImage,
      mask:        req.body.mask,
      strength:    req.body.strength,
      seed:        req.body.seed,
    };
    const result = await generateImage(request, req.ip || '', req.userId!);
    res.json(result);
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
          lifecycle: true,
          imageUrl: true,
          error: true,
          diagnostics: true,
          width: true,
          height: true,
          duration: true,
          isPublic: true,
          accessToken: true,
        },
      })
    ));
    if (!image) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    if (image.lifecycle === 'discarded' || (image.status === 'completed' && !image.imageUrl)) {
      res.status(410).json({
        error: '该图片已清理或文件不可用；生成历史仍保留，系统不会自动重新生成。',
        code: image.lifecycle === 'discarded' ? 'IMAGE_DISCARDED' : 'IMAGE_UNAVAILABLE',
        generationStatus: image.status,
      });
      return;
    }
    const { isPublic, accessToken, diagnostics, width, height, ...status } = image;
    res.json({
      ...status,
      ...publicGenerationDiagnostics(diagnostics),
      imageSize: verifiedImageSize(image),
      imageUrl: imageUrlForAccess(image),
    });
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
