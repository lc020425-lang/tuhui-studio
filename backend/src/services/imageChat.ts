import { prisma } from '../utils/prisma';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { withDatabaseRetry } from '../utils/databaseRetry';
import { HttpError } from '../utils/httpError';
import { imageUrlForAccess, thumbnailUrlForAccess } from './imageAccess';
import { isCustomProviderName, normalizeProviderName } from './aiProviders';
import { isGeminiImageGenerationModel } from './aiProviders/gemini';
import { getGlobalOutboundProxyUrl } from './aiProviders/proxyFetch';
import { parseStoredReferences, parseStoredModelParts, saveImageChatImage, type StoredImageChatReference } from './imageChatHistory';
import { generateImage } from './generation';
import { getImageStorage, getUploadDirectory, resolveImageStorageDirectory } from './imageStorage';

/**
 * 连续改图（Gemini 原生多轮改图）。
 *
 * 一个会话是一棵轮次树：每轮 = 用户指令（可带参考图）+ 模型返回的一张图。生成某一轮时，
 * worker 沿 parentTurnId 回溯这条分支，把历史按 Gemini generateContent 的多轮格式整段发送；
 * 模型返回的 parts（含 thoughtSignature）原样存回，下一轮再原样回放。
 * Historical continuous image-chat helpers. The public route is no longer mounted.
 */

export const IMAGE_CHAT_ASPECT_RATIOS = ['1:1', '4:5', '5:4', '3:4', '4:3', '2:3', '3:2', '9:16', '16:9', '21:9'] as const;
export type ImageChatAspectRatio = typeof IMAGE_CHAT_ASPECT_RATIOS[number];
export const IMAGE_CHAT_IMAGE_SIZES = ['1K', '2K', '4K'] as const;
export type ImageChatImageSize = typeof IMAGE_CHAT_IMAGE_SIZES[number];

export const IMAGE_CHAT_MAX_TEXT_LENGTH = 4000;
export const IMAGE_CHAT_MAX_TITLE_LENGTH = 80;
export const IMAGE_CHAT_MAX_REFERENCE_IMAGES = 6;
/** Decoded bytes of one reference image. */
export const IMAGE_CHAT_MAX_REFERENCE_BYTES = 10 * 1024 * 1024;

export function isImageChatAspectRatio(value: unknown): value is ImageChatAspectRatio {
  return typeof value === 'string' && (IMAGE_CHAT_ASPECT_RATIOS as readonly string[]).includes(value);
}

export function isImageChatImageSize(value: unknown): value is ImageChatImageSize {
  return typeof value === 'string' && (IMAGE_CHAT_IMAGE_SIZES as readonly string[]).includes(value);
}

const LONG_EDGE: Record<ImageChatImageSize, number> = { '1K': 1024, '2K': 2048, '4K': 4096 };

/**
 * Nominal pixel size recorded on the generation task. Gemini picks the exact output size
 * itself; the long edge only tells storage how large an original it may keep.
 */
export function imageChatDimensions(aspectRatio: ImageChatAspectRatio, imageSize: ImageChatImageSize): { width: number; height: number } {
  const [ratioWidth, ratioHeight] = aspectRatio.split(':').map(Number);
  const longEdge = LONG_EDGE[imageSize];
  const shortEdge = (ratio: number) => Math.max(64, Math.round((longEdge * ratio) / 8) * 8);
  return ratioWidth >= ratioHeight
    ? { width: longEdge, height: shortEdge(ratioHeight / ratioWidth) }
    : { width: shortEdge(ratioWidth / ratioHeight), height: longEdge };
}

// ─── Views returned by /api/image-chat ───────────────────────────────────────

export interface ImageChatModelOption {
  provider: string;
  label: string;
  model: string;
}

export interface ImageChatSessionView {
  id: string;
  title: string;
  provider: string;
  model: string;
  aspectRatio: string;
  imageSize: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  coverUrl: string | null;
}

export type ImageChatTurnStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface ImageChatTurnView {
  id: string;
  parentTurnId: string | null;
  position: number;
  userText: string;
  referenceImageUrls: string[];
  generationId: string | null;
  status: ImageChatTurnStatus;
  imageUrl: string | null;
  thumbnailUrl: string | null;
  modelText: string;
  error: string;
  aspectRatio: string;
  imageSize: string;
  createdAt: string;
  completedAt: string | null;
}

export interface ImageChatSessionDetail {
  session: ImageChatSessionView;
  turns: ImageChatTurnView[];
}

const GENERATION_VIEW_SELECT = {
  status: true, error: true, imageUrl: true, thumbnailUrl: true, isPublic: true, accessToken: true,
} as const;

