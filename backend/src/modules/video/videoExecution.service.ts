import { randomUUID } from 'crypto';
import type { GeneratedVideo } from '@prisma/client';
import type { CreateVideoOptions, VideoMode } from '../../services/agnesVideo';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { withSerializedDatabaseWrite } from '../../utils/databaseRetry';
import { withAiConcurrencyLimit } from '../../services/aiConcurrency';
import { VideoProviderError, videoProviderClientStatus } from '../../services/videoProviderError';
import { acquireVideoPollLease, failVideoGeneration, markVideoAcceptanceUnknown, releaseVideoPollLease, videoLeaseWhere } from '../../services/videoGenerationLifecycle';
import { requestFingerprint } from '../../services/requestFingerprint';
import { isPreWorkNetworkError } from '../../utils/networkErrors';
import { acceptVideoSubmission, claimVideoSubmission, findVideoSubmission, queueVideoSubmission } from './videoSubmission.service';
import { firstLoadableVideoRoute, loadVideoProvider, videoProviderForProtocol, videoRoutes } from './videoProvider.service';
import { persistRemoteVideoResult, type RemoteVideoResult } from './videoResult.service';

export interface VideoSubmissionInput extends CreateVideoOptions {
  provider: string;
  requestKey?: string;
}

export class VideoSubmissionError extends HttpError {
  constructor(statusCode: number, message: string, public readonly retryAfter?: string) {
    super(statusCode, message);
  }
}

function parseStoredKeyframeUrls(raw: string | null | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((url): url is string => typeof url === 'string') : [];
  } catch {
    return [];
  }
}

/** Never replay a dispatched or ambiguous paid request. CAS immediately before the provider call elects one sender. */
export async function advanceStoredVideo(video: GeneratedVideo) {
  if (video.status === 'completed') return ensureLocalCompletedVideo(video);
  if (video.remoteTaskId || video.remoteVideoId) return pollRemoteVideo(video);
  if (video.acceptanceState !== 'not_submitted') return video;
  const mode = video.mode as VideoMode;
  const routes = [{provider:video.provider, model:video.model, logical:false}];
  const first = await firstLoadableVideoRoute(routes, 0, mode).catch(async error => {
    if (!(error instanceof HttpError) || error.statusCode >= 500) throw error;
    logger.warn(
      `Video generation failed before submission [${video.provider}] id=${video.id} model=${video.model} mode=${mode} reason=${error.message}`,
    );
    await failVideoGeneration(video.id, '视频未发送，所选通道已不可用', {}, {userId:video.userId,onlyUnsubmitted:true,definitive:true});
    return null;
  });
  if (!first) return video;
  return dispatchQueuedVideo(video, routes, first, storedVideoOptions(video), video.model);
}

function storedVideoOptions(video: GeneratedVideo): CreateVideoOptions {
  const mode = video.mode as VideoMode;
  return {
    mode,
    model: video.model,
    prompt: video.prompt,
    negativePrompt: video.negativePrompt,
    sourceImageUrl: video.sourceImageUrl || undefined,
    sourceVideoUrl: (mode === 'edit' || mode === 'extend') ? (video.sourceImageUrl || undefined) : undefined,
    keyframeUrls: parseStoredKeyframeUrls(video.keyframeUrls),
    width: video.width,
    height: video.height,
    numFrames: video.numFrames,
    frameRate: video.frameRate,
    duration: video.duration ?? undefined,
    aspectRatio: video.aspectRatio ?? undefined,
    resolution: (video.resolution as CreateVideoOptions['resolution']) ?? undefined,
    generateAudio: video.generateAudio ?? undefined,
    cameraFixed: video.cameraFixed ?? undefined,
    previousInteractionId: video.previousInteractionId ?? undefined,
    stripAudio: video.stripAudio ?? undefined,
    numInferenceSteps: video.numInferenceSteps ?? undefined,
    seed: video.seed ?? undefined,
  };
}

