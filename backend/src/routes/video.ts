import { randomUUID } from 'crypto';
import { Response, Router } from 'express';
import type { GeneratedVideo } from '@prisma/client';
import { body, param, query } from 'express-validator';
import { generateRateLimit, videoImageUploadRateLimit } from '../middleware/rateLimits';
import { handleValidationErrors } from '../middleware/validation';
import { requireUserPermission, userAuthMiddleware, UserAuthRequest } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { prisma } from '../utils/prisma';
import { HttpError } from '../utils/httpError';
import { decryptApiKey } from '../utils/apiKeyCrypto';
import {
  isCustomProviderName,
  isCustomVideoApiProtocol,
  isSupportedProvider,
  normalizeCustomApiProtocol,
  normalizeProviderName,
  parseCustomModelCapabilities,
} from '../services/aiProviders';
import type { CustomVideoApiProtocol } from '../services/aiProviders';
import { AgnesVideoProvider, CreateVideoOptions, VideoMode } from '../services/agnesVideo';
import { GrokVideoProvider, isGrokVideoModel, resolveGrokVideoAssetUrl } from '../services/grokVideo';
import { withDatabaseRetry, withSerializedDatabaseWrite } from '../utils/databaseRetry';
import { uploadImageToImgBB } from '../services/imageHosting';
import { decryptSiteConfigSecret, IMAGE_HOSTING_KEYS } from '../utils/siteConfigSecret';
import {
  getVideoStorage,
  getVideoUploadDirectory,
  videoStorageDirectoryForRecord,
} from '../services/videoStorage';
import { logger } from '../utils/logger';
import { videoUrlForAccess } from '../services/videoAccess';
import { withAiConcurrencyLimit } from '../services/aiConcurrency';
import {
  VideoProviderError,
  videoProviderClientStatus,
} from '../services/videoProviderError';
import { acceptVideoSubmission, claimVideoSubmission, findVideoSubmission, queueVideoSubmission } from '../modules/video/videoSubmission.service';
import { acquireVideoPollLease, failVideoGeneration, markVideoAcceptanceUnknown, releaseVideoPollLease, videoLeaseWhere, type VideoPollLease } from '../services/videoGenerationLifecycle';
import { requestFingerprint } from '../services/requestFingerprint';
import { isLogicalProvider } from '../services/logicalProvider';
import { isPreWorkNetworkError } from '../utils/networkErrors';

export const videoRouter = Router();

const VIDEO_SIZES = new Set([
  '1152x768',
  '1152x648',
  '648x1152',
  '768x768',
  '1024x768',
  '768x1024',
]);
const isConfiguredProviderIdentifier = (value: string) => isSupportedProvider(value) || isCustomProviderName(value) || isLogicalProvider(value);
const activeVideoPolls = new Map<string, Promise<GeneratedVideo>>();

interface VideoRoute {
  provider: string;
  model: string;
  logical: boolean;
}

/** A 推荐模型 expands to its bindings that support the requested mode, in failover order. */
async function videoRoutes(provider: string, model: string, mode: VideoMode): Promise<VideoRoute[]> {
  if (!isLogicalProvider(provider)) return [{ provider, model, logical: false }];
  const { resolveLogicalCandidates } = await import('../services/modelRouting');
  const candidates = await resolveLogicalCandidates('video', model, flags => (
    mode === 'text' ? flags.textToVideo === true : mode === 'image' ? flags.imageToVideo === true : flags.keyframes === true
  ));
  if (!candidates.length) throw new HttpError(400, `视频模型 ${model} 当前没有支持该模式的可用渠道`);
  return candidates.map(candidate => ({ provider: candidate.provider, model: candidate.upstreamModel, logical: true }));
}

/** First route whose channel configuration loads; configuration errors skip to the next binding. */
async function firstLoadableVideoRoute(routes: VideoRoute[], start: number, mode: VideoMode) {
  let lastError: unknown;
  for (let index = start; index < routes.length; index += 1) {
    try {
      return { index, route: routes[index], configured: await loadVideoProvider(routes[index].provider, routes[index].model, mode) };
    } catch (error) {
      if (!(error instanceof HttpError) || !routes[index].logical) throw error;
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return null;
}

function isPublicHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function parseModels(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((model): model is string => typeof model === 'string') : [];
  } catch {
    return [];
  }
}

function parseKeyframes(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((url): url is string => typeof url === 'string') : [];
  } catch {
    return [];
  }
}

