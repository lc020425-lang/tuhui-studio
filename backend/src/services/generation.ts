import { attachReferences } from './workspaceReferences';
import { publishGenerationState } from '../queue/generationEvents';
import { validateGuidedMaskEditInput } from './guidedMaskEdit';
import { v4 as uuidv4 } from 'uuid';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { HttpError } from '../utils/httpError';
import { withDatabaseRetry } from '../utils/databaseRetry';
import { localDayBounds, releaseGenerationSlot, reserveGenerationSlot, withGenerationQuotaTransaction, type GenerationAction } from './generationQuota';
import { requestFingerprint } from './requestFingerprint';
import { galleryTagLabel } from './galleryTags';
import { getUploadDirectory, storageDirectoryForRecord } from './imageStorage';
import { recordGenerationFailure } from './usageStats';
import { imageUrlForAccess } from './imageAccess';
import { generationProgressFromDiagnostics, resolveGenerationSeed, resolveImageProvider, validateImageProviderMode, type GenerationTaskRequest, type ResolvedImageProvider } from './generationRunner';
import * as generationQueue from '../queue/generationQueue';
import { assertGenerationAvailable, enqueueGenerationJob, GENERATION_JOB_SCHEMA_VERSION } from '../queue/generationQueue';
import { isLogicalProvider } from './logicalProvider';
import { gptImageRequestSize, supportsCustomGptImageSize } from './aiProviders/gptImageSize';
import { isCodexImageModel, isGifCapableImageModel } from './aiProviders/customOpenAICompatible';
import { IMAGE_SCALES, imageAspectRatios, validateLegacyImageOutputChoices, resolveUserImageModelPreset, ImageAspectRatio, aspectRatioError, customAspectRatioError, isCustomImageAspectRatio, isImageAspectRatio, loadImageModelPresets } from './imageModelPresets';

export interface GenerateImageRequest extends Omit<GenerationTaskRequest, 'width' | 'height' | 'quality' | 'aspectRatio'> {
  aspectRatio?: ImageAspectRatio;
  customAspectRatio?: string;
  width?: number;
  height?: number;
  quality?: string;
  /**
   * Optional client-supplied key. A repeated submission with the same key and
   * user returns the original task instead of creating a duplicate.
   */
  idempotencyKey?: string;
}

export interface GenerateImageResponse {
  id: string;
  /** 非阻塞模式下首次响应时 imageUrl 为空字符串，需轮询 /status/:id */
  imageUrl: string;
  duration: number;
  pending: boolean;
  status?: 'pending' | 'running' | 'completed' | 'failed';
  execution?: 'server';
}

/**
 * Terminal failure compensation: marks a pending/running task failed, refunds the
 * quota slot reserved on its creation date and records the provider failure.
 * Idempotent; safe to call from the worker more than once.
 */
export async function failGeneration(
  id: string, error: string, diagnostics: object = {},
  guard: { onlyUnstarted?: boolean; expectedAttempts?: number; canFail?: () => Promise<boolean>; releaseIdempotencyKey?: boolean } = {},
): Promise<boolean> {
  const safeError = error
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]');
  let agentTurnId: string | undefined;
  const failed = await withDatabaseRetry('Compensate failed generation', () => prisma.$transaction(async tx => {
    const record = await tx.generatedImage.findUnique({
      where: { id },
      select: { status: true, userId: true, createdAt: true, provider: true, attempts: true, diagnostics: true, jobPayload: true, imageChatTurn: { select: { id: true } } },
    });
    if (!record || !['pending', 'running'].includes(record.status)) return false;
    try { agentTurnId = JSON.parse(record.jobPayload || '{}').agentTurnId; } catch { /* legacy payload */ }
    if (guard.canFail && !await guard.canFail()) return false;
    const changed = await tx.generatedImage.updateMany({
      where: {
        id, status: guard.onlyUnstarted ? 'pending' : { in: ['pending', 'running'] },
        attempts: guard.onlyUnstarted ? 0 : guard.expectedAttempts ?? record.attempts,
      },
      data: {
        status: 'failed',
        completedAt: new Date(),
        error: safeError,
        ...(guard.releaseIdempotencyKey ? { idempotencyKey: null } : {}),
        diagnostics: JSON.stringify({ ...generationProgressFromDiagnostics(record.diagnostics), ...diagnostics }),
        // A failed task never runs again; drop its source image instead of keeping it forever.
        jobPayload: JSON.stringify({ action: (() => { try { return JSON.parse(record.jobPayload || '{}').action; } catch { return undefined; } })(), agentTurnId }),
      },
    });
    if (!changed.count) return false;
    if (record.imageChatTurn) await tx.imageChatTurn.updateMany({
      where: { generationId: id, status: { in: ['pending', 'running'] } },
      data: { status: 'failed', error: safeError, completedAt: new Date() },
    });
    await releaseGenerationSlot(tx, record.userId, record.createdAt);
    await recordGenerationFailure(tx, localDayBounds(record.createdAt).date, record.provider);
    return true;
  }));
  if (failed) await publishGenerationState(id, 'failed', agentTurnId);
  return failed;
}

