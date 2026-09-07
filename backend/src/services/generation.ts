import { v4 as uuidv4 } from 'uuid';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { HttpError } from '../utils/httpError';
import { decryptApiKey, decryptProxyUrl } from '../utils/apiKeyCrypto';
import {
  AIProvider,
  diagnosticsFromProviderError,
  GenerateOptions,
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
import {
  getImageStorage,
  getUploadDirectory,
  storageDirectoryForRecord,
  StoredImage,
} from './imageStorage';
import { recordGenerationFailure, recordGenerationSuccess } from './usageStats';
import { withAiConcurrencyLimit } from './aiConcurrency';
import { galleryTagLabel } from './galleryTags';
import {
  isTransientDatabaseError,
  withDatabaseRetry,
  withSerializedDatabaseWrite,
} from '../utils/databaseRetry';
import { localDayBounds, releaseGenerationSlot, reserveGenerationSlot } from './generationQuota';

import { trackMaintenanceWork } from './maintenance';
import { measuredImageSize } from './generationImageSize';

const activeGenerations = new Map<string, Promise<void>>();
const STALE_GENERATION_AGE_MS = 2 * 60 * 60 * 1000;

export async function cleanupStaleGenerations(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_GENERATION_AGE_MS);
  const records = await prisma.generatedImage.findMany({
    where: { status: { in: ['pending', 'running'] }, createdAt: { lt: cutoff } },
    select: { id: true },
  });
  let count = 0;
  for (const record of records) {
    if (await failGeneration(record.id, 'Generation timed out and was cleared by the server')) count += 1;
  }
  if (count > 0) logger.warn(`Marked ${count} stale generation(s) as failed`);
  return count;
}

export interface GenerateImageRequest extends GenerateOptions {
  provider: string;
  negPrompt: string;
  style: string;
  productCategory?: string;
  width: number;
  height: number;
  quality: string;
  /** Base64 data URI of the source image (img2img mode) */
  sourceImage?: string;
  /** PNG inpainting mask; transparent pixels are editable. */
  mask?: string;
  /** Transformation strength 0–1 (img2img only) */
  strength?: number;
  seed?: number;
}

function resolveGenerationSeed(seed?: number): number | undefined {
  if (seed === undefined) return undefined;
  if (Number.isInteger(seed) && seed >= 0 && seed <= 2_147_483_647) return seed;
  throw new HttpError(400, 'seed 必须是 0–2147483647 的整数；未填写时不会发送。');
}

export interface GenerateImageResponse {
  id: string;
  /** 非阻塞模式下首次响应时 imageUrl 为空字符串，需轮询 /status/:id */
  imageUrl: string;
  duration: number;
  pending: boolean;
}