function serialiseVideo<T extends {
  id: string;
  userId: string;
  videoUrl: string;
  keyframeUrls: string;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}>(video: T) {
  const { pollOwner: _owner, pollLeaseUntil: _lease, pollEpoch: _epoch, requestHash: _hash, ...safeVideo } = video as T & Partial<GeneratedVideo>;
  return {
    ...safeVideo,
    videoUrl: videoUrlForAccess(video),
    keyframeUrls: parseKeyframes(video.keyframeUrls),
  };
}

function isPrivateHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function downloadableVideoUrl(remoteUrl: string, credentials?: { apiKey: string; baseUrl: string }): string {
  if (!credentials) return remoteUrl;
  return resolveGrokVideoAssetUrl(remoteUrl, credentials.baseUrl);
}

async function storeCompletedVideo(
  id: string,
  status: string,
  remoteUrl: string,
  credentials?: { apiKey: string; baseUrl: string },
): Promise<{
  videoUrl: string;
  storageDir?: string;
  storageRoot?: string;
}> {
  const downloadUrl = downloadableVideoUrl(remoteUrl, credentials);
  if (status !== 'completed' || !isPrivateHttpUrl(downloadUrl)) return { videoUrl: remoteUrl };
  const storageDirectory = getVideoUploadDirectory();
  try {
    const stored = await getVideoStorage(storageDirectory).save(id, downloadUrl, credentials ? {
      headers: { Authorization: `Bearer ${credentials.apiKey}` },
      trustedOrigin: credentials.baseUrl,
      allowPrivateHosts: true,
    } : undefined);
    return {
      videoUrl: stored.videoUrl,
      storageDir: videoStorageDirectoryForRecord(storageDirectory),
      storageRoot: storageDirectory,
    };
  } catch (error) {
    logger.warn(`Unable to store completed video ${id} locally; retaining remote URL: ${String(error)}`);
    return { videoUrl: isPublicHttpUrl(downloadUrl) ? downloadUrl : remoteUrl };
  }
}

interface RemoteVideoResult {
  taskId: string;
  videoId: string;
  status: string;
  progress: number;
  videoUrl: string;
  error: string;
}

async function persistRemoteVideoResult(
  video: GeneratedVideo,
  remote: RemoteVideoResult,
  credentials?: { apiKey: string; baseUrl: string },
  lease?: VideoPollLease,
): Promise<GeneratedVideo> {
  // A provider can report a terminal failure in an otherwise successful HTTP
  // response. It must use the same atomic transition/refund as request errors.
  if (remote.status === 'failed') {
    const failed = await failVideoGeneration(video.id, '视频供应商报告生成失败，请检查任务参数或联系管理员', {
      remoteTaskId: remote.taskId || video.remoteTaskId,
      remoteVideoId: remote.videoId || video.remoteVideoId,
      progress: remote.progress,
    }, { userId: video.userId, lease, definitive: true });
    if (failed) return failed;
    const current = await withDatabaseRetry('Read terminal video generation', () => prisma.generatedVideo.findUnique({ where: { id: video.id } }));
    if (!current) throw new HttpError(404, 'Not found');
    return current;
  }
  const remoteUrl = remote.videoUrl || video.videoUrl;
  const persisted = await withSerializedDatabaseWrite('Persist remote video result', async () => {
    // 数据库租约与epoch共同裁决跨进程结果，终态永不回退。
    const changed = await prisma.generatedVideo.updateMany({
      where: { id: video.id, userId: video.userId, status: { in: ['queued', 'in_progress'] }, ...(lease ? videoLeaseWhere(lease) : {}) },
      data: {
        acceptanceState: remote.status === 'completed' ? 'reconciled' : 'accepted',
        providerRequestId: remote.taskId || remote.videoId || video.providerRequestId,
        remoteTaskId: remote.taskId || video.remoteTaskId,
        remoteVideoId: remote.videoId || video.remoteVideoId,
        status: remote.status,
        progress: remote.progress,
        videoUrl: remoteUrl,
        error: remote.error ? '视频供应商返回状态警告，请稍后刷新' : null,
        completedAt: remote.status === 'completed' ? new Date() : null,
      },
    });
    const current = await prisma.generatedVideo.findUnique({ where: { id: video.id } });
    if (!current) throw new HttpError(404, 'Not found');
    return { video: current, changed: changed.count === 1 };
  });
  const persistedRemote = persisted.video;

  if (persistedRemote.status !== 'completed' || remote.status !== 'completed') return persistedRemote;
  if ((!persisted.changed && video.status !== 'completed') || persistedRemote.videoUrl.startsWith('/videos/')) return persistedRemote;

  if (lease) {
    const owned = await prisma.generatedVideo.updateMany({
      where: { id: video.id, ...videoLeaseWhere(lease), status: 'completed' },
      data: { pollLeaseUntil: new Date(Date.now() + 180_000) },
    });
    if (!owned.count) return persistedRemote;
  }
  const stored = await storeCompletedVideo(lease ? `${video.id}-${lease.pollEpoch}-${lease.pollOwner}` : video.id, remote.status, remoteUrl, credentials);
  if (!stored.storageDir || !stored.storageRoot) return persistedRemote;

  try {
    return await withSerializedDatabaseWrite('Persist local video result', () => prisma.generatedVideo.update({
      where: { id: video.id, userId: video.userId, status: 'completed', user: { isActive: true }, ...(lease ? videoLeaseWhere(lease) : {}) },
      data: {
        videoUrl: stored.videoUrl,
        storageDir: stored.storageDir,
      },
    }));
  } catch (error) {
    // 提交成功但回执丢失时不能删除已被记录引用的媒体；读库失败也先保留待对账。
    const current = await prisma.generatedVideo.findFirst({ where: { id: video.id, userId: video.userId } }).catch(() => undefined);
    if (current !== undefined && current?.videoUrl !== stored.videoUrl) await getVideoStorage(stored.storageRoot).remove(stored.videoUrl);
    logger.warn(`Unable to persist local video path for ${video.id}; retaining remote URL: ${String(error)}`);
    return current || persistedRemote;
  }
}

