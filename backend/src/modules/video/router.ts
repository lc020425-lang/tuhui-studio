import { Response, Router } from 'express';
import { body, param, query } from 'express-validator';
import { generateRateLimit, videoImageUploadRateLimit } from '../../middleware/rateLimits';
import { handleValidationErrors } from '../../middleware/validation';
import { requireUserPermission, userAuthMiddleware, UserAuthRequest } from '../../middleware/auth';
import { asyncHandler } from '../../utils/asyncHandler';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { isCustomProviderName, isSupportedProvider, normalizeProviderName } from '../../services/aiProviders';
import { isLogicalProvider } from '../../services/logicalProvider';
import { uploadImageToImgBB } from '../../services/imageHosting';
import { decryptSiteConfigSecret, IMAGE_HOSTING_KEYS } from '../../utils/siteConfigSecret';
import { VideoProviderError, videoProviderClientStatus } from '../../services/videoProviderError';
import { isPublicHttpUrl } from './videoResult.service';
import { serialiseVideo } from './video.view';
import { ensureLocalCompletedVideo, pollRemoteVideo, submitVideo, VideoSubmissionError } from './videoExecution.service';

export const videoRouter = Router();

const VIDEO_SIZES = new Set([
  // 720p presets
  '1152x768',
  '1152x648',
  '648x1152',
  '768x768',
  '1024x768',
  '768x1024',
  // 480p presets
  '720x480',
  '640x360',
  '360x640',
  '480x480',
  '640x480',
  '480x640',
]);
const isConfiguredProviderIdentifier = (value: string) => isSupportedProvider(value) || isCustomProviderName(value) || isLogicalProvider(value);

function providerErrorMessage(error: unknown, fallback: string): string {
  return error instanceof VideoProviderError && error.statusCode ? `视频供应商暂时无法查询（HTTP ${error.statusCode}）` : fallback;
}

function applyProviderRetryAfter(res: Response, error: unknown): void {
  if (error instanceof VideoProviderError && error.retryAfter) {
    res.set('Retry-After', error.retryAfter);
  }
}

const providerValidator = body('provider')
  .isString().withMessage('provider must be a string')
  .customSanitizer(value => normalizeProviderName(String(value)))
  .custom(isConfiguredProviderIdentifier).withMessage('provider is not supported');

const videoIdValidator = param('id').isUUID().withMessage('id must be a UUID');

videoRouter.post(
  '/images',
  videoImageUploadRateLimit,
  body('image').isString().withMessage('image must be a data URL'),
  body('name').optional().isString().trim().isLength({ max: 128 }).withMessage('name must contain at most 128 characters'),
  handleValidationErrors,
  userAuthMiddleware,
  requireUserPermission('canUseWorkspace'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const config = await withDatabaseRetry('Load image-hosting configuration', () => prisma.siteConfig.findUnique({
      where: { key: IMAGE_HOSTING_KEYS.apiKey },
    }));
    const apiKey = config ? decryptSiteConfigSecret(config.value, IMAGE_HOSTING_KEYS.apiKey) : '';
    if (!apiKey) throw new HttpError(400, '管理员尚未配置 ImgBB API Key');
    const image = await uploadImageToImgBB(req.body.image, apiKey, req.body.name);
    res.status(201).json(image);
  }),
);