const TURN_VIEW_SELECT = {
  id: true, parentTurnId: true, position: true, userText: true, referenceImages: true, generationId: true,
  status: true, modelText: true, error: true, aspectRatio: true, imageSize: true, createdAt: true, completedAt: true,
  generation: { select: GENERATION_VIEW_SELECT },
} as const;

interface TurnRecord {
  id: string;
  parentTurnId: string | null;
  position: number;
  userText: string;
  referenceImages: string;
  generationId: string | null;
  status: string;
  modelText: string;
  error: string;
  aspectRatio: string;
  imageSize: string;
  createdAt: Date;
  completedAt: Date | null;
  generation: {
    status: string;
    error: string | null;
    imageUrl: string;
    thumbnailUrl: string;
    isPublic: boolean;
    accessToken: string;
  } | null;
}

function withAccessToken(url: string, accessToken: string): string {
  if (!accessToken) return url;
  return `${url}${url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(accessToken)}`;
}

function normalizeTurnStatus(value: string): ImageChatTurnStatus {
  return value === 'running' || value === 'completed' || value === 'failed' ? value : 'pending';
}

export function turnView(turn: TurnRecord): ImageChatTurnView {
  const generation = turn.generation;
  // The turn row is authoritative once finished; while it runs, the task shows real progress
  // and a failure the worker recorded only on the task.
  const unfinished = turn.status === 'pending' || turn.status === 'running';
  const status = normalizeTurnStatus(unfinished && generation ? generation.status : turn.status);
  const completedImage = status === 'completed' && generation?.imageUrl ? generation : null;
  return {
    id: turn.id,
    parentTurnId: turn.parentTurnId,
    position: turn.position,
    userText: turn.userText,
    referenceImageUrls: parseStoredReferences(turn.referenceImages).map(reference => withAccessToken(reference.url, reference.accessToken)),
    generationId: turn.generationId,
    status,
    imageUrl: completedImage ? imageUrlForAccess(completedImage) : null,
    thumbnailUrl: completedImage ? thumbnailUrlForAccess(completedImage) || null : null,
    modelText: turn.modelText,
    error: turn.error || (status === 'failed' ? generation?.error || '生成失败' : ''),
    aspectRatio: turn.aspectRatio,
    imageSize: turn.imageSize,
    createdAt: turn.createdAt.toISOString(),
    completedAt: turn.completedAt?.toISOString() ?? null,
  };
}

// ─── Models ──────────────────────────────────────────────────────────────────

function configuredModels(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((model): model is string => typeof model === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Gemini image models that can hold a native multi-turn conversation: enabled models of the
 * built-in Gemini provider (which needs its HTTP proxy) and of custom providers using the
 * Gemini generateContent protocol. OpenAI-compatible providers cannot replay thought signatures.
 */
export async function listImageChatModels(): Promise<ImageChatModelOption[]> {
  const configs = await withDatabaseRetry('Load image chat providers', () => prisma.apiConfig.findMany({
    where: { isActive: true, OR: [{ provider: 'gemini' }, { apiProtocol: 'gemini' }] },
    select: { provider: true, displayName: true, apiProtocol: true, models: true, proxyUrl: true },
    orderBy: { createdAt: 'asc' },
  }));
  return configs.flatMap(config => {
    const builtIn = config.provider === 'gemini';
    if (!builtIn && !(isCustomProviderName(config.provider) && config.apiProtocol === 'gemini')) return [];
    if (builtIn && !config.proxyUrl && !getGlobalOutboundProxyUrl()) return [];
    const label = config.displayName?.trim() || (builtIn ? 'Google Gemini' : config.provider);
    return configuredModels(config.models)
      .filter(isGeminiImageGenerationModel)
      .map(model => ({ provider: config.provider, label, model }));
  });
}

async function requireImageChatModel(provider: string, model: string): Promise<ImageChatModelOption> {
  const normalizedProvider = normalizeProviderName(provider);
  const wanted = model.trim().toLowerCase();
  const option = (await listImageChatModels())
    .find(item => item.provider === normalizedProvider && item.model.toLowerCase() === wanted);
  if (!option) throw new HttpError(400, '该模型不支持连续改图，请选择 Gemini 原生协议的图片模型');
  return option;
}

// ─── Sessions ────────────────────────────────────────────────────────────────

const SESSION_VIEW_SELECT = {
  id: true, title: true, provider: true, model: true, aspectRatio: true, imageSize: true, createdAt: true, updatedAt: true,
  _count: { select: { turns: true } },
  turns: {
    where: { status: 'completed' },
    orderBy: { position: 'desc' },
    take: 1,
    select: { generation: { select: GENERATION_VIEW_SELECT } },
  },
} as const;

interface SessionRecord {
  id: string;
  title: string;
  provider: string;
  model: string;
  aspectRatio: string;
  imageSize: string;
  createdAt: Date;
  updatedAt: Date;
  _count: { turns: number };
  turns: Array<{ generation: TurnRecord['generation'] }>;
}

function sessionView(session: SessionRecord): ImageChatSessionView {
  const cover = session.turns[0]?.generation;
  return {
    id: session.id,
    title: session.title,
    provider: session.provider,
    model: session.model,
    aspectRatio: session.aspectRatio,
    imageSize: session.imageSize,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
    turnCount: session._count.turns,
    coverUrl: cover?.thumbnailUrl ? thumbnailUrlForAccess(cover) : null,
  };
}

async function findOwnedSession(userId: string, sessionId: string) {
  const session = await withDatabaseRetry('Load image chat session', () => prisma.imageChatSession.findFirst({
    where: { id: sessionId, userId },
    select: SESSION_VIEW_SELECT,
  }));
  if (!session) throw new HttpError(404, '会话不存在或已删除');
  return session;
}

export async function listImageChatSessions(userId: string, limit = 50): Promise<ImageChatSessionView[]> {
  const sessions = await withDatabaseRetry('List image chat sessions', () => prisma.imageChatSession.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
    take: Math.max(1, Math.min(100, limit)),
    select: SESSION_VIEW_SELECT,
  }));
  return sessions.map(sessionView);
}