async function loadVideoProvider(provider: string, model: string, mode: VideoMode) {
  const config = await withDatabaseRetry('Load video provider', () => prisma.apiConfig.findUnique({ where: { provider } }));
  if (!config || !config.isActive) throw new HttpError(400, '所选视频供应商未启用');
  if (!parseModels(config.models).includes(model)) throw new HttpError(400, '所选视频模型未启用');

  const capabilities = parseCustomModelCapabilities(config.capabilities)[model];
  const supported = mode === 'text'
    ? capabilities?.textToVideo
    : mode === 'image' ? capabilities?.imageToVideo : capabilities?.keyframes;
  if (!supported) throw new HttpError(400, '所选模型不支持当前视频生成模式');
  if (!config.apiKey || !config.baseUrl) throw new HttpError(400, '视频供应商的 API 密钥或 Base URL 未配置');

  const apiProtocol = normalizeCustomApiProtocol(config.apiProtocol);
  if (!isCustomVideoApiProtocol(apiProtocol)) {
    throw new HttpError(400, `API protocol ${apiProtocol} does not support video generation`);
  }

  return {
    credentials: {
      apiKey: decryptApiKey(config.apiKey, provider),
      baseUrl: config.baseUrl,
    },
    apiProtocol,
  };
}

function videoProviderForProtocol(apiProtocol: CustomVideoApiProtocol, model?: string) {
  return apiProtocol === 'grok-video' || isGrokVideoModel(model)
    ? new GrokVideoProvider()
    : new AgnesVideoProvider();
}

function providerErrorMessage(error: unknown, fallback: string): string {
  return error instanceof VideoProviderError && error.statusCode ? `视频供应商暂时无法查询（HTTP ${error.statusCode}）` : fallback;
}

function applyProviderRetryAfter(res: Response, error: unknown): void {
  if (error instanceof VideoProviderError && error.retryAfter) {
    res.set('Retry-After', error.retryAfter);
  }
}

function isPermanentPollingError(error: unknown): boolean {
  return (error instanceof VideoProviderError && !error.retryable)
    || (error instanceof HttpError && error.statusCode >= 400 && error.statusCode < 500);
}