videoRouter.post(
  '/',
  generateRateLimit,
  body('prompt').isString().trim().isLength({ min: 1, max: 4000 }).withMessage('prompt must contain 1 to 4000 characters'),
  body('negativePrompt').optional().isString().trim().isLength({ max: 2000 }).withMessage('negativePrompt must contain at most 2000 characters'),
  providerValidator,
  body('model').isString().trim().isLength({ min: 1, max: 128 }).withMessage('model must contain 1 to 128 characters'),
  body('mode').isIn(['text', 'image', 'keyframes']).withMessage('mode must be text, image or keyframes'),
  body('sourceImageUrl').optional().isString().trim().isLength({ max: 2048 }).custom(isPublicHttpUrl).withMessage('sourceImageUrl must be a public HTTP(S) URL'),
  body('keyframeUrls').optional().isArray({ min: 2, max: 8 }).withMessage('keyframeUrls must contain 2 to 8 URLs'),
  body('keyframeUrls.*').optional().isString().trim().isLength({ max: 2048 }).custom(isPublicHttpUrl).withMessage('each keyframe must be a public HTTP(S) URL'),
  body('width').isInt({ min: 256, max: 2048 }).toInt().withMessage('width must be an integer from 256 to 2048'),
  body('height').isInt({ min: 256, max: 2048 }).toInt().withMessage('height must be an integer from 256 to 2048'),
  body('numFrames').isInt({ min: 1, max: 441 }).toInt().custom(value => (value - 1) % 8 === 0).withMessage('numFrames must be at most 441 and satisfy 8n + 1'),
  body('frameRate').isInt({ min: 1, max: 60 }).toInt().withMessage('frameRate must be an integer from 1 to 60'),
  body('numInferenceSteps').optional().isInt({ min: 1, max: 100 }).toInt().withMessage('numInferenceSteps must be an integer from 1 to 100'),
  body('seed').optional().isInt({ min: 0, max: 2147483647 }).toInt().withMessage('seed must be a 32-bit non-negative integer'),
  body('requestKey').optional().isString().trim().isLength({ min: 1, max: 128 }).withMessage('requestKey必须为1至128个字符'),
  body().custom((_value, { req }) => VIDEO_SIZES.has(`${req.body.width}x${req.body.height}`)).withMessage('width and height combination is not supported'),
  body().custom((_value, { req }) => {
    if (req.body.mode === 'image') return isPublicHttpUrl(req.body.sourceImageUrl);
    if (req.body.mode === 'keyframes') return Array.isArray(req.body.keyframeUrls) && req.body.keyframeUrls.length >= 2;
    return true;
  }).withMessage('the selected mode requires its source image URL(s)'),
  handleValidationErrors,
  userAuthMiddleware,
  requireUserPermission('canUseWorkspace'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    try {
      const video = await submitVideo(req.userId!, req.body);
      res.status(202).json(serialiseVideo(video));
    } catch (error) {
      if (error instanceof VideoSubmissionError && error.retryAfter) res.set('Retry-After', error.retryAfter);
      throw error;
    }
  }),
);

videoRouter.get(
  '/',
  query('limit').optional().isInt({ min: 1, max: 50 }).toInt().withMessage('limit must be from 1 to 50'),
  handleValidationErrors,
  userAuthMiddleware,
  requireUserPermission('canUseWorkspace'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const limit = typeof req.query.limit === 'number' ? req.query.limit : 30;
    const items = await withDatabaseRetry('List video generations', () => prisma.generatedVideo.findMany({
      where: { userId: req.userId! },
      orderBy: { createdAt: 'desc' },
      take: limit,
    }));
    const MAX_LIST_MATERIALIZATIONS = 2;
    let remainingMaterializations = MAX_LIST_MATERIALIZATIONS;
    const materialized = [];
    for (const item of items) {
      if (
        remainingMaterializations > 0
        && item.status === 'completed'
        && Boolean(item.videoUrl)
        && !item.videoUrl.startsWith('/videos/')
      ) {
        remainingMaterializations -= 1;
        materialized.push(await ensureLocalCompletedVideo(item));
      } else {
        materialized.push(item);
      }
    }
    res.json({ items: materialized.map(serialiseVideo) });
  }),
);

videoRouter.get(
  '/:id',
  videoIdValidator,
  handleValidationErrors,
  userAuthMiddleware,
  requireUserPermission('canUseWorkspace'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    let video = await withDatabaseRetry('Read video generation', () => prisma.generatedVideo.findFirst({
      where: { id: req.params.id, userId: req.userId! },
    }));
    if (!video) throw new HttpError(404, 'Not found');

    if (video.status === 'completed') {
      video = await ensureLocalCompletedVideo(video);
    }

    if (!['completed', 'failed'].includes(video.status) && (video.remoteVideoId || video.remoteTaskId)) {
      try {
        video = await pollRemoteVideo(video);
      } catch (error) {
        const warning = error instanceof VideoProviderError
          ? providerErrorMessage(error, 'Unable to refresh remote status')
          : 'Unable to refresh remote status';
        applyProviderRetryAfter(res, error);
        res.status(videoProviderClientStatus(error)).json({
          ...serialiseVideo(video),
          pollWarning: warning,
          ...(error instanceof VideoProviderError && error.retryAfter
            ? { retryAfter: error.retryAfter }
            : {}),
        });
        return;
      }
    }

    res.json(serialiseVideo(video));
  }),
);
