import { Router, type Response } from 'express';
import { body, param } from 'express-validator';
import { asyncHandler } from '../../utils/asyncHandler';
import { requireUserPermission, userAuthMiddleware, type UserAuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { generateRateLimit, videoImageUploadRateLimit } from '../../middleware/rateLimits';
import { stageStudioReference } from '../../services/workspaceReferences';
import {
  createGeminiStudioSession,
  deleteGeminiStudioSession,
  GEMINI_STUDIO_MAX_NEGATIVE_LENGTH,
  GEMINI_STUDIO_MAX_SYSTEM_LENGTH,
  GEMINI_STUDIO_MAX_TEXT_LENGTH,
  GEMINI_STUDIO_MAX_TITLE_LENGTH,
  GEMINI_STUDIO_VALID_ROLES,
  GEMINI_STUDIO_VALID_THINKING_LEVELS,
  getGeminiStudioSession,
  getGeminiStudioTurn,
  isGeminiStudioAspectRatio,
  isGeminiStudioImageSize,
  listGeminiStudioModels,
  listGeminiStudioSessions,
  submitGeminiStudioTurn,
  updateGeminiStudioSession,
} from './service';

export const geminiStudioRouter = Router();

geminiStudioRouter.use(userAuthMiddleware);
geminiStudioRouter.use(requireUserPermission('canUseWorkspace'));

geminiStudioRouter.get(
  '/models',
  asyncHandler(async (_req, res: Response) => {
    const models = await listGeminiStudioModels();
    res.json({ models });
  }),
);

geminiStudioRouter.post(
  '/references',
  videoImageUploadRateLimit,
  body('image').isString().withMessage('image must be a base64 data URI'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const staged = await stageStudioReference(req.userId!, req.body.image);
    res.status(201).json(staged);
  }),
);

geminiStudioRouter.get(
  '/sessions',
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const sessions = await listGeminiStudioSessions(req.userId!);
    res.json({ sessions });
  }),
);

geminiStudioRouter.post(
  '/sessions',
  body('provider').isString().trim().isLength({ min: 1, max: 128 }),
  body('model').isString().trim().isLength({ min: 1, max: 128 }),
  body('title').optional().isString().trim().isLength({ max: GEMINI_STUDIO_MAX_TITLE_LENGTH }),
  body('aspectRatio').optional().custom(isGeminiStudioAspectRatio).withMessage('Unsupported Gemini aspect ratio'),
  body('imageSize').optional().custom(isGeminiStudioImageSize).withMessage('imageSize must be 1K, 2K or 4K'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const session = await createGeminiStudioSession(req.userId!, {
      provider: req.body.provider,
      model: req.body.model,
      title: req.body.title,
      aspectRatio: req.body.aspectRatio,
      imageSize: req.body.imageSize,
    });
    res.status(201).json({ session });
  }),
);

geminiStudioRouter.get(
  '/sessions/:id',
  param('id').isUUID().withMessage('Invalid session id'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const detail = await getGeminiStudioSession(req.userId!, req.params.id);
    res.json(detail);
  }),
);

geminiStudioRouter.patch(
  '/sessions/:id',
  param('id').isUUID().withMessage('Invalid session id'),
  body('title').optional().isString().trim().isLength({ max: GEMINI_STUDIO_MAX_TITLE_LENGTH }),
  body('provider').optional().isString().trim().isLength({ min: 1, max: 128 }),
  body('model').optional().isString().trim().isLength({ min: 1, max: 128 }),
  body('aspectRatio').optional().custom(isGeminiStudioAspectRatio).withMessage('Unsupported Gemini aspect ratio'),
  body('imageSize').optional().custom(isGeminiStudioImageSize).withMessage('imageSize must be 1K, 2K or 4K'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const session = await updateGeminiStudioSession(req.userId!, req.params.id, {
      title: req.body.title,
      provider: req.body.provider,
      model: req.body.model,
      aspectRatio: req.body.aspectRatio,
      imageSize: req.body.imageSize,
    });
    res.json({ session });
  }),
);