function configuredModels(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(model => typeof model === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

export async function failGeneration(id: string, error: string, diagnostics: object = {}): Promise<boolean> {
  return withSerializedDatabaseWrite('Persist failed generation', () => prisma.$transaction(async tx => {
    const record = await tx.generatedImage.findUnique({
      where: { id },
      select: { status: true, userId: true, createdAt: true, provider: true },
    });
    if (!record || !['pending', 'running'].includes(record.status)) return false;
    const changed = await tx.generatedImage.updateMany({
      where: { id, status: { in: ['pending', 'running'] } },
      data: { status: 'failed', error, diagnostics: JSON.stringify(diagnostics) },
    });
    if (!changed.count) return false;
    if (record.userId) await releaseGenerationSlot(tx, record.userId, record.createdAt);
    await recordGenerationFailure(tx, localDayBounds(record.createdAt).date, record.provider);
    return true;
  }));
}

export async function recoverInterruptedGenerations(): Promise<number> {
  const records = await prisma.generatedImage.findMany({
    where: { status: { in: ['pending', 'running'] } },
    select: { id: true },
  });
  let count = 0;
  for (const record of records) {
    if (await failGeneration(record.id, 'Generation was interrupted while the server was restarting')) count += 1;
  }
  if (count > 0) logger.warn(`Marked ${count} interrupted generation(s) as failed`);
  return count;
}

export async function waitForActiveGenerations(timeoutMs: number): Promise<boolean> {
  const tasks = [...activeGenerations.values()];
  if (tasks.length === 0) return true;

  return new Promise(resolve => {
    const timeout = setTimeout(() => resolve(false), timeoutMs);
    Promise.allSettled(tasks).then(() => {
      clearTimeout(timeout);
      resolve(true);
    });
  });
}

/** 在后台执行真正的 AI 生成 + 存储，失败时更新 DB */
async function runGeneration(
  id: string,
  request: GenerateImageRequest,
  providerName: string,
  provider: AIProvider,
  apiKey: string,
  baseUrl: string | null | undefined,
  proxyUrl: string | null | undefined,
  storageDir: string,
  userId: string,
) {
  const today = localDayBounds().date;
  const storage = getImageStorage(storageDir);
  let stored: StoredImage | undefined;

  try {
    const result = await withAiConcurrencyLimit(async () => {
      const claimed = await withDatabaseRetry('Mark generation running', () => (
        prisma.generatedImage.updateMany({
          where: { id, status: 'pending' },
          data: { status: 'running' },
        })
      ));
      if (!claimed.count) throw new Error('Generation is no longer pending');
      return provider.generate(
        { ...request, jobId: id },
        { apiKey, baseUrl, proxyUrl },
      );
    });
    const currentRecord = await prisma.generatedImage.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!currentRecord || !['pending', 'running'].includes(currentRecord.status)) {
      logger.warn(`Discarding late generation result [${providerName}] id=${id} status=${currentRecord?.status || 'missing'}`);
      return;
    }
    stored = await storage.save(id, result, { width: request.width, height: request.height });
    const imageSize = measuredImageSize(request, stored);

    await withSerializedDatabaseWrite('Persist completed generation', () => (
      prisma.$transaction(async tx => {
        const changed = await tx.generatedImage.updateMany({
          where: { id, status: 'running' },
          data: {
            status: 'completed',
            imageUrl: stored!.imageUrl,
            thumbnailUrl: stored!.thumbnailUrl,
            duration: result.duration,
            ...(imageSize ? { width: imageSize.actualWidth, height: imageSize.actualHeight } : {}),
            diagnostics: JSON.stringify({ ...(result.diagnostics || {}), image_size: imageSize }),
          },
        });
        if (!changed.count) throw new Error('Generation ended before its result could be saved');
        await recordGenerationSuccess(tx, today, providerName, result.duration);
      })
    ), {
      onRetry: ({ attempt, maxAttempts, delayMs }) => {
        logger.warn(`Completion persistence was busy; retrying in ${delayMs}ms (${attempt}/${maxAttempts})`);
      },
    });

    logger.info(`Generation completed [${providerName}] id=${id} duration=${result.duration}ms`);
  } catch (error) {
    if (stored) {
      const removal = await storage.remove([stored.imageUrl, stored.thumbnailUrl]);
      if (removal.failedPaths.length > 0) {
        logger.warn(`Failed to clean up ${removal.failedPaths.length} generated file(s) for ${id}`);
      }
    }

    const userMessage = error instanceof Error && error.message
      ? error.message
      : 'Generation failed';
    const diagnostics = diagnosticsFromProviderError(error);

    logger.error(`Generation failed [${providerName}] id=${id}`, error);

    try {
      await failGeneration(id, userMessage, diagnostics);
    } catch (persistenceError) {
      logger.error(`Failed to persist generation failure [${id}]`, persistenceError);
    }
  }
}

function isRetryableQuotaTransactionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  if (code === 'P2002' || isTransientDatabaseError(error)) return true;
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  return message.includes('database is locked') || message.includes('transaction already closed');
}

async function createQueuedGeneration(
  id: string,
  request: GenerateImageRequest,
  providerName: string,
  ipAddress: string,
  userId: string,
  storageDir: string,
): Promise<void> {
  await withSerializedDatabaseWrite('Queue image generation', () => (
    prisma.$transaction(async tx => {
        const createdAt = new Date();
        const { allowPublic } = await reserveGenerationSlot(tx, userId, createdAt);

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
            mode: request.sourceImage ? 'img2img' : 'txt2img',
            sourceImageUrl: '',
            status: 'pending',
            ipAddress,
            userId,
            imageUrl: '',
            isPublic: allowPublic,
            storageDir,
            accessToken: allowPublic ? '' : uuidv4(),
          },
        });
    })
  ), {
    maxAttempts: 6,
    initialDelayMs: 250,
    isRetryable: error => !(error instanceof HttpError) && isRetryableQuotaTransactionError(error),
    onRetry: ({ attempt, maxAttempts, delayMs }) => {
      logger.warn(`Generation queue database was busy; retrying in ${delayMs}ms (${attempt}/${maxAttempts})`);
    },
  });
}