const activeVideoPolls = new Map<string, Promise<GeneratedVideo>>();
const VIDEO_MAX_ACTIVE_AGE_MS = 24 * 60 * 60 * 1_000;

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
    if (
      !['completed', 'failed'].includes(remote.status)
      && Date.now() - current.createdAt.getTime() > VIDEO_MAX_ACTIVE_AGE_MS
    ) {
      logger.warn(`Video generation expired [${current.provider}] id=${current.id} model=${current.model} ageMs=${Date.now() - current.createdAt.getTime()}`);
      const expired = await failVideoGeneration(
        current.id,
        '视频生成超过 24 小时未完成，已自动超时结束',
        {},
        { userId: current.userId, definitive: true },
      );
      return expired || await prisma.generatedVideo.findFirst({ where: { id: video.id, userId: video.userId } }) || current;
    }
    return await persistRemoteVideoResult(current, remote, configuredProvider.credentials, lease);
  } catch (error) {
    // 404 表示上游任务明确不存在或已过期，可以终止并释放轮询。
    if (error instanceof VideoProviderError && error.statusCode === 404) {
      logger.warn(`Video generation upstream 404 [${video.provider}] id=${video.id} model=${video.model} remoteTaskId=${video.remoteTaskId || video.remoteVideoId || 'none'}`);
      const failed = await failVideoGeneration(
        video.id,
        '上游视频任务不存在或已过期',
        {},
        { userId: video.userId, definitive: true },
      ).catch(() => null);
      return failed || await prisma.generatedVideo.findFirst({ where: { id: video.id, userId: video.userId } }) || video;
    }
    // 查询鉴权/配置失效不证明生成失败，保留任务与额度等待修复配置后核对。
    if (!isPermanentPollingError(error)) throw error;
    logger.warn(
      `Video generation poll error preserved [${video.provider}] id=${video.id} model=${video.model} remoteTaskId=${video.remoteTaskId || video.remoteVideoId || 'none'}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return await prisma.generatedVideo.findFirst({ where: { id: video.id, userId: video.userId } }) || video;
  } finally {
    await releaseVideoPollLease(video.id, lease).catch(releaseError => {
      logger.warn(`Unable to release video poll lease for ${video.id}: ${String(releaseError)}`);
    });
  }
}

export async function ensureLocalCompletedVideo(video: GeneratedVideo): Promise<GeneratedVideo> {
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
    await releaseVideoPollLease(video.id, lease).catch(releaseError => {
      logger.warn(`Unable to release video poll lease for ${video.id}: ${String(releaseError)}`);
    });
  }
}

export function pollRemoteVideo(video: GeneratedVideo): Promise<GeneratedVideo> {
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
  const now = new Date();
  const result = await prisma.generatedVideo.updateMany({
    where: { status: { in: ['queued', 'in_progress'] }, acceptanceState: 'submitting', remoteTaskId: '', remoteVideoId: '',
      OR: [{ submissionLeaseUntil: { lte: now } }, { submissionLeaseUntil: null, updatedAt: { lt: new Date(now.getTime() - 300_000) } }] },
    data: { acceptanceState: 'unknown_acceptance', error: '供应商受理结果暂不确定，请核对原任务' },
  });
  // Long-expired unknown_acceptance rows are transitioned to terminal failed without refunding quota
  // (since upstream acceptance could not be disproved), preventing them from staying queued indefinitely.
  const expiredUnknown = await prisma.generatedVideo.updateMany({
    where: {
      status: { in: ['queued', 'in_progress'] },
      acceptanceState: 'unknown_acceptance',
      remoteTaskId: '', remoteVideoId: '',
      createdAt: { lt: new Date(now.getTime() - VIDEO_MAX_ACTIVE_AGE_MS) },
    },
    data: {
      status: 'failed',
      completedAt: now,
      error: '供应商受理结果长期未确认（超过 24 小时），任务已自动关闭',
    },
  });
  if (result.count > 0) {
    logger.warn(`Video startup recovery marked ${result.count} interrupted submission(s) as unknown_acceptance`);
  }
  if (expiredUnknown.count > 0) {
    logger.warn(`Video recovery closed ${expiredUnknown.count} expired unknown_acceptance task(s) older than 24h`);
  }
  return result.count + expiredUnknown.count;
}

/** Accepts validated input; owns quota, idempotency and conservative unknown acceptance. */
export async function submitVideo(userId: string, input: VideoSubmissionInput): Promise<GeneratedVideo> {
  const mode = input.mode;
  const requestKey = typeof input.requestKey === 'string' ? input.requestKey : null;
  const effectiveSourceUrl = (mode === 'edit' || mode === 'extend')
    ? (input.sourceVideoUrl || input.sourceImageUrl || '')
    : (input.sourceImageUrl || '');
  const requestHash = requestFingerprint({
    provider: input.provider, model: input.model, mode,
    prompt: input.prompt, negativePrompt: input.negativePrompt || '',
    sourceImageUrl: effectiveSourceUrl, keyframeUrls: input.keyframeUrls || [],
    width: input.width, height: input.height, numFrames: input.numFrames,
    frameRate: input.frameRate, duration: input.duration,
    aspectRatio: input.aspectRatio, resolution: input.resolution, generateAudio: input.generateAudio,
    cameraFixed: input.cameraFixed, previousInteractionId: input.previousInteractionId, stripAudio: input.stripAudio,
    numInferenceSteps: input.numInferenceSteps, seed: input.seed,
  });
  const reuse = () => findVideoSubmission(userId, requestKey, requestHash);
  const existing = await reuse();
  if (existing) return existing;
  const routes = await videoRoutes(input.provider, input.model, mode);
  const first = await firstLoadableVideoRoute(routes, 0, mode);
  if (!first) throw new HttpError(400, '所选视频模型当前没有可用渠道');
  const { route } = first;
  const id = randomUUID();
  let queuedVideo: GeneratedVideo;
  try {
    queuedVideo = await queueVideoSubmission({
      id, userId, requestKey, requestHash,
      provider: route.provider, model: route.model, mode,
      prompt: input.prompt, negativePrompt: input.negativePrompt || '',
      sourceImageUrl: effectiveSourceUrl,
      keyframeUrls: JSON.stringify(input.keyframeUrls || []),
      width: input.width, height: input.height,
      numFrames: input.numFrames, frameRate: input.frameRate,
      duration: input.duration, aspectRatio: input.aspectRatio, resolution: input.resolution,
      generateAudio: input.generateAudio, cameraFixed: input.cameraFixed,
      previousInteractionId: input.previousInteractionId, stripAudio: input.stripAudio,
      numInferenceSteps: input.numInferenceSteps, seed: input.seed,
    });
  } catch (error) {
    const original = await reuse();
    if (original) return original;
    throw error;
  }
  const options = storedVideoOptions(queuedVideo);

  // Gemini Omni Interactions API executes synchronously for 1–10 minutes (especially 4K / extend).
  // Return 202 immediately and run the interaction in the background under a 16-minute submission lease.
  if (first.configured.apiProtocol === 'gemini-video') {
    void dispatchQueuedVideo(queuedVideo, routes, first, options, input.model).catch(error => {
      logger.warn(
        `Background Gemini Omni video dispatch ended [${route.provider}] id=${id} model=${options.model}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    return { ...queuedVideo, status: 'in_progress', progress: 10 };
  }

  return dispatchQueuedVideo(queuedVideo, routes, first, options, input.model);
}