interface QueuedGenerationInput {
  id: string;
  request: GenerationTaskRequest;
  providerName: string;
  ipAddress: string;
  userId: string;
  storageDir: string;
  idempotencyKey: string | null;
  requestHash: string;
  action: GenerationAction;
  schemaVersion: number;
  execution: 'server';
}

async function createQueuedGeneration(input: QueuedGenerationInput): Promise<void> {
  const { id, request, providerName, idempotencyKey } = input;
  await withGenerationQuotaTransaction('Queue image generation', async tx => {
      const createdAt = new Date();
      const { allowPublic } = await reserveGenerationSlot(tx, input.userId, input.action, createdAt);

      await tx.generatedImage.create({
        data: {
          id,
          createdAt,
          prompt: request.prompt,
          negPrompt: request.negPrompt,
          provider: providerName,
          model: request.model,
          style: request.style || 'default',
          tags: galleryTagLabel(request.productCategory, request.prompt),
          width: request.width,
          height: request.height,
          quality: request.quality,
          mode: request.sourceImage || request.referenceIds?.length ? 'img2img' : 'txt2img',
          action: input.action, agentMessageId: request.agentTurnId,
          sourceImageUrl: '',
          status: 'pending',
          ipAddress: input.ipAddress,
          userId: input.userId,
          imageUrl: '',
          isPublic: allowPublic,
          storageDir: storageDirectoryForRecord(input.storageDir),
          accessToken: uuidv4(),
          idempotencyKey,
          requestHash: input.requestHash,
          schemaVersion: input.schemaVersion,
          execution: input.execution,
          jobPayload: JSON.stringify(request),
        },
      });
      if (request.referenceIds?.length) await attachReferences(tx,id,input.userId,request.referenceIds);
      if (request.chatTurnId) {
        const linked = await tx.imageChatTurn.updateMany({
          where: { id: request.chatTurnId, session: { userId: input.userId }, generationId: null, status: 'pending' },
          data: { generationId: id },
        });
        if (!linked.count) throw new HttpError(409, '连续改图轮次已结束或已删除，请重新提交');
      }
  });
}

const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

function normalizeIdempotencyKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new HttpError(400, `idempotencyKey must contain at most ${IDEMPOTENCY_KEY_MAX_LENGTH} characters`);
  }
  return trimmed;
}

interface GenerationStatusRecord {
  id: string;
  status: string;
  imageUrl: string;
  isPublic: boolean;
  accessToken: string;
  duration: number;
  execution?: string;
  requestHash: string | null;
}

async function findByIdempotencyKey(userId: string, idempotencyKey: string): Promise<GenerationStatusRecord | null> {
  return prisma.generatedImage.findFirst({
    where: { userId, idempotencyKey },
    select: { id: true, status: true, imageUrl: true, isPublic: true, accessToken: true, duration: true, execution: true, requestHash: true },
  });
}

