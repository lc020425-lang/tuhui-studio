import path from 'path';
import { promises as fs } from 'fs';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { Request, Response, Router } from 'express';
import { body, param, query } from 'express-validator';
import { generateRateLimit, videoImageUploadRateLimit } from '../../middleware/rateLimits';
import { handleValidationErrors } from '../../middleware/validation';
import { requireUserPermission, userAuthMiddleware, UserAuthRequest } from '../../middleware/auth';
import { asyncHandler } from '../../utils/asyncHandler';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { logger } from '../../utils/logger';
import { isCustomProviderName, isSupportedProvider, normalizeProviderName } from '../../services/aiProviders';
import { isLogicalProvider } from '../../services/logicalProvider';
import { uploadImageToImgBB } from '../../services/imageHosting';
import { decryptSiteConfigSecret, IMAGE_HOSTING_KEYS } from '../../utils/siteConfigSecret';
import { VideoProviderError, videoProviderClientStatus } from '../../services/videoProviderError';
import { GROK_ASPECT_RATIOS } from '../../services/grokVideo';
import { getVideoStorage, getVideoUploadDirectory, resolveVideoStorageDirectory } from '../../services/videoStorage';
import { videoSourceUrlForAccess } from '../../services/videoAccess';
import { pruneExpiredVideoSourceFiles } from '../../services/mediaRetention';
import { isPublicHttpUrl } from './videoResult.service';
import { serialiseVideo } from './video.view';
import { ensureLocalCompletedVideo, pollRemoteVideo, submitVideo, VideoSubmissionError } from './videoExecution.service';

export const videoRouter = Router();

const VIDEO_SIZES = new Set([
  // 4K presets (Gemini Omni)
  '3840x2160', '2160x3840',
  // 1080p presets
  '1920x1080', '1620x1080', '1080x1920', '1080x1080', '1440x1080', '1080x1440', '1080x1620', '2520x1080', '2700x1080',
  // 720p presets
  '1280x720', '1152x648', '1152x768', '720x1280', '648x1152', '768x768', '1024x768', '768x1024', '768x1152', '1680x720', '1800x720',
  // 480p / 360p presets
  '640x360', '720x480', '360x640', '480x480', '640x480', '480x640', '480x720', '840x360', '900x360',
]);

const DEFAULT_VIDEO_DIMENSIONS: Record<'480p' | '720p' | '1080p', Record<string, { width: number; height: number }>> = {
  '480p': {
    '16:9': { width: 640, height: 360 },
    '9:16': { width: 360, height: 640 },
    '1:1': { width: 480, height: 480 },
    '4:3': { width: 640, height: 480 },
    '3:4': { width: 480, height: 640 },
    '3:2': { width: 720, height: 480 },
    '2:3': { width: 480, height: 720 },
    '21:9': { width: 840, height: 360 },
    '5:2': { width: 900, height: 360 },
  },
  '720p': {
    '16:9': { width: 1280, height: 720 },
    '9:16': { width: 720, height: 1280 },
    '1:1': { width: 768, height: 768 },
    '4:3': { width: 1024, height: 768 },
    '3:4': { width: 768, height: 1024 },
    '3:2': { width: 1152, height: 768 },
    '2:3': { width: 768, height: 1152 },
    '21:9': { width: 1680, height: 720 },
    '5:2': { width: 1800, height: 720 },
  },
  '1080p': {
    '16:9': { width: 1920, height: 1080 },
    '9:16': { width: 1080, height: 1920 },
    '1:1': { width: 1080, height: 1080 },
    '4:3': { width: 1440, height: 1080 },
    '3:4': { width: 1080, height: 1440 },
    '3:2': { width: 1620, height: 1080 },
    '2:3': { width: 1080, height: 1620 },
    '21:9': { width: 2520, height: 1080 },
    '5:2': { width: 2700, height: 1080 },
  },
};

export function resolveDefaultVideoDimensions(
  aspectRatio?: unknown,
  resolution?: unknown,
): { width: number; height: number } {
  const ratio = typeof aspectRatio === 'string' && aspectRatio.trim() ? aspectRatio.trim() : '16:9';
  const tier = typeof resolution === 'string' ? resolution.trim().toLowerCase() : '720p';
  if (tier === '4k') {
    const portrait = ratio === '9:16' || ratio === '3:4' || ratio === '2:3';
    return portrait ? { width: 2160, height: 3840 } : { width: 3840, height: 2160 };
  }
  const bucket = tier === '1080p'
    ? DEFAULT_VIDEO_DIMENSIONS['1080p']
    : (tier === '480p' || tier === '360p')
      ? DEFAULT_VIDEO_DIMENSIONS['480p']
      : DEFAULT_VIDEO_DIMENSIONS['720p'];
  return { ...(bucket[ratio] ?? bucket['16:9']) };
}