async function dispatchQueuedVideo(
  queuedVideo: GeneratedVideo,
  routes: Awaited<ReturnType<typeof videoRoutes>>,
  first: NonNullable<Awaited<ReturnType<typeof firstLoadableVideoRoute>>>,
  options: CreateVideoOptions,
  requestedModel: string,
) {
  const { id, userId } = queuedVideo;
  const mode = options.mode;
  let { route, configured: configuredProvider, index: routeIndex } = first;
  const owner = randomUUID();
  const claimOptions = first.configured.apiProtocol === 'gemini-video'
    ? { leaseMs: 16 * 60_000, markInProgress: true }
    : undefined;
  let claimed = false;
  let remote: RemoteVideoResult;
  let video = { ...queuedVideo, acceptanceState: 'submitting' };
  let upstreamAccepted = false;
  for (;;) {
    try {
      const dispatched = await withAiConcurrencyLimit(async () => {
        if (!claimed) {
          if (!await claimVideoSubmission(id, userId, owner, claimOptions)) return null;
          claimed = true;
        }
        return videoProviderForProtocol(configuredProvider.apiProtocol, options.model).create(options, configuredProvider.credentials);
      });
      if (!dispatched) return prisma.generatedVideo.findUniqueOrThrow({ where: { id, userId } });
      remote = dispatched;
      upstreamAccepted = true;
      if (!await acceptVideoSubmission(id, userId, owner, remote)) {
        return await prisma.generatedVideo.findUniqueOrThrow({ where: { id, userId } });
      }
      logger.info(
        `Video generation accepted [${route.provider}] id=${id} model=${options.model} mode=${mode} protocol=${configuredProvider.apiProtocol} remoteTaskId=${remote.taskId || remote.videoId || 'none'} status=${remote.status}`,
      );
      video = { ...video, acceptanceState: 'accepted', remoteTaskId: remote.taskId, remoteVideoId: remote.videoId };
      break;
    } catch (error) {
      const definitiveRejection = !upstreamAccepted && (isPreWorkNetworkError(error)
        || (error instanceof VideoProviderError && error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500 && error.statusCode !== 408));
      if (!definitiveRejection) {
        logger.warn(
          `Video generation acceptance unknown [${route.provider}] id=${id} model=${options.model} mode=${mode}: ${error instanceof Error ? error.message : String(error)}`,
        );
        const unknown = await markVideoAcceptanceUnknown(id, userId, owner);
        return unknown || video;
      }
      const detail = error instanceof VideoProviderError ? extractReadableProviderError(error.message) : '';
      const message = error instanceof VideoProviderError
        ? `视频供应商拒绝请求（HTTP ${error.statusCode || 'unknown'}）${detail ? `：${detail}` : ''}`
        : '视频请求在提交前被拒绝';
      if (route.logical) {
        const { isChannelHealthSignal, isFailoverEligible, recordChannelFailure } = await import('../../services/modelRouting');
        const statusCode = error instanceof VideoProviderError ? error.statusCode : undefined;
        const preWork = isPreWorkNetworkError(error);
        if (preWork || isChannelHealthSignal({ status_code: statusCode })) await recordChannelFailure(route.provider, route.model, message);
        // Only a rejection before the upstream accepted work may move to the next binding.
        const next = preWork || isFailoverEligible({ status_code: statusCode })
          ? await firstLoadableVideoRoute(routes, routeIndex + 1, mode).catch(() => null)
          : null;
        if (next) {
          logger.warn(`Video route ${requestedModel} failed on ${route.provider}/${route.model}; retrying with ${next.route.provider}/${next.route.model}`);
          ({ route, configured: configuredProvider, index: routeIndex } = next);
          options.model = route.model;
          video = await withSerializedDatabaseWrite('Reroute video generation', () => prisma.generatedVideo.update({
            where: { id },
            data: { provider: route.provider, model: route.model },
          }));
          continue;
        }
      }
      logger.warn(`Video generation rejected [${route.provider}] id=${id} model=${options.model} mode=${mode} reason=${message}`);
      await failVideoGeneration(id, message, {}, { userId, definitive: true });
      throw new VideoSubmissionError(videoProviderClientStatus(error), message, error instanceof VideoProviderError ? error.retryAfter : undefined);
    }
  }

  const lease = await acquireVideoPollLease(video);
  if (!lease) return await prisma.generatedVideo.findUniqueOrThrow({ where: { id, userId } });
  try {
    const updated = await persistRemoteVideoResult(video, remote, configuredProvider.credentials, lease);
    return updated;
  } catch (error) {
    logger.error(`Video provider accepted ${id}, but its result could not be persisted`, error);
    const current = await prisma.generatedVideo.findFirst({ where: { id, userId } }).catch(() => null);
    if (current) return current;
    throw new HttpError(503, '视频任务已被供应商接受，请回读原任务，不要重新提交');
  } finally {
    await releaseVideoPollLease(id, lease).catch(releaseError => {
      logger.warn(`Unable to release video poll lease for ${id}: ${String(releaseError)}`);
    });
  }
}