async function refreshRemoteVideo(video: GeneratedVideo): Promise<GeneratedVideo> {
  const lease = await acquireVideoPollLease(video);
  if (!lease) return await prisma.generatedVideo.findFirst({ where: { id: video.id, userId: video.userId } }) || video;
  try {
    const current = await prisma.generatedVideo.findFirst({ where: { id: video.id, ...videoLeaseWhere(lease) } });
    if (!current || ['completed', 'failed'].includes(current.status)) return current || video;
    const configuredProvider = await loadVideoProvider(current.provider, current.model, current.mode as VideoMode);
    const remote = await withAiConcurrencyLimit(async () => {
      const owned = await prisma.generatedVideo.updateMany({
        where: { id: current.id, ...videoLeaseWhere(lease), status: { in: ['queued', 'in_progress'] } },
        data: { pollLeaseUntil: new Date(Date.now() + 180_000) },
      });
      if (!owned.count) throw new HttpError(409, '视频查询已由其他实例接管');
      return videoProviderForProtocol(configuredProvider.apiProtocol, current.model).status({
        videoId: current.remoteVideoId,
        taskId: current.remoteTaskId,
      }, configuredProvider.credentials);
    });
    return await persistRemoteVideoResult(current, remote, configuredProvider.credentials, lease);
  } catch (error) {
    // 查询鉴权/配置失效不证明生成失败，保留任务与额度等待修复配置后核对。
    if (!isPermanentPollingError(error)) throw error;
    return await prisma.generatedVideo.findFirst({ where: { id: video.id, userId: video.userId } }) || video;
  } finally {
    await releaseVideoPollLease(video.id, lease);
  }
}

async function ensureLocalCompletedVideo(video: GeneratedVideo): Promise<GeneratedVideo> {
  if (video.status !== 'completed' || !video.videoUrl || video.videoUrl.startsWith('/videos/')) {
    return video;
  }
  const lease = await acquireVideoPollLease(video);
  if (!lease) return video;
  try {
    const configuredProvider = await loadVideoProvider(video.provider, video.model, video.mode as VideoMode);
    return await persistRemoteVideoResult(video, {
      taskId: video.remoteTaskId,
      videoId: video.remoteVideoId,
      status: video.status,
      progress: video.progress,
      videoUrl: video.videoUrl,
      error: video.error || '',
    }, configuredProvider.credentials, lease);
  } catch (error) {
    logger.warn(`Unable to materialize completed video ${video.id} locally: ${String(error)}`);
    return video;
  } finally {
    await releaseVideoPollLease(video.id, lease);
  }
}

function pollRemoteVideo(video: GeneratedVideo): Promise<GeneratedVideo> {
  const existing = activeVideoPolls.get(video.id);
  if (existing) return existing;
  const task = refreshRemoteVideo(video);
  activeVideoPolls.set(video.id, task);
  void task.then(
    () => activeVideoPolls.delete(video.id),
    () => activeVideoPolls.delete(video.id),
  );
  return task;
}

