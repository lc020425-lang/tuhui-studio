import { publishGenerationState } from '../queue/generationEvents';
import { prepareGuidedMaskEdit, maskEditResultDataUrl } from './guidedMaskEdit';
import * as proxyFetch from './aiProviders/proxyFetch';
import { imageMaster } from './imageArtifacts';
import { readGeneratedImageBuffer } from './imageStorage';
import { randomInt, randomUUID } from 'crypto';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { HttpError } from '../utils/httpError';
import { decryptApiKey, decryptProxyUrl } from '../utils/apiKeyCrypto';
import { withDatabaseRetry } from '../utils/databaseRetry';
import {
  AIProvider,
  diagnosticsFromProviderError,
  GenerateOptions,
  ModelCapabilities,
  maskEditingSupported,
  ProviderGenerationError,
} from './aiProviders/types';
import {
  CustomOpenAICompatibleProvider,
  getProvider,
  isCustomProviderName,
  isSupportedProvider,
  normalizeCustomApiProtocol,
  normalizeProviderName,
  parseCustomModelCapabilities,
  resolveProviderApiKey,
} from './aiProviders';
import { isGptImageModel } from './aiProviders/customOpenAICompatible';
import { getImageStorage, getUploadDirectory, StoredImage } from './imageStorage';
import { readStoredImageMetadata } from './imagePostProcessor';
import { recordGenerationSuccess } from './usageStats';
import { localDayBounds } from './generationQuota';
import type { GenerationJobData } from '../queue/generationQueue';
import {
  finalImagePartIndex, GEMINI_STUDIO_HISTORY_BUDGET, loadImageChatBranch, modelTextFromParts, parseStoredReferences,
  readStoredImageBase64, saveImageChatImage, selectHistoryWindow, storedImageBytes, storedImageDimensions,
  toGeminiContents, toStoredModelParts, turnInlineImageUrls,
} from './imageChatHistory';
import { isLogicalProvider, normalizeLogicalSlug } from './logicalProvider';
import type { LogicalCandidate } from './modelRouting';
import { isPreWorkNetworkError } from '../utils/networkErrors';
import { composeImageReferenceBoard } from './imageReferenceBoard';
import { classifyImageFailure, unknownImageDispatch } from './imageFailurePolicy';
import { realtimeMonitorService } from '../modules/monitor/monitor.service';

/**
 * Fully resolved generation request. This is what the API stores in
 * GeneratedImage.jobPayload and what the worker replays on every attempt, so a
 * task survives API restarts, worker restarts and queue loss.
 */
import { loadTaskReferences } from './workspaceReferences';

export interface GenerationTaskRequest {
  referenceIds?: string[];
  action?: import('./generationQuota').GenerationAction;
  resolution?: '1k' | '2k' | '4k';
  qualityOverride?: boolean;
  qualityPassthrough?: boolean;
  prompt: string;
  negPrompt: string;
  provider: string;
  model: string;
  style: string;
  productCategory?: string;
  width: number;
  height: number;
  /** Semantic aspect ratio chosen at submission (standard or custom, e.g. '3:4', '21:9'). */
  aspectRatio?: string;
  /** Requested target pixel width persisted independently of output dimensions. */
  requestedWidth?: number;
  /** Requested target pixel height persisted independently of output dimensions. */
  requestedHeight?: number;
  quality: string;
  /** OpenAI Images / ChatGPT2API output format; also the mime hint when the upstream omits one. */
  outputFormat?: 'png' | 'jpeg' | 'webp' | 'gif';
  /** 0–100, only forwarded for jpeg/webp output. */
  outputCompression?: number;
  /** ChatGPT2API GIF frame count (1–120, only forwarded when outputFormat is 'gif'). */
  frameCount?: number;
  /** ChatGPT2API GIF frame duration in milliseconds (10–10000, only forwarded when outputFormat is 'gif'). */
  frameDurationMs?: number;
  /** OpenAI Images background mode: auto / opaque / transparent. */
  background?: import('./aiProviders/types').ImageBackground;
  /** OpenAI Images edit fidelity: low / high. */
  inputFidelity?: import('./aiProviders/types').ImageInputFidelity;
  /** OpenAI Images moderation strictness: auto / low. */
  moderation?: import('./aiProviders/types').ImageModeration;
  responseFormat?: 'b64_json' | 'url';
  /** Compress the archived output to strictly less than 5,000,000 bytes. */
  limitFileSize?: boolean;
  keepMaster?: boolean;
  /** Base64 data URI of the source image (img2img mode) */
  sourceImage?: string;
  /** Multiple reference image data URIs when user provides >1 reference image */
  sourceImages?: string[];
  /** PNG inpainting mask; transparent pixels are editable. */
  mask?: string;
  /** Guided edits use visual context and local compositing; omitted keeps native API semantics. */
  maskMode?: 'guided' | 'native';
  /** Transformation strength 0–1 (img2img only) */
  strength?: number;
  seed?: number;
  /** 连续改图: the ImageChatTurn this task generates; the worker replays its branch as Gemini history. */
  chatTurnId?: string;
  /** Gemini Studio native parameters persisted per turn. */
  geminiThinkingLevel?: import('./aiProviders/types').GeminiThinkingLevel;
  geminiIncludeThoughts?: boolean;
  geminiGoogleSearch?: boolean;
  geminiSystemInstruction?: string;
  /**
   * Agent 对话触发的生图。作用与 chatTurnId 类似：把结果标记为 kept，
   * 避免被废图清扫，同时让 worker 知道这条任务归属 Agent 会话。
   */
  agentTurnId?: string;
  /**
   * Logical model slug when the user picked a 推荐模型. provider/model then hold the
   * channel chosen at submission; the worker re-routes by priority and health.
   */
  logicalModel?: string;
}