const MAX_SOURCE_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_SOURCE_VIDEO_BYTES = 50 * 1024 * 1024;

function isSignedLocalVideoAssetUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  const trimmed = value.trim();
  let pathname = '';
  let hasToken = false;
  if (trimmed.startsWith('/videos/')) {
    const [rawPath, rawQuery = ''] = trimmed.split('?', 2);
    pathname = rawPath;
    hasToken = new URLSearchParams(rawQuery).has('access_token');
  } else {
    try {
      const parsed = new URL(trimmed);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
      pathname = parsed.pathname;
      hasToken = parsed.searchParams.has('access_token');
    } catch {
      return false;
    }
  }
  if (!hasToken) return false;
  return /^\/videos\/sources\/[a-f0-9-]{8,64}\.(?:mp4|mov|webm|jpg|jpeg|png|webp)$/i.test(pathname)
    || /^\/videos\/[a-zA-Z0-9._-]{4,160}\.(?:mp4|mov|webm)$/i.test(pathname);
}

function isAcceptedVideoSourceUrl(value: unknown): boolean {
  return isPublicHttpUrl(value) || isSignedLocalVideoAssetUrl(value);
}

const isConfiguredProviderIdentifier = (value: string) =>
  isSupportedProvider(value) || isCustomProviderName(value) || isLogicalProvider(value);

function providerErrorMessage(error: unknown, fallback: string): string {
  return error instanceof VideoProviderError && error.statusCode ? `视频供应商暂时无法查询（HTTP ${error.statusCode}）` : fallback;
}

function applyProviderRetryAfter(res: Response, error: unknown): void {
  if (error instanceof VideoProviderError && error.retryAfter) {
    res.set('Retry-After', error.retryAfter);
  }
}

export function publicOriginFromRequest(req: Request): string {
  const configured = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  const rawProto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim().toLowerCase();
  const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
  const candidate = host ? `${proto}://${host}` : '';
  if (candidate && isPublicHttpUrl(candidate)) {
    return candidate;
  }
  return configured || candidate;
}

async function saveLocalSourceAsset(req: Request, buffer: Buffer, ext: string): Promise<string> {
  const sourcesDir = path.join(getVideoUploadDirectory(), 'sources');
  await fs.mkdir(sourcesDir, { recursive: true });
  void pruneExpiredVideoSourceFiles().catch(() => undefined);
  const filename = `${randomUUID()}.${ext}`;
  await fs.writeFile(path.join(sourcesDir, filename), buffer);
  return `${publicOriginFromRequest(req)}${videoSourceUrlForAccess(filename)}`;
}

function detectVideoContainerExt(buffer: Buffer, declaredMime: string): string | null {
  if (buffer.length < 12) return null;
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii');
    if (brand === 'qt  ' || declaredMime.includes('quicktime')) return 'mov';
    return 'mp4';
  }
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return 'webm';
  }
  return null;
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
    if (apiKey) {
      try {
        const image = await uploadImageToImgBB(req.body.image, apiKey, req.body.name);
        res.status(201).json(image);
        return;
      } catch (imgbbError) {
        logger.warn(`ImgBB upload failed, falling back to local signed video source storage: ${String(imgbbError)}`);
      }
    }
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(req.body.image);
    if (!match) throw new HttpError(400, '请选择 PNG、JPG 或 WebP 图片');
    const raw = Buffer.from(match[2].replace(/[\r\n]/g, ''), 'base64');
    if (!raw.length || raw.length > MAX_SOURCE_IMAGE_BYTES) throw new HttpError(400, '图片不能超过 5MB');
    let normalized: Buffer;
    let width: number | null = null;
    let height: number | null = null;
    try {
      const pipeline = sharp(raw, { limitInputPixels: 80_000_000, failOn: 'error' })
        .rotate()
        .resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 92, mozjpeg: true });
      const info = await pipeline.toBuffer({ resolveWithObject: true });
      normalized = info.data;
      width = info.info.width ?? null;
      height = info.info.height ?? null;
    } catch {
      throw new HttpError(400, '图片文件无效或已损坏');
    }
    const url = await saveLocalSourceAsset(req, normalized, 'jpg');
    res.status(201).json({ url, width, height });
  }),
);

videoRouter.post(
  '/source-video',
  videoImageUploadRateLimit,
  body('video').isString().withMessage('video must be a data URL'),
  body('name').optional().isString().trim().isLength({ max: 128 }).withMessage('name must contain at most 128 characters'),
  handleValidationErrors,
  userAuthMiddleware,
  requireUserPermission('canUseWorkspace'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const match = /^data:(video\/(?:mp4|quicktime|webm));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(req.body.video);
    if (!match) throw new HttpError(400, '请选择 MP4、MOV 或 WebM 视频文件');
    const mimeType = match[1].toLowerCase();
    const raw = Buffer.from(match[2].replace(/[\r\n]/g, ''), 'base64');
    if (!raw.length || raw.length > MAX_SOURCE_VIDEO_BYTES) {
      throw new HttpError(400, '源视频大小不能超过 50MB');
    }
    const ext = detectVideoContainerExt(raw, mimeType);
    if (!ext) throw new HttpError(400, '视频文件格式无效或已损坏');
    const url = await saveLocalSourceAsset(req, raw, ext);
    res.status(201).json({ url, mimeType, sizeBytes: raw.length });
  }),
);