export async function recoverInterruptedVideoGenerations(): Promise<number> {
  const interrupted = await prisma.generatedVideo.findMany({
    where: {
      status: 'queued',
      remoteTaskId: '',
      remoteVideoId: '',
    },
    select: { id: true, userId: true },
  });
  let count = 0;
  for (const video of interrupted) {
    if (await markVideoAcceptanceUnknown(video.id, video.userId)) count += 1;
  }
  if (count > 0) logger.warn(`Marked ${count} interrupted video generation(s) for acceptance reconciliation`);
  return count;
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
    const mode = req.body.mode as VideoMode;
    const requestKey = typeof req.body.requestKey === 'string' ? req.body.requestKey : null;
    const requestHash = requestFingerprint({
      provider: req.body.provider, model: req.body.model, mode,
      prompt: req.body.prompt, negativePrompt: req.body.negativePrompt || '',
      sourceImageUrl: req.body.sourceImageUrl || '', keyframeUrls: req.body.keyframeUrls || [],
      width: req.body.width, height: req.body.height, numFrames: req.body.numFrames,
      frameRate: req.body.frameRate, numInferenceSteps: req.body.numInferenceSteps, seed: req.body.seed,
    });
    const reuse = () => findVideoSubmission(req.userId!, requestKey, requestHash);
    const existing = await reuse();
    if (existing) { res.status(202).json(serialiseVideo(existing)); return; }
    const routes = await videoRoutes(req.body.provider, req.body.model, mode);
    const first = await firstLoadableVideoRoute(routes, 0, mode);
    if (!first) throw new HttpError(400, '所选视频模型当前没有可用渠道');
    let { route, configured: configuredProvider, index: routeIndex } = first;
    const id = randomUUID();
    const options: CreateVideoOptions = {
      model: route.model,
      prompt: req.body.prompt,
      negativePrompt: req.body.negativePrompt || '',
      mode,
      sourceImageUrl: req.body.sourceImageUrl,
      keyframeUrls: req.body.keyframeUrls,
      width: req.body.width,
      height: req.body.height,
      numFrames: req.body.numFrames,
      frameRate: req.body.frameRate,
      numInferenceSteps: req.body.numInferenceSteps,
      seed: req.body.seed,
    };

    let queuedVideo: GeneratedVideo;
    try {
      queuedVideo = await queueVideoSubmission({
          id,
          requestKey,
          requestHash,
          userId: req.userId!,
          provider: route.provider,
          model: options.model,
          prompt: options.prompt,
          negativePrompt: options.negativePrompt || '',
          mode,
          sourceImageUrl: options.sourceImageUrl || '',
          keyframeUrls: JSON.stringify(options.keyframeUrls || []),
          width: options.width,
          height: options.height,
          numFrames: options.numFrames,
          frameRate: options.frameRate,
          numInferenceSteps: options.numInferenceSteps,
          seed: options.seed,
      });
    } catch (error) {
      const original = await reuse();
      if (original) { res.status(202).json(serialiseVideo(original)); return; }
      throw error;
    }
    if (!await claimVideoSubmission(id, req.userId!)) {
      res.status(202).json(serialiseVideo(await prisma.generatedVideo.findUniqueOrThrow({ where: { id, userId: req.userId! } })));
      return;
    }

    let remote: RemoteVideoResult;
    let video = { ...queuedVideo, acceptanceState: 'submitting' };
    let upstreamAccepted = false;
    for (;;) {
      try {
        remote = await withAiConcurrencyLimit(() => (
          videoProviderForProtocol(configuredProvider.apiProtocol, options.model)
            .create(options, configuredProvider.credentials)
        ));
        upstreamAccepted = true;
        if (!await acceptVideoSubmission(id, req.userId!, remote)) {
          res.status(202).json(serialiseVideo(await prisma.generatedVideo.findUniqueOrThrow({ where: { id, userId: req.userId! } })));
          return;
        }
        video = { ...video, acceptanceState: 'accepted', remoteTaskId: remote.taskId, remoteVideoId: remote.videoId };
        break;
      } catch (error) {
        const definitiveRejection = !upstreamAccepted && (isPreWorkNetworkError(error)
          || (error instanceof VideoProviderError && error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500 && error.statusCode !== 408));
        if (!definitiveRejection) {
          const unknown = await markVideoAcceptanceUnknown(id, req.userId!);
          res.status(202).json(serialiseVideo(unknown || video));
          return;
        }
        const message = error instanceof VideoProviderError ? `视频供应商拒绝请求（HTTP ${error.statusCode || 'unknown'}）` : '视频请求在提交前被拒绝';
        if (route.logical) {
          const { isChannelHealthSignal, isFailoverEligible, recordChannelFailure } = await import('../services/modelRouting');
          const statusCode = error instanceof VideoProviderError ? error.statusCode : undefined;
          const preWork = isPreWorkNetworkError(error);
          if (preWork || isChannelHealthSignal({ status_code: statusCode })) await recordChannelFailure(route.provider, route.model, message);
          // Only a rejection before the upstream accepted work may move to the next binding.
          const next = preWork || isFailoverEligible({ status_code: statusCode })
            ? await firstLoadableVideoRoute(routes, routeIndex + 1, mode).catch(() => null)
            : null;
          if (next) {
            logger.warn(`Video route ${req.body.model} failed on ${route.provider}/${route.model}; retrying with ${next.route.provider}/${next.route.model}`);
            ({ route, configured: configuredProvider, index: routeIndex } = next);
            options.model = route.model;
            video = await withSerializedDatabaseWrite('Reroute video generation', () => prisma.generatedVideo.update({
              where: { id },
              data: { provider: route.provider, model: route.model },
            }));
            continue;
          }
        }
        await failVideoGeneration(id, message, {}, { userId: req.userId!, definitive: true });
        applyProviderRetryAfter(res, error);
        throw new HttpError(videoProviderClientStatus(error), message);
      }
    }

    const lease = await acquireVideoPollLease(video);
    if (!lease) { res.status(202).json(serialiseVideo(await prisma.generatedVideo.findUniqueOrThrow({ where: { id, userId: req.userId! } }))); return; }
    try {
      const updated = await persistRemoteVideoResult(video, remote, configuredProvider.credentials, lease);
      res.status(202).json(serialiseVideo(updated));
    } catch (error) {
      logger.error(`Video provider accepted ${id}, but its result could not be persisted`, error);
      const current = await prisma.generatedVideo.findFirst({ where: { id, userId: req.userId! } }).catch(() => null);
      if (current) { res.status(202).json(serialiseVideo(current)); return; }
      throw new HttpError(503, '视频任务已被供应商接受，请回读原任务，不要重新提交');
    } finally {
      await releaseVideoPollLease(id, lease);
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
    const materialized = await Promise.all(items.map(ensureLocalCompletedVideo));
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