export interface CreateImageChatSessionInput {
  provider: string;
  model: string;
  title?: string;
  aspectRatio?: ImageChatAspectRatio;
  imageSize?: ImageChatImageSize;
}

export async function createImageChatSession(userId: string, input: CreateImageChatSessionInput): Promise<ImageChatSessionView> {
  const option = await requireImageChatModel(input.provider, input.model);
  const session = await withDatabaseRetry('Create image chat session', () => prisma.imageChatSession.create({
    data: {
      userId,
      provider: option.provider,
      model: option.model,
      title: (input.title ?? '').trim().slice(0, IMAGE_CHAT_MAX_TITLE_LENGTH),
      aspectRatio: input.aspectRatio ?? '1:1',
      imageSize: input.imageSize ?? '1K',
    },
    select: SESSION_VIEW_SELECT,
  }));
  return sessionView(session);
}

export async function getImageChatSession(userId: string, sessionId: string): Promise<ImageChatSessionDetail> {
  const session = await findOwnedSession(userId, sessionId);
  // A process can stop between creating a turn and submitting its durable task.
  await prisma.imageChatTurn.updateMany({
    where: { sessionId, status: 'pending', generationId: null, createdAt: { lt: new Date(Date.now() - 120_000) } },
    data: { status: 'failed', error: '提交未完成，请重新发送这一轮', completedAt: new Date() },
  });
  const turns = await withDatabaseRetry('Load image chat turns', () => prisma.imageChatTurn.findMany({
    where: { sessionId },
    orderBy: { position: 'asc' },
    select: TURN_VIEW_SELECT,
  }));
  return { session: sessionView(session), turns: turns.map(turnView) };
}

export interface UpdateImageChatSessionInput {
  title?: string;
  provider?: string;
  model?: string;
  aspectRatio?: ImageChatAspectRatio;
  imageSize?: ImageChatImageSize;
}

export async function updateImageChatSession(userId: string, sessionId: string, input: UpdateImageChatSessionInput): Promise<ImageChatSessionView> {
  const current = await findOwnedSession(userId, sessionId);
  // Gemini accepts switching models inside one conversation as long as earlier thought blocks are resent.
  const option = input.model !== undefined || input.provider !== undefined
    ? await requireImageChatModel(input.provider ?? current.provider, input.model ?? current.model)
    : null;
  const session = await withDatabaseRetry('Update image chat session', () => prisma.imageChatSession.update({
    where: { id: current.id },
    data: {
      ...(input.title !== undefined ? { title: input.title.trim().slice(0, IMAGE_CHAT_MAX_TITLE_LENGTH) } : {}),
      ...(option ? { provider: option.provider, model: option.model } : {}),
      ...(input.aspectRatio !== undefined ? { aspectRatio: input.aspectRatio } : {}),
      ...(input.imageSize !== undefined ? { imageSize: input.imageSize } : {}),
    },
    select: SESSION_VIEW_SELECT,
  }));
  return sessionView(session);
}