videoRouter.post(
  '/director-script',
  videoImageUploadRateLimit,
  body('idea').optional({ values: 'null' }).isString().trim().isLength({ max: 2000 }).withMessage('idea must contain at most 2000 characters'),
  body('mode').optional().isIn(['text', 'image', 'first_last', 'reference', 'edit', 'extend', 'keyframes']).withMessage('mode is invalid'),
  body('model').optional().isString().trim().isLength({ max: 128 }),
  body('duration').optional().isInt({ min: 1, max: 30 }).toInt(),
  body('aspectRatio').optional().isString().trim().isLength({ max: 16 }),
  body('generateAudio').optional().isBoolean().toBoolean(),
  body('referenceImageUrl').optional({ values: 'falsy' }).isString().trim().isLength({ max: 2048 }),
  handleValidationErrors,
  userAuthMiddleware,
  requireUserPermission('canUseWorkspace'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const { generateVideoDirectorScript } = await import('../../services/videoDirector');
    const result = await generateVideoDirectorScript({
      idea: req.body.idea,
      mode: req.body.mode,
      model: req.body.model,
      duration: req.body.duration,
      aspectRatio: req.body.aspectRatio,
      generateAudio: req.body.generateAudio,
      referenceImageUrl: req.body.referenceImageUrl,
    });
    res.json(result);
  }),
);