export interface ResolvedImageProvider {
  providerName: string;
  model: string;
  provider: AIProvider;
  apiKey: string;
  baseUrl: string | null;
  proxyUrl: string | null;
  capabilities?: ModelCapabilities;
  apiProtocol?: string | null;
  /** Set when the route came from a logical model. */
  logicalModel?: string;
  /** Remaining routes after this one, in failover order. */
  fallbackRoutes?: number;
}

export interface ImageGenerationMode {
  hasSourceImage: boolean;
  hasMask: boolean;
  maskMode?: 'guided' | 'native';
  hasStrength: boolean;
}

/** Whether one channel model can serve the request shape; used to filter logical routes. */
export function routeSupportsImageMode(
  flags: ModelCapabilities,
  apiProtocol: string | null | undefined,
  mode: ImageGenerationMode,
  builtIn = false,
): boolean {
  if (!mode.hasSourceImage && !flags.textToImage) return false;
  if (mode.hasSourceImage && !flags.imageToImage) return false;
  if (mode.hasStrength && !flags.strength) return false;
  if (mode.hasMask && mode.maskMode !== 'guided' && !maskEditingSupported(flags, { protocol: apiProtocol, builtIn })) return false;
  return true;
}

/**
 * 选择首个可解析平台凭据与代理配置的逻辑路由。
 * Configuration problems on one channel fall through to the next; the last
 * configuration error is reported when no route is usable.
 */
export async function resolveLogicalImageRoute(
  slug: string,
  mode: ImageGenerationMode,
  userId?: string,
  execution: ImageExecutionTarget = 'auto',
  options: { validateMode?: boolean; accept?: (resolved: ResolvedImageProvider, candidate: LogicalCandidate) => Promise<void> | void } = {},
): Promise<ResolvedImageProvider & { candidate: LogicalCandidate }> {
  const normalized = normalizeLogicalSlug(slug);
  const { resolveLogicalCandidates } = await import('./modelRouting');
  const candidates = await resolveLogicalCandidates('image', normalized, (flags, candidate) => routeSupportsImageMode(flags, candidate.apiProtocol, mode, !isCustomProviderName(candidate.provider)));
  if (!candidates.length) {
    throw new HttpError(400, `模型 ${normalized || slug} 当前没有支持该请求的可用渠道，请联系管理员检查逻辑模型路由`);
  }
  let lastError: unknown;
  for (const [index, candidate] of candidates.entries()) {
    try {
      const resolved = await resolveImageProvider(
        candidate.provider,
        candidate.upstreamModel,
        options.validateMode === false ? undefined : mode,
        userId,
        execution,
      );
      await options.accept?.(resolved, candidate);
      return { ...resolved, logicalModel: normalized, fallbackRoutes: candidates.length - index - 1, candidate };
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      lastError = error;
    }
  }
  throw lastError instanceof HttpError
    ? new HttpError(lastError.statusCode, `模型 ${normalized} 的所有渠道均不可用：${lastError.message}`)
    : new HttpError(400, `模型 ${normalized} 当前没有可用渠道`);
}

export function resolveGenerationSeed(seed?: number): number {
  if (Number.isInteger(seed) && seed! >= 0 && seed! <= 2_147_483_647) return seed!;
  return randomInt(0, 2_147_483_648);
}