/** Generated main images remain in the asset library; session-only files are removed. */
export async function deleteImageChatSession(userId: string, sessionId: string): Promise<void> {
  const session = await findOwnedSession(userId, sessionId);
  const turns = await withDatabaseRetry('Delete image chat session', () => prisma.$transaction(async tx => {
    // Submission takes the same session row lock before creating its turn.
    await tx.imageChatSession.update({ where: { id: session.id }, data: { updatedAt: new Date() } });
    const rows = await tx.imageChatTurn.findMany({
      where: { sessionId },
      select: { status: true, createdAt: true, referenceImages: true, modelParts: true, generation: { select: { storageDir: true, status: true } } },
    });
    if (rows.some(turn => turn.generation
      ? ['pending', 'running'].includes(turn.generation.status)
      : turn.status === 'pending' && Date.now() - turn.createdAt.getTime() < 120_000)) {
      throw new HttpError(409, '请等待当前图片生成结束后再删除会话');
    }
    await tx.imageChatSession.delete({ where: { id: session.id } });
    return rows;
  }));
  for (const turn of turns) {
    const urls = [
      ...parseStoredReferences(turn.referenceImages).map(image => image.url),
      ...parseStoredModelParts(turn.modelParts).flatMap(part => part.storedImage ? [part.storedImage.url] : []),
    ].filter(url => url.startsWith(`/uploads/image-chat/${sessionId}/`));
    if (!urls.length) continue;
    const root = await resolveImageStorageDirectory(turn.generation?.storageDir, urls);
    await getImageStorage(root).remove(urls);
  }
}

// ─── Turns ───────────────────────────────────────────────────────────────────

export interface SubmitImageChatTurnInput {
  text: string;
  /** The completed turn to continue from; null starts a new root; undefined continues the latest completed turn. */
  parentTurnId?: string | null;
  /** PNG/JPEG/WebP data URIs attached to this user turn. */
  referenceImages?: string[];
  aspectRatio?: ImageChatAspectRatio;
  imageSize?: ImageChatImageSize;
  idempotencyKey?: string;
}

/** A validated turn, ready to be stored and queued. */
export interface ImageChatTurnPlan {
  sessionId: string;
  userId: string;
  provider: string;
  model: string;
  parentTurnId: string | null;
  userText: string;
  referenceImages: string[];
  aspectRatio: ImageChatAspectRatio;
  imageSize: ImageChatImageSize;
  width: number;
  height: number;
  /** Title to set when the session has none yet. */
  sessionTitle: string | null;
}

/** Validates a turn request against the session; no side effects. */
export async function prepareImageChatTurn(userId: string, sessionId: string, input: SubmitImageChatTurnInput): Promise<ImageChatTurnPlan> {
  const session = await findOwnedSession(userId, sessionId);
  const userText = input.text.trim();
  if (!userText) throw new HttpError(400, '请输入这一轮的修改要求');
  if (userText.length > IMAGE_CHAT_MAX_TEXT_LENGTH) throw new HttpError(400, `每轮要求不能超过 ${IMAGE_CHAT_MAX_TEXT_LENGTH} 个字`);
  const referenceImages = input.referenceImages ?? [];
  if (referenceImages.length > IMAGE_CHAT_MAX_REFERENCE_IMAGES) {
    throw new HttpError(400, `每轮最多附带 ${IMAGE_CHAT_MAX_REFERENCE_IMAGES} 张参考图`);
  }

  const option = await requireImageChatModel(session.provider, session.model);
  const parentTurnId = await resolveParentTurnId(session.id, input.parentTurnId);
  const aspectRatio = input.aspectRatio ?? (isImageChatAspectRatio(session.aspectRatio) ? session.aspectRatio : '1:1');
  const imageSize = input.imageSize ?? (isImageChatImageSize(session.imageSize) ? session.imageSize : '1K');
  return {
    sessionId: session.id,
    userId,
    provider: option.provider,
    model: option.model,
    parentTurnId,
    userText,
    referenceImages,
    aspectRatio,
    imageSize,
    ...imageChatDimensions(aspectRatio, imageSize),
    sessionTitle: session.title ? null : userText.slice(0, 40),
  };
}

async function resolveParentTurnId(sessionId: string, requested: string | null | undefined): Promise<string | null> {
  if (requested === null) return null;
  const parent = await withDatabaseRetry('Load image chat parent turn', () => prisma.imageChatTurn.findFirst({
    where: requested === undefined
      ? { sessionId, status: 'completed' }
      : { sessionId, id: requested },
    orderBy: { position: 'desc' },
    select: { id: true, status: true },
  }));
  if (requested === undefined) return parent?.id ?? null;
  if (!parent) throw new HttpError(400, '要继续的那一轮不存在');
  if (parent.status !== 'completed') throw new HttpError(409, '只能从已经生成成功的图片继续');
  return parent.id;
}