videoRouter.post(
  '/',
  generateRateLimit,
  body('prompt').optional({ values: 'null' }).isString().trim().isLength({ max: 4000 }).withMessage('prompt must contain at most 4000 characters'),
  body('negativePrompt').optional().isString().trim().isLength({ max: 2000 }).withMessage('negativePrompt must contain at most 2000 characters'),
  providerValidator,
  body('model').isString().trim().isLength({ min: 1, max: 128 }).withMessage('model must contain 1 to 128 characters'),
  body('mode').isIn(['text', 'image', 'first_last', 'reference', 'edit', 'extend', 'keyframes']).withMessage('mode must be text, image, first_last, reference, edit, extend or keyframes'),
  body('sourceImageUrl').optional({ values: 'falsy' }).isString().trim().isLength({ max: 2048 }).custom(isAcceptedVideoSourceUrl).withMessage('sourceImageUrl must be a valid video source URL'),
  body('sourceVideoUrl').optional({ values: 'falsy' }).isString().trim().isLength({ max: 2048 }).custom(isAcceptedVideoSourceUrl).withMessage('sourceVideoUrl must be a valid video source URL'),
  body('keyframeUrls').optional().isArray({ min: 1, max: 14 }).withMessage('keyframeUrls must contain 1 to 14 URLs'),
  body('keyframeUrls.*').optional().isString().trim().isLength({ max: 2048 }).custom(isAcceptedVideoSourceUrl).withMessage('each reference/keyframe must be a valid source URL'),
  body('width').optional().isInt({ min: 256, max: 3840 }).toInt().withMessage('width must be an integer from 256 to 3840'),
  body('height').optional().isInt({ min: 256, max: 3840 }).toInt().withMessage('height must be an integer from 256 to 3840'),
  body('duration').optional().isInt({ min: 1, max: 30 }).toInt().withMessage('duration must be an integer from 1 to 30'),
  body('aspectRatio').optional().isString().trim().isIn([...GROK_ASPECT_RATIOS]).withMessage('aspectRatio is not supported'),
  body('resolution').optional().isString().trim().isIn(['360p', '480p', '720p', '1080p', '4k']).withMessage('resolution must be 360p, 480p, 720p, 1080p or 4k'),
  body('generateAudio').optional().isBoolean().toBoolean(),
  body('cameraFixed').optional().isBoolean().toBoolean(),
  body('stripAudio').optional().isBoolean().toBoolean(),
  body('previousInteractionId').optional({ values: 'falsy' }).isString().trim().isLength({ max: 256 }).withMessage('previousInteractionId is too long'),
  body('numFrames').optional().isInt({ min: 1, max: 721 }).toInt().custom(value => (value - 1) % 8 === 0).withMessage('numFrames must be at most 721 and satisfy 8n + 1'),
  body('frameRate').optional().isInt({ min: 1, max: 60 }).toInt().withMessage('frameRate must be an integer from 1 to 60'),
  body('numInferenceSteps').optional().isInt({ min: 1, max: 100 }).toInt().withMessage('numInferenceSteps must be an integer from 1 to 100'),
  body('seed').optional().isInt({ min: 0, max: 2147483647 }).toInt().withMessage('seed must be a 32-bit non-negative integer'),
  body('requestKey').optional().isString().trim().isLength({ min: 1, max: 128 }).withMessage('requestKey必须为1至128个字符'),
  body().custom((_value, { req }) => {
    const prompt = typeof req.body.prompt === 'string' ? req.body.prompt.trim() : '';
    if (req.body.mode !== 'image' && !prompt) return false;
    return true;
  }).withMessage('prompt is required for the selected mode'),
  body().custom((_value, { req }) => {
    if (req.body.mode === 'edit' || req.body.mode === 'extend') return true;
    const hasWidth = req.body.width !== undefined;
    const hasHeight = req.body.height !== undefined;
    if (hasWidth !== hasHeight) return false;
    const resolved = hasWidth
      ? { width: req.body.width, height: req.body.height }
      : resolveDefaultVideoDimensions(req.body.aspectRatio, req.body.resolution);
    return VIDEO_SIZES.has(`${resolved.width}x${resolved.height}`);
  }).withMessage('width and height combination is not supported'),
  body().custom((_value, { req }) => {
    if (req.body.mode === 'image') return isAcceptedVideoSourceUrl(req.body.sourceImageUrl);
    if (req.body.mode === 'edit' || req.body.mode === 'extend') {
      return Boolean(req.body.previousInteractionId) || isAcceptedVideoSourceUrl(req.body.sourceVideoUrl || req.body.sourceImageUrl);
    }
    if (req.body.mode === 'first_last') return Array.isArray(req.body.keyframeUrls) && req.body.keyframeUrls.length === 2;
    if (req.body.mode === 'reference') return Array.isArray(req.body.keyframeUrls) && req.body.keyframeUrls.length >= 1 && req.body.keyframeUrls.length <= 14;
    if (req.body.mode === 'keyframes') return Array.isArray(req.body.keyframeUrls) && req.body.keyframeUrls.length >= 2;
    return true;
  }).withMessage('the selected mode requires its source media URL(s)'),
  handleValidationErrors,
  userAuthMiddleware,
  requireUserPermission('canUseWorkspace'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const frameRate = typeof req.body.frameRate === 'number' ? req.body.frameRate : 24;
    const duration = typeof req.body.duration === 'number' ? req.body.duration : undefined;
    const numFrames = typeof req.body.numFrames === 'number'
      ? req.body.numFrames
      : duration !== undefined
        ? Math.min(721, Math.max(25, duration * 24 + 1))
        : 121;
    const defaultDims = resolveDefaultVideoDimensions(req.body.aspectRatio, req.body.resolution);
    const width = typeof req.body.width === 'number' ? req.body.width : defaultDims.width;
    const height = typeof req.body.height === 'number' ? req.body.height : defaultDims.height;

    try {
      const video = await submitVideo(req.userId!, {
        ...req.body,
        prompt: typeof req.body.prompt === 'string' ? req.body.prompt.trim() : '',
        width,
        height,
        frameRate,
        numFrames,
        ...(duration !== undefined ? { duration } : {}),
      });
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
        logger.warn(
          `Video generation poll deferred [${video.provider}] id=${video.id} model=${video.model}: ${error instanceof Error ? error.message : String(error)}`,
        );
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

videoRouter.delete(
  '/:id',
  videoIdValidator,
  handleValidationErrors,
  userAuthMiddleware,
  requireUserPermission('canUseWorkspace'),
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const video = await withDatabaseRetry('Read video generation for delete', () => prisma.generatedVideo.findFirst({
      where: { id: req.params.id, userId: req.userId! },
      select: { id: true, provider: true, model: true, status: true, acceptanceState: true, videoUrl: true, storageDir: true },
    }));
    if (!video) throw new HttpError(404, 'Not found');
    if (!['completed', 'failed'].includes(video.status)) {
      throw new HttpError(409, '进行中的视频任务暂不能删除，请等待完成或失败后再操作');
    }
    if (video.videoUrl.startsWith('/videos/')) {
      const storageDirectory = await resolveVideoStorageDirectory(video.storageDir, video.videoUrl);
      await getVideoStorage(storageDirectory).remove(video.videoUrl).catch(err => {
        logger.warn(`Failed removing local video file for ${video.id}: ${String(err)}`);
      });
    }
    await prisma.generatedVideo.delete({ where: { id: video.id } }).catch(error => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') return;
      throw error;
    });
    logger.info(
      `Video generation deleted by user [${video.provider}] id=${video.id} userId=${req.userId} model=${video.model} status=${video.status}`,
    );
    res.json({ success: true });
  }),
);