function configuredModels(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(model => typeof model === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

/** Validate capabilities against effective tuning, not hidden client overrides. */
export function validateImageProviderMode(
  resolved: Pick<ResolvedImageProvider, 'providerName' | 'model' | 'capabilities' | 'apiProtocol'>,
  mode: ImageGenerationMode,
): void {
  const { model, capabilities } = resolved;
  if (!mode.hasSourceImage && !capabilities?.textToImage) {
    throw new HttpError(400, `Model ${model} does not support text-to-image generation`);
  }
  if (mode.hasSourceImage && !capabilities?.imageToImage) {
    throw new HttpError(400, `Model ${model} does not support image editing`);
  }
  if (mode.hasStrength && !capabilities?.strength) {
    throw new HttpError(400, `Model ${model} does not support strength`);
  }
  if (mode.hasMask && mode.maskMode !== 'guided' && !maskEditingSupported(capabilities, { protocol: resolved.apiProtocol, builtIn: !isCustomProviderName(resolved.providerName) })) {
    throw new HttpError(400, '当前模型不支持蒙版编辑，请选择支持蒙版的模型');
  }
}

/** Image generation always executes on the server; auto remains a compatibility alias. */
export type ImageExecutionTarget = 'auto' | 'server';

/**
 * Resolves credentials and capabilities for submission or worker execution.
 * Omit mode only when submission still needs to select effective preset tuning;
 * that caller must validateImageProviderMode before persisting a task.
 * Workers re-resolve credentials/capabilities, never preset defaults.
 */
export async function resolveImageProvider(
  providerName: string,
  requestedModel: string,
  mode?: ImageGenerationMode,
  userId?: string,
  execution: ImageExecutionTarget = 'auto',
): Promise<ResolvedImageProvider> {
  if (isLogicalProvider(providerName)) {
    const { candidate: _candidate, logicalModel: _legacyLogicalModel, ...route } = await resolveLogicalImageRoute(
      requestedModel,
      mode ?? { hasSourceImage: false, hasMask: false, hasStrength: false },
      userId,
      execution,
      { validateMode: Boolean(mode) },
    );
    return route;
  }
  const normalized = normalizeProviderName(providerName);
  if (!isSupportedProvider(normalized) && !isCustomProviderName(normalized)) {
    throw new HttpError(400, 'Unsupported AI provider');
  }

  const config = await withDatabaseRetry('Load image provider configuration', () => (
    prisma.apiConfig.findUnique({ where: { provider: normalized } })
  ));
  if (!config?.isActive) throw new HttpError(400, `Provider ${normalized} is not configured or enabled`);

  const models = configuredModels(config.models);
  const configuredModel = models.find(model => model.toLowerCase() === requestedModel.toLowerCase());
  if (!configuredModel) {
    throw new HttpError(400, `Model ${requestedModel} is not enabled for ${normalized}`);
  }

  const provider = isCustomProviderName(normalized)
    ? new CustomOpenAICompatibleProvider(
      parseCustomModelCapabilities(config.capabilities),
      normalizeCustomApiProtocol(config.apiProtocol),
    )
    : getProvider(normalized);
  const capabilities = provider.getModelCapabilities(configuredModel) || undefined;
  if (mode) validateImageProviderMode({ providerName: normalized, model: configuredModel, capabilities, apiProtocol: config.apiProtocol }, mode);

  const apiKey = resolveProviderApiKey(normalized, decryptApiKey(config.apiKey, normalized));
  if (!apiKey) throw new HttpError(400, `模型通道 ${normalized} 未配置 API Key，请联系管理员在模型通道中配置平台 Key`);
  const proxyUrl = decryptProxyUrl(config.proxyUrl || '', normalized) || null;
  const globalProxyUrl = 'getGlobalOutboundProxyUrl' in proxyFetch && typeof proxyFetch.getGlobalOutboundProxyUrl === 'function'
    ? proxyFetch.getGlobalOutboundProxyUrl()
    : null;
  if (normalized === 'gemini' && !proxyUrl && !globalProxyUrl) {
    throw new HttpError(400, 'Gemini requires an HTTP proxy configuration');
  }

  return { providerName: normalized, model: configuredModel, provider, apiKey, baseUrl: config.baseUrl, proxyUrl, capabilities, apiProtocol: config.apiProtocol };
}

interface StoredGenerationRecord {
  id: string;
  status: string;
  userId: string | null;
  provider: string;
  model: string;
  prompt: string;
  negPrompt: string;
  style: string;
  width: number;
  height: number;
  quality: string;
  storageDir: string;
  jobPayload: string;
}

/** Rebuilds the task request from the durable payload, with a column fallback for rows created before the queue existed. */
export function taskRequestFromRecord(record: StoredGenerationRecord): GenerationTaskRequest {
  let payload: Partial<GenerationTaskRequest> = {};
  try {
    const parsed: unknown = JSON.parse(record.jobPayload || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Partial<GenerationTaskRequest>;
  } catch {
    logger.warn(`Generation ${record.id} has an unreadable job payload; falling back to record columns`);
  }

  return {
    prompt: payload.prompt ?? record.prompt,
    negPrompt: payload.negPrompt ?? record.negPrompt,
    provider: payload.provider ?? record.provider,
    model: payload.model ?? record.model,
    style: payload.style ?? record.style ?? 'default',
    productCategory: payload.productCategory,
    width: payload.width ?? record.width,
    height: payload.height ?? record.height,
    ...(typeof payload.aspectRatio === 'string' && payload.aspectRatio.trim() ? { aspectRatio: payload.aspectRatio.trim() } : {}),
    ...(typeof payload.requestedWidth === 'number' && Number.isInteger(payload.requestedWidth) && payload.requestedWidth > 0 ? { requestedWidth: payload.requestedWidth } : {}),
    ...(typeof payload.requestedHeight === 'number' && Number.isInteger(payload.requestedHeight) && payload.requestedHeight > 0 ? { requestedHeight: payload.requestedHeight } : {}),
    quality: payload.quality ?? record.quality,
    ...(payload.resolution && ['1k', '2k', '4k'].includes(payload.resolution) ? { resolution: payload.resolution } : {}),
    ...(payload.qualityOverride === true ? { qualityOverride: true } : {}),
    ...(payload.qualityPassthrough === true ? { qualityPassthrough: true } : {}),
    ...(payload.outputFormat && ['png', 'jpeg', 'webp', 'gif'].includes(payload.outputFormat) ? { outputFormat: payload.outputFormat } : {}),
    ...(typeof payload.outputCompression === 'number' ? { outputCompression: payload.outputCompression } : {}),
    ...(typeof payload.frameCount === 'number' && Number.isInteger(payload.frameCount) && payload.frameCount >= 1 && payload.frameCount <= 120
      ? { frameCount: payload.frameCount } : {}),
    ...(typeof payload.frameDurationMs === 'number' && Number.isInteger(payload.frameDurationMs) && payload.frameDurationMs >= 10 && payload.frameDurationMs <= 10_000
      ? { frameDurationMs: payload.frameDurationMs } : {}),
    ...(payload.background && ['auto', 'opaque', 'transparent'].includes(payload.background) ? { background: payload.background } : {}),
    ...(payload.inputFidelity && ['low', 'high'].includes(payload.inputFidelity) ? { inputFidelity: payload.inputFidelity } : {}),
    ...(payload.moderation && ['auto', 'low'].includes(payload.moderation) ? { moderation: payload.moderation } : {}),
    ...(payload.responseFormat ? { responseFormat: payload.responseFormat } : {}),
    referenceIds: payload.referenceIds,
    action: payload.action,
    sourceImage: payload.sourceImage,
    ...(Array.isArray(payload.sourceImages) && payload.sourceImages.length > 0 ? { sourceImages: payload.sourceImages } : {}),
    mask: payload.mask,
    maskMode: payload.maskMode,
    strength: payload.strength,
    seed: payload.seed,
    ...(payload.keepMaster === true ? { keepMaster: true } : {}),
    ...(payload.limitFileSize === true ? { limitFileSize: true } : {}),
    ...(typeof payload.chatTurnId === 'string' && payload.chatTurnId ? { chatTurnId: payload.chatTurnId } : {}),
    ...(payload.geminiThinkingLevel && ['minimal', 'low', 'medium', 'high'].includes(payload.geminiThinkingLevel)
      ? { geminiThinkingLevel: payload.geminiThinkingLevel } : {}),
    ...(typeof payload.geminiIncludeThoughts === 'boolean' ? { geminiIncludeThoughts: payload.geminiIncludeThoughts } : {}),
    ...(payload.geminiGoogleSearch === true ? { geminiGoogleSearch: true } : {}),
    ...(typeof payload.geminiSystemInstruction === 'string' && payload.geminiSystemInstruction.trim()
      ? { geminiSystemInstruction: payload.geminiSystemInstruction.trim() } : {}),
    ...(typeof payload.agentTurnId === 'string' && payload.agentTurnId ? { agentTurnId: payload.agentTurnId } : {}),
  };
}

function storedGenerationOptions(request: GenerationTaskRequest, jobId: string): GenerateOptions {
  return {
    prompt: request.prompt,
    negPrompt: request.negPrompt,
    model: request.model,
    style: request.style,
    width: request.width,
    height: request.height,
    ...(request.aspectRatio ? { aspectRatio: request.aspectRatio } : {}),
    quality: request.quality,
    ...(request.resolution ? { resolution: request.resolution, imageSize: request.resolution.toUpperCase() as '1K' | '2K' | '4K' } : {}),
    ...(request.qualityOverride ? { qualityOverride: true } : {}),
    ...(request.qualityPassthrough ? { qualityPassthrough: true } : {}),
    ...(request.outputFormat ? { outputFormat: request.outputFormat } : {}),
    ...(typeof request.outputCompression === 'number' ? { outputCompression: request.outputCompression } : {}),
    ...(typeof request.frameCount === 'number' ? { frameCount: request.frameCount } : {}),
    ...(typeof request.frameDurationMs === 'number' ? { frameDurationMs: request.frameDurationMs } : {}),
    ...(request.background ? { background: request.background } : {}),
    ...(request.inputFidelity ? { inputFidelity: request.inputFidelity } : {}),
    ...(request.moderation ? { moderation: request.moderation } : {}),
    ...(request.responseFormat ? { responseFormat: request.responseFormat } : {}),
    sourceImage: request.sourceImage,
    ...(request.sourceImages?.length ? { sourceImages: request.sourceImages } : {}),
    mask: request.mask,
    strength: request.strength,
    seed: request.seed,
    ...(request.geminiThinkingLevel ? { geminiThinkingLevel: request.geminiThinkingLevel } : {}),
    ...(typeof request.geminiIncludeThoughts === 'boolean' ? { geminiIncludeThoughts: request.geminiIncludeThoughts } : {}),
    ...(request.geminiGoogleSearch === true ? { geminiGoogleSearch: true } : {}),
    ...(request.geminiSystemInstruction ? { geminiSystemInstruction: request.geminiSystemInstruction } : {}),
    jobId,
  };
}

/**
 * Executes one worker attempt for a queued task. Throws on failure so BullMQ can
 * apply its retry/backoff policy; the worker marks the task failed once attempts
 * are exhausted (see generationWorker.persistFinalFailure).
 */

type GenerationPhase = 'request' | 'generate' | 'download';

export interface GenerationProgressRecord {
  phase?: GenerationPhase;
  attempt?: number;
  phaseStartedAt?: number;
  timings?: Partial<Record<GenerationPhase, number>>;
}

export function generationProgressFromDiagnostics(value: string | null | undefined): GenerationProgressRecord {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const diagnostics = parsed as Record<string, unknown>;
    const progress: GenerationProgressRecord = {};
    if (diagnostics.phase === 'request' || diagnostics.phase === 'generate' || diagnostics.phase === 'download') {
      progress.phase = diagnostics.phase;
    }
    if (typeof diagnostics.attempt === 'number' && Number.isInteger(diagnostics.attempt) && diagnostics.attempt > 0) {
      progress.attempt = diagnostics.attempt;
    }
    if (typeof diagnostics.phaseStartedAt === 'number' && Number.isFinite(diagnostics.phaseStartedAt) && diagnostics.phaseStartedAt > 0) {
      progress.phaseStartedAt = diagnostics.phaseStartedAt;
    }
    const timings = diagnostics.timings;
    if (timings && typeof timings === 'object' && !Array.isArray(timings)) {
      const source = timings as Record<string, unknown>;
      const recorded: Partial<Record<GenerationPhase, number>> = {};
      for (const key of ['request', 'generate', 'download'] as const) {
        const ms = source[key];
        if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) recorded[key] = Math.round(ms);
      }
      if (Object.keys(recorded).length) progress.timings = recorded;
    }
    return progress;
  } catch {
    return {};
  }
}

function generationPhaseClock(id: string, attempt: number) {
  const timings: Partial<Record<GenerationPhase, number>> = {};
  let phase: GenerationPhase = 'request';
  let startedAt = Date.now();
  let closed = false;
  let chain = Promise.resolve();

  const snapshot = (): GenerationProgressRecord => ({
    phase,
    attempt,
    phaseStartedAt: startedAt,
    timings: { ...timings },
  });
  const write = () => {
    const persisted = snapshot();
    const body = JSON.stringify(persisted);
    chain = chain.then(() => prisma.generatedImage.updateMany({
      where: { id, status: { in: ['pending', 'running'] }, attempts: attempt },
      data: { diagnostics: body, phase: persisted.phase },
    })).then(() => undefined).catch(error => {
      logger.warn(`Failed to record generation phase ${phase} for ${id}: ${error instanceof Error ? error.message : error}`);
    });
    return chain;
  };

  void write();
  return {
    // ponytail: same-phase enter is a no-op so provider HTTP retries do not restart the clock.
    enter(next: GenerationPhase) {
      if (closed || phase === next) return;
      const now = Date.now();
      timings[phase] = now - startedAt;
      phase = next;
      startedAt = now;
      void write();
    },
    async finish() {
      if (!closed) {
        closed = true;
        timings[phase] = Date.now() - startedAt;
        await write();
      }
      return snapshot();
    },
  };
}

export async function runGenerationAttempt(data: GenerationJobData, signal?: AbortSignal): Promise<void> {
  const assertOwned = () => {
    if (signal?.aborted) throw new Error('Generation attempt lost its worker lock or was stopped');
  };
  assertOwned();
  const record = await withDatabaseRetry('Load queued generation', () => (
    prisma.generatedImage.findUnique({
      where: { id: data.generationId },
      select: {
        id: true, status: true, userId: true, provider: true, model: true, prompt: true,
        negPrompt: true, style: true, width: true, height: true, quality: true,
        storageDir: true, jobPayload: true, attempts: true, execution: true, providerDispatchStarted: true,
      },
    })
  ));
  if (!record) {
    logger.warn(`Generation ${data.generationId} no longer exists; dropping queued job`);
    return;
  }
  if (record.execution && record.execution !== 'server') return;
  if (!['pending', 'running'].includes(record.status)) {
    logger.info(`Generation ${record.id} is already ${record.status}; dropping queued job`);
    return;
  }
  if (record.providerDispatchStarted) {
    throw new ProviderGenerationError(unknownImageDispatch.message, unknownImageDispatch.diagnostics);
  }

  const request = taskRequestFromRecord(record);
  if (request.referenceIds?.length) {
    const images = await loadTaskReferences(record.id, record.userId, request.referenceIds);
    request.sourceImage = images[0];
    if (images.length > 1) request.sourceImages = images;
  }
  const mode: ImageGenerationMode = {
    hasSourceImage: Boolean(request.sourceImage),
    hasMask: Boolean(request.mask),
    maskMode: request.maskMode,
    hasStrength: request.strength !== undefined,
  };
  // A logical task re-routes on every attempt so a channel that just failed
  // (and is now cooling) is skipped in favour of the next binding.
  const resolved: ResolvedImageProvider = request.logicalModel && !request.chatTurnId
    ? await resolveLogicalImageRoute(request.logicalModel, mode, record.userId ?? undefined, 'server')
    : await resolveImageProvider(request.provider, request.model, mode, record.userId ?? undefined, 'server');
  const rerouted = Boolean(resolved.logicalModel)
    && (resolved.providerName !== record.provider || resolved.model !== record.model);

  const claimed = await withDatabaseRetry('Mark generation running', () => (
    prisma.generatedImage.updateMany({
      where: {
        id: record.id,
        providerDispatchStarted: false,
        status: { in: ['pending', 'running'] },
        ...(typeof record.attempts === 'number' ? { attempts: record.attempts } : {}),
      },
      data: {
        status: 'running',
        attempts: { increment: 1 },
        // Keep the gallery, usage stats and failure accounting on the channel that actually ran.
        ...(rerouted ? { provider: resolved.providerName, model: resolved.model } : {}),
      },
    })
  ));
  if (!claimed.count) {
    logger.warn(`Generation ${record.id} was claimed by another worker; dropping duplicate job`);
    return;
  }

  await publishGenerationState(record.id, 'running', request.agentTurnId);
  const storage = getImageStorage(record.storageDir?.trim() || getUploadDirectory());
  const today = localDayBounds().date;
  let stored: StoredImage | undefined;
  const currentAttempt = (record.attempts ?? 0) + 1;
  const clock = generationPhaseClock(record.id, currentAttempt);
  realtimeMonitorService.recordStart({
    id: record.id,
    provider: resolved.providerName,
    model: resolved.model,
    attempt: currentAttempt,
  });
  // Local files belong to the attempt. Upstream request keys belong to the task.
  const attemptId = `${record.id}-${randomUUID()}`;
  const extraImages: string[] = [];
  let studyReferenceUrl: string | null = null;
  let dispatchStarted = false;
  let providerCallFailed = false;

  try {
    let chatOptions: Partial<GenerateOptions> = {};
    let chatSessionId: string | undefined;
    if (request.chatTurnId) {
      if (resolved.providerName !== 'gemini' && resolved.apiProtocol !== 'gemini') {
        throw new HttpError(400, '连续改图需要 Gemini 原生协议的图片模型');
      }
      const turn = await prisma.imageChatTurn.findFirst({
        where: { id: request.chatTurnId, generationId: record.id, session: { userId: record.userId! } },
      });
      if (!turn || !['pending', 'running'].includes(turn.status)) throw new HttpError(409, '连续改图轮次已结束或已删除');
      chatSessionId = turn.sessionId;
      await prisma.imageChatTurn.updateMany({
        where: { id: turn.id, generationId: record.id, status: { in: ['pending', 'running'] } },
        data: { status: 'running', error: '' },
      });
      const currentText = request.negPrompt?.trim()
        ? `${turn.userText}\nAvoid these elements: ${request.negPrompt.trim()}`
        : turn.userText;
      const current = { userText: currentText, referenceImages: parseStoredReferences(turn.referenceImages) };
      const branch = await loadImageChatBranch(turn.sessionId, turn.parentTurnId);
      const urls = [...new Set([...branch.flatMap(turnInlineImageUrls), ...turnInlineImageUrls(current)])];
      const sizes = new Map(await Promise.all(urls.map(async url => [url, await storedImageBytes(url)] as const)));
      const window = selectHistoryWindow(
        branch,
        current,
        url => sizes.get(url)!,
        request.action === 'gemini-studio' ? GEMINI_STUDIO_HISTORY_BUDGET : undefined,
      );
      const selectedUrls = [...new Set([...window.flatMap(turnInlineImageUrls), ...turnInlineImageUrls(current)])];
      const images = new Map(await Promise.all(selectedUrls.map(async url => [url, await readStoredImageBase64(url)] as const)));
      const contents = toGeminiContents(window, current, url => images.get(url)!);
      const maxSerializedBytes = request.action === 'gemini-studio' ? 48 * 1024 * 1024 : 20 * 1024 * 1024;
      if (Buffer.byteLength(JSON.stringify(contents)) > maxSerializedBytes) {
        throw new HttpError(413, '这一轮的历史图片过大，请改用 1K/2K 或减少参考图后重试');
      }
      chatOptions = {
        geminiContents: contents,
        imageSize: turn.imageSize as GenerateOptions['imageSize'],
        aspectRatio: turn.aspectRatio,
        ...(request.geminiThinkingLevel ? { geminiThinkingLevel: request.geminiThinkingLevel } : {}),
        ...(typeof request.geminiIncludeThoughts === 'boolean' ? { geminiIncludeThoughts: request.geminiIncludeThoughts } : {}),
        ...(request.geminiGoogleSearch === true ? { geminiGoogleSearch: true } : {}),
        ...(request.geminiSystemInstruction ? { geminiSystemInstruction: request.geminiSystemInstruction } : {}),
      };
    }
    // Let a provider mark generate at fetch start. If it never does, leave 上游请求 only for this turn.
    const baseOptions = { ...storedGenerationOptions(request, record.id), ...chatOptions, model: resolved.model };
    const supportsNativeMultiReference =
      isCustomProviderName(resolved.providerName)
      || resolved.providerName === 'gemini'
      || (resolved.providerName === 'openai' && isGptImageModel(resolved.model));
    if (
      baseOptions.sourceImages
      && baseOptions.sourceImages.length > 1
      && !supportsNativeMultiReference
      && !request.mask
    ) {
      baseOptions.sourceImage = await composeImageReferenceBoard(baseOptions.sourceImages);
      baseOptions.sourceImages = undefined;
    }
    const guidedEdit = request.maskMode === 'guided'
      ? await prepareGuidedMaskEdit(baseOptions)
      : undefined;
    assertOwned();
    // Record the send boundary before any outbound call. A new worker may claim
    // this task only after an explicit, retry-safe rejection clears the marker.
    const dispatch = await withDatabaseRetry('Mark provider dispatch started', () => (
      prisma.generatedImage.updateMany({
        where: { id: record.id, status: 'running', attempts: currentAttempt, providerDispatchStarted: false },
        data: { providerDispatchStarted: true },
      })
    ));
    if (!dispatch.count) {
      await clock.finish();
      logger.warn(`Generation ${record.id} lost its claim before provider dispatch`);
      return;
    }
    dispatchStarted = true;
    assertOwned();
    let reported = false;
    const generation = Promise.resolve().then(() => resolved.provider.generate(
      {
        ...(guidedEdit?.options ?? baseOptions),
        signal,
        onPhase: phase => {
          reported = true;
          clock.enter(phase);
          realtimeMonitorService.recordPhase(record.id, phase);
        },
      },
      { apiKey: resolved.apiKey, baseUrl: resolved.baseUrl, proxyUrl: resolved.proxyUrl },
    ));
    await Promise.resolve();
    if (!reported) {
      clock.enter('generate');
      realtimeMonitorService.recordPhase(record.id, 'generate');
    }
    let result = await generation.catch(error => {
      providerCallFailed = true;
      throw error;
    });

    assertOwned();
    const currentRecord = await prisma.generatedImage.findUnique({
      where: { id: record.id },
      select: { status: true },
    });
    if (!currentRecord || !['pending', 'running'].includes(currentRecord.status)) {
      const discardedProgress = await clock.finish().catch(() => undefined);
      realtimeMonitorService.recordFinish({
        id: record.id,
        provider: resolved.providerName,
        model: resolved.model,
        status: 'failed',
        durationMs: result.duration,
        timings: discardedProgress?.timings,
        failureCode: 'discarded_late_result',
      });
      logger.warn(`Discarding late generation result [${resolved.providerName}] id=${record.id} status=${currentRecord?.status || 'missing'}`);
      return;
    }

    clock.enter('download');
    realtimeMonitorService.recordPhase(record.id, 'download');
    if (guidedEdit) {
      const generated = await readGeneratedImageBuffer(
        result.imageUrl,
        resolved.proxyUrl ? { proxyUrl: resolved.proxyUrl } : undefined,
      );
      assertOwned();
      result = { ...result, imageUrl: maskEditResultDataUrl(await guidedEdit.compose(generated)), mimeType: 'image/png' };
      assertOwned();
    }
    let upscaleEnabled = true;
    try {
      const upscaleCfg = await prisma.siteConfig?.findUnique?.({
        where: { key: 'image_upscale_enabled' },
        select: { value: true },
      });
      if (upscaleCfg?.value === 'false') {
        upscaleEnabled = false;
      }
    } catch {
      /* keep default upscaleEnabled = true */
    }
    stored = await storage.save(attemptId, result, guidedEdit
      ? {
          width: guidedEdit.width,
          height: guidedEdit.height,
          preserveOriginal: true,
          ...(resolved.proxyUrl ? { proxyUrl: resolved.proxyUrl } : {}),
        }
      : {
          width: request.width,
          height: request.height,
          ...(request.resolution === '4k' ? { resolution: '4k' as const } : {}),
          upscale: upscaleEnabled,
          ...(request.outputFormat ? { outputFormat: request.outputFormat } : {}),
          ...(typeof request.outputCompression === 'number' ? { outputCompression: request.outputCompression } : {}),
          ...(request.keepMaster && !request.chatTurnId && !request.mask && request.outputFormat !== 'gif' ? { keepMaster: true } : {}),
          ...(request.limitFileSize ? { limitFileSize: true } : {}),
          ...(request.chatTurnId || request.mask ? { preserveOriginal: true } : {}),
          ...(resolved.proxyUrl ? { proxyUrl: resolved.proxyUrl } : {}),
        });
    const storedMeta = readStoredImageMetadata(stored);
    let modelParts: string | undefined;
    let actualDimensions: { width: number; height: number } | null = null;
    if (chatSessionId) {
      const parts = result.modelParts ?? [];
      const finalIndex = finalImagePartIndex(parts);
      if (finalIndex < 0) throw new Error('Gemini 未返回可供下一轮继续的图片历史');
      modelParts = JSON.stringify(await toStoredModelParts(parts, async (image, index) => {
        if (index === finalIndex) return stored!.imageUrl;
        const url = await saveImageChatImage(chatSessionId!, image.mimeType, Buffer.from(image.data, 'base64'), record.storageDir || getUploadDirectory());
        extraImages.push(url);
        return url;
      }));
      actualDimensions = await storedImageDimensions(stored!.imageUrl);
    }
    assertOwned();
    studyReferenceUrl = request.sourceImage
      ? await storage.saveStudyReference(record.id, request.sourceImage)
      : null;
    assertOwned();
    const progress = await clock.finish();
    const geminiStudioMeta = chatSessionId ? {
      ...(request.geminiThinkingLevel ? { thinkingLevel: request.geminiThinkingLevel } : {}),
      ...(typeof request.geminiIncludeThoughts === 'boolean' ? { includeThoughts: request.geminiIncludeThoughts } : {}),
      ...(request.geminiGoogleSearch === true ? { googleSearch: true } : {}),
      ...(request.geminiSystemInstruction ? { systemInstruction: request.geminiSystemInstruction } : {}),
      ...(request.negPrompt ? { negativePrompt: request.negPrompt } : {}),
      ...(request.seed !== undefined ? { seed: request.seed } : {}),
      ...(result.grounding ? { grounding: result.grounding } : {}),
      ...(result.usage ? { usage: result.usage } : {}),
      ...(actualDimensions ? { outputWidth: actualDimensions.width, outputHeight: actualDimensions.height } : {}),
    } : undefined;
    const requestedWidth = guidedEdit ? guidedEdit.width : (request.requestedWidth ?? request.width);
    const requestedHeight = guidedEdit ? guidedEdit.height : (request.requestedHeight ?? request.height);
    const requestedAspectRatio = guidedEdit ? null : (chatOptions.aspectRatio ?? request.aspectRatio ?? null);
    const requestDiagnostics = {
      requested_width: requestedWidth,
      requested_height: requestedHeight,
      requested_aspect_ratio: requestedAspectRatio,
    };
    const storedDiagnostics = storedMeta
      ? {
          original_width: storedMeta.originalWidth,
          original_height: storedMeta.originalHeight,
          output_width: storedMeta.outputWidth,
          output_height: storedMeta.outputHeight,
          upscaled: storedMeta.upscaled,
          cropped: storedMeta.cropped,
          padded: storedMeta.padded,
          ...(storedMeta.outputFormat ? { output_format: storedMeta.outputFormat } : {}),
        }
      : {};

    await withDatabaseRetry('Persist completed generation', () => (
      prisma.$transaction(async tx => {
        assertOwned();
        const changed = await tx.generatedImage.updateMany({
          where: {
            id: record.id,
            status: 'running',
            ...(typeof record.attempts === 'number' ? { attempts: currentAttempt } : {}),
          },
          data: {
            status: 'completed',
            providerDispatchStarted: false,
            imageUrl: stored!.imageUrl,
            thumbnailUrl: stored!.thumbnailUrl,
            duration: result.duration,
            ...(guidedEdit
              ? { width: guidedEdit.width, height: guidedEdit.height }
              : actualDimensions
                ? { width: actualDimensions.width, height: actualDimensions.height }
                : storedMeta?.outputWidth && storedMeta?.outputHeight
                  ? { width: storedMeta.outputWidth, height: storedMeta.outputHeight }
                  : {}),
            diagnostics: JSON.stringify({
              ...(result.diagnostics || {}),
              ...progress,
              ...requestDiagnostics,
              ...storedDiagnostics,
              ...(actualDimensions ? { output_width: actualDimensions.width, output_height: actualDimensions.height } : {}),
            }),
            completedAt: new Date(),
            // Drop the original payload, but keep a small learning record. The source image itself is no longer replayable.
            jobPayload: JSON.stringify({
              action: request.action,
              agentTurnId: request.agentTurnId,
              ...(geminiStudioMeta ? { geminiStudio: geminiStudioMeta } : {}),
              study: {
                prompt: request.prompt,
                negPrompt: request.negPrompt || '',
                provider: resolved.providerName,
                model: resolved.model,
                mode: request.sourceImage ? 'img2img' : 'txt2img',
                referenceUrl: studyReferenceUrl || '',
                referenceRetained: Boolean(studyReferenceUrl),
              },
            }),
            ...(request.chatTurnId || request.agentTurnId ? { lifecycle: 'kept', keptAt: new Date() } : {}),
          },
        });
        if (!changed.count) throw new Error('Generation ended before its result could be saved');
        if (request.chatTurnId) {
          const turn = await tx.imageChatTurn.updateMany({
            where: { id: request.chatTurnId, generationId: record.id, status: { in: ['pending', 'running'] } },
            data: { status: 'completed', modelParts, modelText: modelTextFromParts(result.modelParts!), error: '', completedAt: new Date() },
          });
          if (!turn.count) throw new Error('Image chat turn ended before its result could be saved');
          await tx.imageChatSession.updateMany({ where: { id: chatSessionId }, data: { updatedAt: new Date() } });
        }
        await recordGenerationSuccess(tx, today, resolved.providerName, result.duration);
      })
    ), {
      onRetry: ({ attempt, maxAttempts, delayMs }) => {
        logger.warn(`Completion persistence was busy; retrying in ${delayMs}ms (${attempt}/${maxAttempts})`);
      },
    });

    await publishGenerationState(record.id, 'completed', request.agentTurnId);
    realtimeMonitorService.recordFinish({
      id: record.id,
      provider: resolved.providerName,
      model: resolved.model,
      status: 'completed',
      durationMs: result.duration,
      timings: progress.timings,
    });
    const timingText = (['request', 'generate', 'download'] as const).map(key => `${key}=${progress.timings?.[key] ?? '-'}`).join(',');
    const requestedText = ` req=${requestedWidth}x${requestedHeight}${requestedAspectRatio ? `(${requestedAspectRatio})` : ''}`;
    const dimensionText = storedMeta?.outputWidth && storedMeta?.outputHeight
      ? `${requestedText} size=${storedMeta.originalWidth ?? '?'}x${storedMeta.originalHeight ?? '?'}->${storedMeta.outputWidth}x${storedMeta.outputHeight} upscaled=${storedMeta.upscaled} cropped=${storedMeta.cropped} padded=${storedMeta.padded}${storedMeta.outputFormat ? ` format=${storedMeta.outputFormat}` : ''}`
      : requestedText;
    logger.info(`Generation completed [${resolved.providerName}] id=${record.id} duration=${result.duration}ms ${timingText}${dimensionText}`);
    if (resolved.logicalModel) {
      const { recordChannelSuccess } = await import('./modelRouting');
      await recordChannelSuccess(resolved.providerName, resolved.model);
    }
  } catch (error) {
    const failedProgress = await clock.finish().catch(() => undefined);
    const failover = providerCallFailed && resolved.logicalModel
      ? await logicalRouteFailure(error, resolved, signal)
      : undefined;
    const failure = dispatchStarted && signal?.aborted
      ? new ProviderGenerationError(unknownImageDispatch.message, unknownImageDispatch.diagnostics)
      : failover ?? paidAttemptFailure(error, signal);
    const failureDiag = diagnosticsFromProviderError(failure);
    if (providerCallFailed && !signal?.aborted && failureDiag.retryable === true) {
      await withDatabaseRetry('Reset provider dispatch marker after retryable rejection', () => (
        prisma.generatedImage.updateMany({
          where: { id: record.id, status: 'running', attempts: currentAttempt, providerDispatchStarted: true },
          data: { providerDispatchStarted: false },
        })
      ));
    }
    realtimeMonitorService.recordFinish({
      id: record.id,
      provider: resolved.providerName,
      model: resolved.model,
      status: 'failed',
      durationMs: Object.values(failedProgress?.timings || {}).reduce((sum, v) => sum + (v || 0), 0),
      timings: failedProgress?.timings,
      failureCode: failureDiag.failure_code || failureDiag.error_type || null,
    });
    if (stored) {
      // A transaction can commit and then lose its acknowledgement. Never delete
      // a committed result (or delete anything when DB ownership is uncertain).
      const persisted = await prisma.generatedImage.findUnique({
        where: { id: record.id }, select: { imageUrl: true, thumbnailUrl: true },
      }).catch(() => undefined);
      if (persisted === undefined) throw failure;
      const referenced = new Set([persisted?.imageUrl, persisted?.thumbnailUrl]);
      const master = imageMaster(stored.imageUrl, record.id);
      const removal = await storage.remove([
        ...(master && !referenced.has(stored.imageUrl) ? ['/uploads/' + master.name] : []),
        ...[stored.imageUrl, stored.thumbnailUrl].filter(url => !referenced.has(url)),
        ...(persisted?.imageUrl === stored.imageUrl ? [] : extraImages),
        ...(persisted?.imageUrl === stored.imageUrl || !studyReferenceUrl ? [] : [studyReferenceUrl]),
      ]);
      if (removal.failedPaths.length > 0) {
        logger.warn(`Failed to clean up ${removal.failedPaths.length} generated file(s) for ${record.id}`);
      }
    }
    throw failure;
  }
}

/**
 * Once the provider was called the upstream may already have produced and billed an
 * image, so the queue may only send it again when the provider marked the error safe.
 */
function paidAttemptFailure(error: unknown, signal?: AbortSignal): unknown {
  if (signal?.aborted || error instanceof HttpError) return error;
  const diagnostics = diagnosticsFromProviderError(error);
  if (diagnostics.retryable === true) return error;
  const message = error instanceof Error && error.message ? error.message : 'Generation failed';
  const classified = classifyImageFailure(error, { ...diagnostics, retryable: false });
  return new ProviderGenerationError(message, {
    ...classified.diagnostics,
    retryable: false,
  });
}

/**
 * Logical routes: record channel health, and when the upstream rejected the request
 * before doing billable work while another binding remains, turn the failure into a
 * retryable one so the next queue attempt is routed to that binding.
 */
async function logicalRouteFailure(
  error: unknown,
  resolved: ResolvedImageProvider,
  signal?: AbortSignal,
): Promise<unknown | undefined> {
  if (signal?.aborted || error instanceof HttpError) return undefined;
  const { isChannelHealthSignal, isFailoverEligible, recordChannelFailure } = await import('./modelRouting');
  const diagnostics = diagnosticsFromProviderError(error);
  const preWork = isPreWorkNetworkError(error);
  const message = error instanceof Error && error.message ? error.message : 'Generation failed';
  if (preWork || isChannelHealthSignal(diagnostics)) {
    await recordChannelFailure(resolved.providerName, resolved.model, message);
  }
  if ((preWork || isFailoverEligible(diagnostics)) && (resolved.fallbackRoutes ?? 0) > 0) {
    logger.warn(`Logical route ${resolved.logicalModel} failed on ${resolved.providerName}/${resolved.model}; the retry will use the next channel`);
    return new ProviderGenerationError(message, {
      ...diagnostics,
      error_type: diagnostics.error_type || 'channel_failover',
      retryable: true,
    });
  }
  return undefined;
}