export async function generateImage(
  request: GenerateImageRequest,
  ipAddress: string,
  userId: string,
): Promise<GenerateImageResponse> {
  // ─── 前置校验（同步，快速失败）──────────────────────────────────────────────
  const seed = resolveGenerationSeed(request.seed);
  const providerName = normalizeProviderName(request.provider);
  if (!isSupportedProvider(providerName) && !isCustomProviderName(providerName)) {
    throw new HttpError(400, 'Unsupported AI provider');
  }

  const config = await withDatabaseRetry('Load image provider configuration', () => (
    prisma.apiConfig.findUnique({ where: { provider: providerName } })
  ));
  if (!config?.isActive) throw new HttpError(400, `Provider ${providerName} is not configured or enabled`);

  const models = configuredModels(config.models);
  const configuredModel = models.find(model => model.toLowerCase() === request.model.toLowerCase());
  if (!configuredModel) {
    throw new HttpError(400, `Model ${request.model} is not enabled for ${providerName}`);
  }

  const provider = isCustomProviderName(providerName)
    ? new CustomOpenAICompatibleProvider(
      parseCustomModelCapabilities(config.capabilities),
      normalizeCustomApiProtocol(config.apiProtocol),
    )
    : getProvider(providerName);
  const capabilities = provider.getModelCapabilities(configuredModel);
  if (!request.sourceImage && !capabilities?.textToImage) {
    throw new HttpError(400, `Model ${configuredModel} does not support text-to-image generation`);
  }
  if (request.sourceImage && !capabilities?.imageToImage) {
    throw new HttpError(400, `Model ${configuredModel} does not support image editing`);
  }
  if (request.strength !== undefined && !capabilities?.strength) {
    throw new HttpError(400, `Model ${configuredModel} does not support strength`);
  }
  if (request.mask && config.apiProtocol !== 'openai-images') {
    throw new HttpError(400, 'Precise mask editing requires an OpenAI Images provider');
  }

  const apiKey = resolveProviderApiKey(providerName, decryptApiKey(config.apiKey, providerName));
  if (!apiKey) throw new HttpError(400, `Provider ${providerName} has no API key`);
  const proxyUrl = decryptProxyUrl(config.proxyUrl || '', providerName) || null;
  if (providerName === 'gemini' && !proxyUrl) {
    throw new HttpError(400, 'Gemini requires an HTTP proxy configuration');
  }

  // ─── 创建 pending 记录，立即返回 id ─────────────────────────────────────────
  const id = uuidv4();
  const storageDir = getUploadDirectory();
  await createQueuedGeneration(
    id,
    request,
    providerName,
    ipAddress,
    userId,
    storageDirectoryForRecord(storageDir),
  );

  // ─── 后台异步执行（不阻塞 HTTP 响应）────────────────────────────────────────
  // 不 await，让请求立即返回 pending id，前端通过 /status/:id 轮询。
  // 加 .catch 兜底，避免后台 promise rejection 被静默吞掉。
  logger.info(`Generation queued [${providerName}] id=${id} mode=${request.sourceImage ? 'img2img' : 'txt2img'}`);
  const task = trackMaintenanceWork(() => runGeneration(
    id,
    { ...request, provider: providerName, model: configuredModel, seed },
    providerName,
    provider,
    apiKey,
    config.baseUrl,
    proxyUrl,
    storageDir,
    userId,
  ));
  activeGenerations.set(id, task);
  void task.then(
    () => undefined,
    error => logger.error(`Unhandled generation error [${providerName}] id=${id}`, error),
  ).finally(() => activeGenerations.delete(id));

  return { id, imageUrl: '', duration: 0, pending: true };
}