function extractReadableProviderError(raw: string): string {
  const jsonStart = /returned HTTP \d+:\s*(\{[\s\S]*)$/i.exec(raw);
  if (!jsonStart) return '';
  const body = jsonStart[1].trim();
  let candidate = '';
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const errObj = parsed.error && typeof parsed.error === 'object' ? parsed.error as Record<string, unknown> : null;
    candidate = (errObj && typeof errObj.message === 'string' ? errObj.message : '')
      || (typeof parsed.error === 'string' ? parsed.error : '')
      || (typeof parsed.message === 'string' ? parsed.message : '');
  } catch {
    // Handle truncated JSON bodies (e.g. clipped at 500 chars by videoProviderResponseError).
    const msgMatch = /"(?:message|detail|error)"\s*:\s*"((?:\\.|[^"\\])+)"/i.exec(body);
    if (!msgMatch) return '';
    candidate = msgMatch[1].replace(/\\"/g, '"').replace(/\\n/g, ' ');
  }
  const lower = candidate.toLowerCase();
  if (/moderation|safety|policy|blocked|nsfw|content.?filter/.test(lower)) {
    return '内容未通过上游安全审核，请调整提示词或参考素材';
  }
  if (/duration|8\.7|seconds|too long/.test(lower)) {
    return '视频时长超出当前模型允许范围';
  }
  if (/resolution|1080p|720p|aspect/.test(lower)) {
    return '当前模型或模式不支持所选分辨率/比例';
  }
  if (/insufficient|quota|balance|credit|billing/.test(lower)) {
    return '上游视频渠道余额或配额不足';
  }
  if (/rate.?limit|too many requests/.test(lower)) {
    return '上游请求过于频繁，请稍后重试';
  }
  if (/model.*not|unsupported model|no available channel/.test(lower)) {
    return '上游渠道暂不支持所选视频模型';
  }
  if (/image|video|url|download|fetch/.test(lower)) {
    return '参考图片或源视频链接无法被上游正常读取';
  }
  const sanitized = candidate
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/gi, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return sanitized.slice(0, 120);
}