function idempotentResponse(record: GenerationStatusRecord): GenerateImageResponse {
  const terminal = record.status === 'completed' || record.status === 'failed';
  return {
    id: record.id,
    imageUrl: record.status === 'completed' ? imageUrlForAccess(record) : '',
    duration: record.duration,
    pending: !terminal,
    ...(record.status === 'failed' ? { status: 'failed' as const } : {}),
  };
}

/**
 * Submits one image generation: validates the provider configuration, persists the
 * durable task (quota reserved, payload stored) and enqueues it for the worker.
 * Returns immediately with a pending task id; the caller polls /status/:id.
 */
export async function generateImage(
  request: GenerateImageRequest,
  ipAddress: string,
  userId: string,
  options: { execution?: 'server'; action?: GenerationAction } = {},
): Promise<GenerateImageResponse> {
  const execution = options.execution ?? 'server';
  const action = options.action ?? (request.agentTurnId ? 'agent' : request.mask ? 'mask' : 'workspace');
  const idempotencyKey = normalizeIdempotencyKey(request.idempotencyKey);
  const normalizedSourceImages = Array.isArray(request.sourceImages)
    ? request.sourceImages.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    : undefined;
  const primarySourceImage = request.sourceImage || normalizedSourceImages?.[0];
  const { idempotencyKey: _key, ...businessRequest } = request;
  const requestHash = requestFingerprint({ ...businessRequest,
    negPrompt: request.negPrompt || '', style: request.style || 'default',
    width: request.width ?? 1024, height: request.height ?? 1024, limitFileSize: request.limitFileSize ?? false,
    sourceImage: primarySourceImage || '',
    ...(normalizedSourceImages && normalizedSourceImages.length > 1 ? { sourceImages: normalizedSourceImages } : {}),
    mask: request.mask || '', action, execution });
  const reuse = (record: GenerationStatusRecord): GenerateImageResponse => {
    if (!record.requestHash || record.requestHash !== requestHash) {
      throw new HttpError(409, record.requestHash ? '相同幂等键的生成参数不同' : '历史任务缺少完整请求指纹，请回读原任务；新请求请使用新幂等键');
    }
    return idempotentResponse(record);
  };
  if (idempotencyKey) {
    const existing = await findByIdempotencyKey(userId, idempotencyKey);
    if (existing) return reuse(existing);
  }
  if (isLogicalProvider(request.provider)) throw new HttpError(400, '模型路由已移除，请重新选择供应商模型');
  // ─── 前置校验（同步，快速失败）──────────────────────────────────────────────
  const { aspectRatio, customAspectRatio, logicalModel: _retiredLogicalModel, ...legacyRequest } = request;
  if (aspectRatio !== undefined && customAspectRatio !== undefined) {
    throw new HttpError(400, 'aspectRatio and customAspectRatio cannot be submitted together');
  }
  if (aspectRatio !== undefined && !isImageAspectRatio(aspectRatio)) {
    throw new HttpError(400, aspectRatioError());
  }
  if (customAspectRatio !== undefined && !isCustomImageAspectRatio(customAspectRatio)) {
    throw new HttpError(400, customAspectRatioError());
  }
  if (request.maskMode !== undefined && !['native', 'guided'].includes(request.maskMode)) throw new HttpError(400, '不支持的蒙版编辑方式');
  if (request.maskMode && (!request.sourceImage || !request.mask)) throw new HttpError(400, '蒙版改图需要原图和蒙版');
  if (request.maskMode === 'guided' && request.limitFileSize) throw new HttpError(400, '蒙版改图需要无损保留原图，请在生成后使用图片压缩');
  if (request.resolution !== undefined && !IMAGE_SCALES.includes(request.resolution)) throw new HttpError(400, 'resolution must be 1k, 2k or 4k');
  if (request.background !== undefined && !['auto', 'opaque', 'transparent'].includes(request.background)) {
    throw new HttpError(400, 'background must be auto, opaque or transparent');
  }
  if (request.background === 'transparent' && request.outputFormat === 'jpeg') {
    throw new HttpError(400, '透明背景仅支持 PNG 或 WebP 输出格式，不支持 JPEG');
  }
  if (request.outputFormat !== undefined && !['png', 'jpeg', 'webp', 'gif'].includes(request.outputFormat)) {
    throw new HttpError(400, 'outputFormat must be png, jpeg, webp or gif');
  }
  if (request.frameCount !== undefined) {
    if (request.outputFormat !== 'gif') throw new HttpError(400, 'frameCount is only supported when outputFormat is gif');
    if (!Number.isInteger(request.frameCount) || request.frameCount < 1 || request.frameCount > 120) {
      throw new HttpError(400, 'frameCount must be an integer from 1 to 120');
    }
  }
  if (request.frameDurationMs !== undefined) {
    if (request.outputFormat !== 'gif') throw new HttpError(400, 'frameDurationMs is only supported when outputFormat is gif');
    if (!Number.isInteger(request.frameDurationMs) || request.frameDurationMs < 10 || request.frameDurationMs > 10_000) {
      throw new HttpError(400, 'frameDurationMs must be an integer from 10 to 10000');
    }
  }
  if (request.inputFidelity !== undefined && !['low', 'high'].includes(request.inputFidelity)) {
    throw new HttpError(400, 'inputFidelity must be low or high');
  }
  if (request.moderation !== undefined && !['auto', 'low'].includes(request.moderation)) {
    throw new HttpError(400, 'moderation must be auto or low');
  }
  const ratioMode = aspectRatio !== undefined || customAspectRatio !== undefined || request.resolution !== undefined
    || (request.width === undefined && request.height === undefined);
  const mode = {
    hasSourceImage: Boolean(primarySourceImage || request.referenceIds?.length),
    hasMask: Boolean(request.mask),
    maskMode: request.maskMode,
    hasStrength: request.strength !== undefined,
  };
  let effective: GenerationTaskRequest = {
    ...legacyRequest,
    ...(primarySourceImage ? { sourceImage: primarySourceImage } : {}),
    ...(normalizedSourceImages && normalizedSourceImages.length > 0 ? { sourceImages: normalizedSourceImages } : {}),
    width: request.width ?? 1024,
    height: request.height ?? 1024,
    quality: request.quality ?? (isCodexImageModel(request.model) ? 'auto' : 'standard'),
  };
  const tuning: { value?: Partial<GenerationTaskRequest> } = {};
  // Resolve model defaults and then apply the user's explicit output choices.
  const tuneForRatio = async (route: ResolvedImageProvider) => {
    const presets = await loadImageModelPresets(route.providerName);
    const configured = presets[route.model];
    const resolution = request.resolution ?? configured?.resolution;
    const choices = { resolution: request.resolution, quality: request.quality };
    const ratios = imageAspectRatios(route.providerName, route.model, presets);
    let selectedRatio = aspectRatio;
    if (!aspectRatio && !customAspectRatio && (request.width !== undefined || request.height !== undefined)) {
      selectedRatio = ratios.find(ratio => {
        const size = resolveUserImageModelPreset(route.providerName, route.model, ratio, undefined, presets, choices);
        return size.width === effective.width && size.height === effective.height;
      });
      if (!selectedRatio) throw new HttpError(400, '指定的宽高与所选清晰度的可用尺寸不匹配');
    }
    const effectiveAspectRatio = customAspectRatio ?? selectedRatio ?? ratios[0];
    const preset = resolveUserImageModelPreset(route.providerName, route.model, selectedRatio, customAspectRatio, presets, choices);
    const next = {
      ...preset,
      ...(effectiveAspectRatio ? { aspectRatio: effectiveAspectRatio } : {}),
      ...(resolution ? { resolution } : {}),
      ...(request.quality !== undefined || configured?.applyQuality ? { qualityOverride: true } : {}),
      ...(request.quality !== undefined || configured?.qualities?.length ? { qualityPassthrough: true } : {}),
      strength: mode.hasSourceImage && route.capabilities?.strength ? preset.strength : undefined,
      seed: undefined,
    };
    validateImageProviderMode(route, { ...mode, hasStrength: next.strength !== undefined });
    tuning.value = next;
  };
  const resolved: ResolvedImageProvider = await resolveImageProvider(request.provider, request.model, ratioMode && !request.chatTurnId ? undefined : mode, userId, execution);
  if (request.outputFormat === 'gif' && !isGifCapableImageModel(resolved.model)) {
    throw new HttpError(400, `模型 ${resolved.model} 不支持 GIF 动图输出（仅 gpt-image-2.6 系列支持）`);
  }
  if (request.chatTurnId) {
    // Gemini native multi-turn / Studio turns validate all 14 native ratios and 1K/2K/4K directly.
  } else if (ratioMode) {
    if (!tuning.value) await tuneForRatio(resolved);
    effective = { ...effective, ...tuning.value };
  } else {
    const presets = await loadImageModelPresets(resolved.providerName);
    validateLegacyImageOutputChoices(resolved.providerName, resolved.model, presets, {
      width: effective.width, height: effective.height, quality: request.quality,
    });
    const configured = presets[resolved.model];
    if (configured) effective = { ...effective, quality: request.quality ?? configured.quality, ...(configured.applyQuality ? { qualityOverride: true } : {}), ...(configured.qualities?.length ? { qualityPassthrough: true } : {}) };
  }

  if (request.maskMode === 'guided') {
    await validateGuidedMaskEditInput(request.sourceImage, request.mask);
  } else if (supportsCustomGptImageSize(resolved.model)
    && (resolved.providerName === 'openai' || resolved.providerName === 'aicat' || resolved.apiProtocol === 'openai-images')) {
    gptImageRequestSize({ model: resolved.model, width: effective.width, height: effective.height });
  }

  // A disconnected Redis or absent worker must not consume daily quota.
  await assertGenerationAvailable();

  // ─── 持久化任务记录 + 预占配额，然后入队 ─────────────────────────────────────
  const id = uuidv4();
  const storageDir = getUploadDirectory();
  const taskRequest: GenerationTaskRequest = {
    ...effective,
    requestedWidth: effective.width,
    requestedHeight: effective.height,
    action,
    provider: resolved.providerName,
    model: resolved.model,
    seed: resolveGenerationSeed(effective.seed),
  };

  try {
    await createQueuedGeneration({
      id,
      request: taskRequest,
      providerName: resolved.providerName,
      ipAddress,
      userId,
      storageDir,
      idempotencyKey,
      requestHash,
      action,
      schemaVersion: GENERATION_JOB_SCHEMA_VERSION,
      execution: 'server',
    });
  } catch (error) {
    if (idempotencyKey) {
      const existing = await findByIdempotencyKey(userId, idempotencyKey);
      if (existing) return reuse(existing);
    }
    throw error;
  }

  try {
    // A logical route with another binding gets one extra attempt for channel failover.
    if (taskRequest.logicalModel && (resolved.fallbackRoutes ?? 0) > 0) {
      await enqueueGenerationJob(id, GENERATION_JOB_SCHEMA_VERSION, generationQueue.GENERATION_JOB_ATTEMPTS + 1);
    } else {
      await enqueueGenerationJob(id, GENERATION_JOB_SCHEMA_VERSION);
    }
  } catch (error) {
    logger.error(`Unable to enqueue generation [${resolved.providerName}] id=${id}`, error);
    try {
      // An add timeout can mean Redis committed the command but lost its reply.
      // Do not race a worker that has already claimed this accepted job.
      // When the task was never started, release its idempotencyKey so the
      // client's immediate retry after this 503 creates a fresh queued task.
      await failGeneration(
        id,
        'Generation queue is unavailable; the task was not accepted',
        {},
        { onlyUnstarted: true, releaseIdempotencyKey: true },
      );
    } catch (persistenceError) {
      logger.error(`Failed to release the unaccepted generation [${id}]`, persistenceError);
    }
    throw new HttpError(503, 'Generation queue is temporarily unavailable; please retry');
  }

  logger.info(`Generation queued [${resolved.providerName}] id=${id} mode=${primarySourceImage || request.referenceIds?.length ? 'img2img' : 'txt2img'}`);
  return { id, imageUrl: '', duration: 0, pending: true };
}