geminiStudioRouter.delete(
  '/sessions/:id',
  param('id').isUUID().withMessage('Invalid session id'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    await deleteGeminiStudioSession(req.userId!, req.params.id);
    res.json({ success: true });
  }),
);

geminiStudioRouter.post(
  '/sessions/:id/turns',
  generateRateLimit,
  param('id').isUUID().withMessage('Invalid session id'),
  body('text')
    .isString().withMessage('text must be a string')
    .trim()
    .isLength({ min: 1, max: GEMINI_STUDIO_MAX_TEXT_LENGTH })
    .withMessage(`text must contain 1 to ${GEMINI_STUDIO_MAX_TEXT_LENGTH} characters`),
  body('negativePrompt').optional().isString().trim().isLength({ max: GEMINI_STUDIO_MAX_NEGATIVE_LENGTH }),
  body('systemInstruction').optional().isString().trim().isLength({ max: GEMINI_STUDIO_MAX_SYSTEM_LENGTH }),
  body('parentTurnId')
    .optional({ nullable: true })
    .custom(value => value === null || (typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)))
    .withMessage('parentTurnId must be null or a UUID'),
  body('aspectRatio').optional().custom(isGeminiStudioAspectRatio).withMessage('Unsupported Gemini aspect ratio'),
  body('imageSize').optional().custom(isGeminiStudioImageSize).withMessage('imageSize must be 1K, 2K or 4K'),
  body('thinkingLevel')
    .optional()
    .isIn([...GEMINI_STUDIO_VALID_THINKING_LEVELS])
    .withMessage('thinkingLevel must be minimal, low, medium, or high'),
  body('includeThoughts').optional().isBoolean().withMessage('includeThoughts must be a boolean'),
  body('googleSearch').optional().isBoolean().withMessage('googleSearch must be a boolean'),
  body('seed')
    .optional({ nullable: true })
    .custom(value => value === null || (Number.isInteger(value) && value >= 0 && value <= 2_147_483_647))
    .withMessage('seed must be an integer between 0 and 2147483647'),
  body('idempotencyKey').optional().isString().trim().isLength({ max: 128 }),
  body('references')
    .optional()
    .isArray({ max: 14 }).withMessage('references must contain at most 14 items')
    .custom((items: unknown[]) => {
      for (const item of items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error('Each reference must be an object');
        }
        const entry = item as Record<string, unknown>;
        const hasId = typeof entry.referenceId === 'string' && /^[0-9a-f-]{36}$/i.test(entry.referenceId);
        const hasData = typeof entry.dataUrl === 'string' && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(entry.dataUrl);
        if (!hasId && !hasData) {
          throw new Error('Each reference requires a valid referenceId or PNG/JPEG/WebP dataUrl');
        }
        if (entry.role !== undefined && !GEMINI_STUDIO_VALID_ROLES.includes(entry.role as never)) {
          throw new Error('Invalid reference role');
        }
        if (entry.label !== undefined && (typeof entry.label !== 'string' || entry.label.length > 60)) {
          throw new Error('Reference label must be at most 60 characters');
        }
      }
      return true;
    }),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const turn = await submitGeminiStudioTurn(
      req.userId!,
      req.params.id,
      {
        text: req.body.text,
        negativePrompt: req.body.negativePrompt,
        systemInstruction: req.body.systemInstruction,
        parentTurnId: req.body.parentTurnId,
        references: req.body.references,
        aspectRatio: req.body.aspectRatio,
        imageSize: req.body.imageSize,
        thinkingLevel: req.body.thinkingLevel,
        includeThoughts: req.body.includeThoughts,
        googleSearch: req.body.googleSearch,
        seed: typeof req.body.seed === 'number' ? req.body.seed : undefined,
        idempotencyKey: req.body.idempotencyKey || req.get('Idempotency-Key') || undefined,
      },
      req.ip || '',
    );
    res.status(201).json({ turn });
  }),
);

geminiStudioRouter.get(
  '/sessions/:id/turns/:turnId',
  param('id').isUUID().withMessage('Invalid session id'),
  param('turnId').isUUID().withMessage('Invalid turn id'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const turn = await getGeminiStudioTurn(req.userId!, req.params.id, req.params.turnId);
    res.json({ turn });
  }),
);