export async function submitImageChatTurn(
  userId: string,
  sessionId: string,
  input: SubmitImageChatTurnInput,
  ipAddress: string,
): Promise<ImageChatTurnView> {
  const key = input.idempotencyKey?.trim();
  if (key && key.length > 128) throw new HttpError(400, 'idempotencyKey must contain at most 128 characters');
  if (key) {
    const existing = await prisma.generatedImage.findFirst({
      where: { userId, idempotencyKey: key },
      select: { imageChatTurn: { select: { ...TURN_VIEW_SELECT, sessionId: true } } },
    });
    if (existing) {
      if (existing.imageChatTurn?.sessionId !== sessionId) throw new HttpError(409, '该提交标识已用于其他任务，请重试');
      return turnView(existing.imageChatTurn);
    }
  }
  const plan = await prepareImageChatTurn(userId, sessionId, input);
  return createImageChatTurnGeneration(plan, key, ipAddress);
}

async function createImageChatTurnGeneration(plan: ImageChatTurnPlan, idempotencyKey: string | undefined, ipAddress: string): Promise<ImageChatTurnView> {
  const root = getUploadDirectory();
  const references: StoredImageChatReference[] = [];
  let turnId: string | undefined;
  try {
    for (const source of plan.referenceImages) {
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(source);
      if (!match) throw new HttpError(400, '参考图必须是 PNG、JPEG 或 WebP 图片');
      const bytes = Buffer.from(match[2], 'base64');
      if (!bytes.length || bytes.length > IMAGE_CHAT_MAX_REFERENCE_BYTES) throw new HttpError(400, '每张参考图必须小于 10 MB');
      const metadata = await sharp(bytes, { limitInputPixels: 100_000_000, failOn: 'error' }).metadata()
        .catch(() => { throw new HttpError(400, '参考图内容无法识别'); });
      if (`image/${metadata.format}` !== match[1]) throw new HttpError(400, '参考图格式与内容不符');
      references.push({ url: await saveImageChatImage(plan.sessionId, match[1], bytes, root), mimeType: match[1], accessToken: randomUUID() });
    }
    const turn = await withDatabaseRetry('Create image chat turn', () => prisma.$transaction(async tx => {
      await tx.imageChatSession.update({ where: { id: plan.sessionId }, data: { updatedAt: new Date() } });
      if (plan.sessionTitle) await tx.imageChatSession.updateMany({ where: { id: plan.sessionId, title: '' }, data: { title: plan.sessionTitle } });
      const last = await tx.imageChatTurn.findFirst({ where: { sessionId: plan.sessionId }, orderBy: { position: 'desc' }, select: { position: true } });
      return tx.imageChatTurn.create({
        data: {
          sessionId: plan.sessionId, parentTurnId: plan.parentTurnId, position: (last?.position ?? 0) + 1,
          userText: plan.userText, referenceImages: JSON.stringify(references), aspectRatio: plan.aspectRatio, imageSize: plan.imageSize,
        },
        select: { id: true },
      });
    }));
    turnId = turn.id;
    const generation = await generateImage({
      prompt: plan.userText, negPrompt: '', provider: plan.provider, model: plan.model, style: 'default',
      width: plan.width, height: plan.height, quality: 'standard', chatTurnId: turn.id, idempotencyKey,
    }, ipAddress, plan.userId);
    // The normal generation transaction links the winning turn before enqueueing the job.
    const linked = await prisma.imageChatTurn.findUnique({ where: { generationId: generation.id }, select: { ...TURN_VIEW_SELECT, sessionId: true } });
    if (!linked || linked.sessionId !== plan.sessionId) throw new HttpError(409, '该提交标识已用于其他任务，请重试');
    if (linked.id !== turn.id) {
      await prisma.imageChatTurn.delete({ where: { id: turn.id } });
      await getImageStorage(root).remove(references.map(image => image.url));
    }
    return turnView(linked);
  } catch (error) {
    if (turnId) {
      const linked = await prisma.imageChatTurn.findUnique({ where: { id: turnId }, select: TURN_VIEW_SELECT });
      // A producer timeout can still mean the durable task was accepted by the queue.
      if (linked?.generationId) return turnView(linked);
      await prisma.imageChatTurn.updateMany({
        where: { id: turnId, generationId: null, status: 'pending' },
        data: { status: 'failed', error: error instanceof Error ? error.message : '提交失败', completedAt: new Date() },
      });
    } else {
      await getImageStorage(root).remove(references.map(image => image.url));
    }
    throw error;
  }
}
