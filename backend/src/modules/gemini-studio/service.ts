import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { prisma } from '../../utils/prisma';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { HttpError } from '../../utils/httpError';
import { imageUrlForAccess, thumbnailUrlForAccess } from '../../services/imageAccess';
import { isCustomProviderName, normalizeProviderName } from '../../services/aiProviders';
import {
  GEMINI_ALL_ASPECT_RATIOS,
  geminiModelProfile,
  isGeminiImageGenerationModel,
  type GeminiAspectRatio,
  type GeminiImageModelProfile,
  type GeminiImageSize,
} from '../../services/aiProviders/gemini';
import { getGlobalOutboundProxyUrl } from '../../services/aiProviders/proxyFetch';
import type {
  GeminiGroundingMetadata,
  GeminiThinkingLevel,
  GeminiUsageMetadata,
} from '../../services/aiProviders/types';
import {
  parseStoredModelParts,
  parseStoredReferences,
  saveImageChatImage,
  thoughtTextFromParts,
  type GeminiReferenceRole,
  type StoredImageChatReference,
} from '../../services/imageChatHistory';
import { deleteImageChatSession } from '../../services/imageChat';
import { generateImage } from '../../services/generation';
import { generationProgressFromDiagnostics } from '../../services/generationRunner';
import { getImageStorage, getUploadDirectory } from '../../services/imageStorage';
import { loadStagedReferenceBuffers } from '../../services/workspaceReferences';

export const GEMINI_STUDIO_MAX_TEXT_LENGTH = 8000;
export const GEMINI_STUDIO_MAX_NEGATIVE_LENGTH = 2000;
export const GEMINI_STUDIO_MAX_SYSTEM_LENGTH = 2000;
export const GEMINI_STUDIO_MAX_TITLE_LENGTH = 80;
export const GEMINI_STUDIO_MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
export const GEMINI_STUDIO_VALID_SIZES: readonly GeminiImageSize[] = ['1K', '2K', '4K'];
export const GEMINI_STUDIO_VALID_THINKING_LEVELS: readonly GeminiThinkingLevel[] = ['minimal', 'low', 'medium', 'high'];
export const GEMINI_STUDIO_VALID_ROLES: readonly GeminiReferenceRole[] = [
  'reference', 'subject', 'character', 'style', 'scene', 'layout',
];

export interface GeminiStudioModelOption extends GeminiImageModelProfile {
  provider: string;
  providerLabel: string;
  model: string;
}

export interface GeminiStudioSessionView {
  id: string;
  title: string;
  provider: string;
  providerLabel: string;
  model: string;
  modelBadge: string;
  aspectRatio: string;
  imageSize: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  coverUrl: string | null;
}

export interface GeminiStudioReferenceView {
  url: string;
  role: GeminiReferenceRole;
  label?: string;
}

export interface GeminiStudioTurnView {
  id: string;
  parentTurnId: string | null;
  position: number;
  userText: string;
  references: GeminiStudioReferenceView[];
  generationId: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed';
  phase: 'request' | 'generate' | 'download' | null;
  timings: Partial<Record<'request' | 'generate' | 'download', number>> | null;
  imageUrl: string | null;
  thumbnailUrl: string | null;
  outputWidth: number | null;
  outputHeight: number | null;
  durationMs: number | null;
  modelText: string;
  thoughtText: string;
  grounding: GeminiGroundingMetadata | null;
  usage: GeminiUsageMetadata | null;
  thinkingLevel: GeminiThinkingLevel | null;
  includeThoughts: boolean;
  googleSearch: boolean;
  systemInstruction: string;
  negativePrompt: string;
  seed: number | null;
  error: string;
  kept?: boolean;
  aspectRatio: string;
  imageSize: string;
  createdAt: string;
  completedAt: string | null;
}

export interface GeminiStudioSessionDetail {
  session: GeminiStudioSessionView;
  turns: GeminiStudioTurnView[];
}

export interface GeminiStudioReferenceInput {
  referenceId?: string;
  dataUrl?: string;
  role?: GeminiReferenceRole;
  label?: string;
}

export interface CreateGeminiStudioSessionInput {
  provider: string;
  model: string;
  title?: string;
  aspectRatio?: GeminiAspectRatio;
  imageSize?: GeminiImageSize;
}

export interface UpdateGeminiStudioSessionInput {
  title?: string;
  provider?: string;
  model?: string;
  aspectRatio?: GeminiAspectRatio;
  imageSize?: GeminiImageSize;
}

export interface SubmitGeminiStudioTurnInput {
  text: string;
  negativePrompt?: string;
  parentTurnId?: string | null;
  references?: GeminiStudioReferenceInput[];
  aspectRatio?: GeminiAspectRatio;
  imageSize?: GeminiImageSize;
  thinkingLevel?: GeminiThinkingLevel;
  includeThoughts?: boolean;
  googleSearch?: boolean;
  systemInstruction?: string;
  seed?: number;
  idempotencyKey?: string;
}

const LONG_EDGE: Record<GeminiImageSize, number> = { '1K': 1024, '2K': 2048, '4K': 4096 };

export function isGeminiStudioAspectRatio(value: unknown): value is GeminiAspectRatio {
  return typeof value === 'string' && (GEMINI_ALL_ASPECT_RATIOS as readonly string[]).includes(value);
}

export function isGeminiStudioImageSize(value: unknown): value is GeminiImageSize {
  return typeof value === 'string' && (GEMINI_STUDIO_VALID_SIZES as readonly string[]).includes(value);
}

export function geminiStudioNominalDimensions(
  aspectRatio: GeminiAspectRatio,
  imageSize: GeminiImageSize,
): { width: number; height: number } {
  const [ratioWidth, ratioHeight] = aspectRatio.split(':').map(Number);
  const longEdge = LONG_EDGE[imageSize];
  const shortEdge = (ratio: number) => Math.max(64, Math.round((longEdge * ratio) / 8) * 8);
  return ratioWidth >= ratioHeight
    ? { width: longEdge, height: shortEdge(ratioHeight / ratioWidth) }
    : { width: shortEdge(ratioWidth / ratioHeight), height: longEdge };
}

function configuredModels(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((model): model is string => typeof model === 'string') : [];
  } catch {
    return [];
  }
}

function withAccessToken(url: string, accessToken: string): string {
  if (!accessToken) return url;
  return `${url}${url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(accessToken)}`;
}

function modelPriority(model: string): number {
  const normalized = model.toLowerCase();
  if (normalized.includes('nano-banana-2.1')) return 0;
  if (normalized.startsWith('gemini-3-pro-image')) return 1;
  if (normalized.includes('nano-banana')) return 2;
  if (normalized === 'gemini-3.1-flash-image-preview') return 3;
  if (normalized.startsWith('gemini-3')) return 4;
  return 10;
}

export async function listGeminiStudioModels(): Promise<GeminiStudioModelOption[]> {
  const configs = await withDatabaseRetry('Load Gemini studio providers', () => prisma.apiConfig.findMany({
    where: { isActive: true, OR: [{ provider: 'gemini' }, { apiProtocol: 'gemini' }] },
    select: { provider: true, displayName: true, apiProtocol: true, models: true, proxyUrl: true },
    orderBy: { createdAt: 'asc' },
  }));
  const options = configs.flatMap(config => {
    const builtIn = config.provider === 'gemini';
    if (!builtIn && !(isCustomProviderName(config.provider) && config.apiProtocol === 'gemini')) return [];
    if (builtIn && !config.proxyUrl && !getGlobalOutboundProxyUrl()) return [];
    const providerLabel = config.displayName?.trim() || (builtIn ? 'Google Gemini' : config.provider);
    return configuredModels(config.models)
      .filter(isGeminiImageGenerationModel)
      .map(model => ({
        provider: config.provider,
        providerLabel,
        model,
        ...geminiModelProfile(model),
      }));
  });
  return options.sort((left, right) => (
    Number(left.deprecated) - Number(right.deprecated)
    || modelPriority(left.model) - modelPriority(right.model)
    || left.model.localeCompare(right.model)
  ));
}

async function requireStudioModel(provider: string, model: string): Promise<GeminiStudioModelOption> {
  const normalizedProvider = normalizeProviderName(provider);
  const wanted = model.trim().toLowerCase();
  const option = (await listGeminiStudioModels())
    .find(item => item.provider === normalizedProvider && item.model.toLowerCase() === wanted);
  if (!option) {
    throw new HttpError(400, '该模型不支持 Gemini 原生创作室，请选择已启用的 Gemini 原生协议生图模型');
  }
  return option;
}

const GENERATION_VIEW_SELECT = {
  status: true,
  lifecycle: true,
  error: true,
  imageUrl: true,
  thumbnailUrl: true,
  isPublic: true,
  accessToken: true,
  width: true,
  height: true,
  duration: true,
  diagnostics: true,
  jobPayload: true,
} as const;

const STUDIO_TURN_SELECT = {
  id: true,
  parentTurnId: true,
  position: true,
  userText: true,
  referenceImages: true,
  generationId: true,
  status: true,
  modelParts: true,
  modelText: true,
  error: true,
  aspectRatio: true,
  imageSize: true,
  createdAt: true,
  completedAt: true,
  generation: { select: GENERATION_VIEW_SELECT },
} as const;

const STUDIO_SESSION_SELECT = {
  id: true,
  title: true,
  provider: true,
  model: true,
  aspectRatio: true,
  imageSize: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { turns: true } },
  turns: {
    where: { status: 'completed' },
    orderBy: { position: 'desc' },
    take: 1,
    select: { generation: { select: GENERATION_VIEW_SELECT } },
  },
} as const;

interface StudioTurnRecord {
  id: string;
  parentTurnId: string | null;
  position: number;
  userText: string;
  referenceImages: string;
  generationId: string | null;
  status: string;
  modelParts: string;
  modelText: string;
  error: string;
  kept?: boolean;
  aspectRatio: string;
  imageSize: string;
  createdAt: Date;
  completedAt: Date | null;
  generation: {
    status: string;
    lifecycle?: string;
    error: string | null;
    imageUrl: string;
    thumbnailUrl: string;
    isPublic: boolean;
    accessToken: string;
    width: number;
    height: number;
    duration: number;
    diagnostics: string;
    jobPayload: string;
  } | null;
}

interface StudioSessionRecord {
  id: string;
  title: string;
  provider: string;
  model: string;
  aspectRatio: string;
  imageSize: string;
  createdAt: Date;
  updatedAt: Date;
  _count: { turns: number };
  turns: Array<{ generation: StudioTurnRecord['generation'] }>;
}

interface ParsedStudioMeta {
  thinkingLevel: GeminiThinkingLevel | null;
  includeThoughts: boolean;
  googleSearch: boolean;
  systemInstruction: string;
  negativePrompt: string;
  seed: number | null;
  grounding: GeminiGroundingMetadata | null;
  usage: GeminiUsageMetadata | null;
  outputWidth: number | null;
  outputHeight: number | null;
}

function parseStudioMeta(jobPayload: string | undefined): ParsedStudioMeta {
  const empty: ParsedStudioMeta = {
    thinkingLevel: null,
    includeThoughts: false,
    googleSearch: false,
    systemInstruction: '',
    negativePrompt: '',
    seed: null,
    grounding: null,
    usage: null,
    outputWidth: null,
    outputHeight: null,
  };
  if (!jobPayload) return empty;
  try {
    const parsed = JSON.parse(jobPayload) as Record<string, unknown>;
    const meta = (parsed.geminiStudio && typeof parsed.geminiStudio === 'object'
      ? parsed.geminiStudio
      : parsed) as Record<string, unknown>;
    const rawLevel = meta.thinkingLevel ?? meta.geminiThinkingLevel;
    const thinkingLevel = typeof rawLevel === 'string' && GEMINI_STUDIO_VALID_THINKING_LEVELS.includes(rawLevel as GeminiThinkingLevel)
      ? (rawLevel as GeminiThinkingLevel)
      : null;
    const includeThoughts = meta.includeThoughts === true || meta.geminiIncludeThoughts === true;
    const googleSearch = meta.googleSearch === true || meta.geminiGoogleSearch === true;
    const rawSystem = meta.systemInstruction ?? meta.geminiSystemInstruction;
    const systemInstruction = typeof rawSystem === 'string' ? rawSystem : '';
    const rawNeg = meta.negativePrompt ?? meta.negPrompt;
    const negativePrompt = typeof rawNeg === 'string' ? rawNeg : '';
    const rawSeed = meta.seed;
    const seed = typeof rawSeed === 'number' && Number.isInteger(rawSeed) ? rawSeed : null;
    const grounding = meta.grounding && typeof meta.grounding === 'object'
      ? (meta.grounding as GeminiGroundingMetadata)
      : null;
    const usage = meta.usage && typeof meta.usage === 'object'
      ? (meta.usage as GeminiUsageMetadata)
      : null;
    const outputWidth = typeof meta.outputWidth === 'number' && Number.isFinite(meta.outputWidth) ? meta.outputWidth : null;
    const outputHeight = typeof meta.outputHeight === 'number' && Number.isFinite(meta.outputHeight) ? meta.outputHeight : null;
    return {
      thinkingLevel,
      includeThoughts,
      googleSearch,
      systemInstruction,
      negativePrompt,
      seed,
      grounding,
      usage,
      outputWidth,
      outputHeight,
    };
  } catch {
    return empty;
  }
}

function normalizeStatus(value: string): GeminiStudioTurnView['status'] {
  return value === 'running' || value === 'completed' || value === 'failed' ? value : 'pending';
}

export function studioTurnView(turn: StudioTurnRecord): GeminiStudioTurnView {
  const generation = turn.generation;
  const unfinished = turn.status === 'pending' || turn.status === 'running';
  const status = normalizeStatus(unfinished && generation ? generation.status : turn.status);
  const completedImage = status === 'completed' && generation?.imageUrl ? generation : null;
  const progress = generationProgressFromDiagnostics(generation?.diagnostics);
  const meta = parseStudioMeta(generation?.jobPayload);
  const thoughtText = thoughtTextFromParts(parseStoredModelParts(turn.modelParts));
  const references = parseStoredReferences(turn.referenceImages).map(ref => ({
    url: withAccessToken(ref.url, ref.accessToken),
    role: ref.role ?? 'reference',
    ...(ref.label ? { label: ref.label } : {}),
  }));

  return {
    id: turn.id,
    parentTurnId: turn.parentTurnId,
    position: turn.position,
    userText: turn.userText,
    references,
    generationId: turn.generationId,
    status,
    phase: progress.phase ?? null,
    timings: progress.timings ?? null,
    imageUrl: completedImage ? imageUrlForAccess(completedImage) : null,
    thumbnailUrl: completedImage ? thumbnailUrlForAccess(completedImage) || null : null,
    outputWidth: completedImage ? (meta.outputWidth ?? (completedImage.width || null)) : null,
    outputHeight: completedImage ? (meta.outputHeight ?? (completedImage.height || null)) : null,
    durationMs: completedImage && completedImage.duration > 0 ? completedImage.duration : null,
    modelText: turn.modelText,
    thoughtText,
    grounding: meta.grounding,
    usage: meta.usage,
    thinkingLevel: meta.thinkingLevel,
    includeThoughts: meta.includeThoughts,
    googleSearch: meta.googleSearch,
    systemInstruction: meta.systemInstruction,
    negativePrompt: meta.negativePrompt,
    seed: meta.seed,
    error: turn.error || (status === 'failed' ? generation?.error || '生成失败' : ''),
    kept: generation?.lifecycle === 'kept',
    aspectRatio: turn.aspectRatio,
    imageSize: turn.imageSize,
    createdAt: turn.createdAt.toISOString(),
    completedAt: turn.completedAt?.toISOString() ?? null,
  };
}

async function providerLabelMap(providers: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(providers.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await prisma.apiConfig.findMany({
    where: { provider: { in: unique } },
    select: { provider: true, displayName: true },
  });
  return new Map(rows.map(row => [
    row.provider,
    row.displayName?.trim() || (row.provider === 'gemini' ? 'Google Gemini' : row.provider),
  ]));
}

function studioSessionView(session: StudioSessionRecord, labels: Map<string, string>): GeminiStudioSessionView {
  const cover = session.turns[0]?.generation;
  const profile = geminiModelProfile(session.model);
  return {
    id: session.id,
    title: session.title,
    provider: session.provider,
    providerLabel: labels.get(session.provider) || (session.provider === 'gemini' ? 'Google Gemini' : session.provider),
    model: session.model,
    modelBadge: profile.badge,
    aspectRatio: session.aspectRatio,
    imageSize: session.imageSize,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
    turnCount: session._count.turns,
    coverUrl: cover?.thumbnailUrl ? thumbnailUrlForAccess(cover) : null,
  };
}

async function findOwnedStudioSession(userId: string, sessionId: string): Promise<StudioSessionRecord> {
  const session = await withDatabaseRetry('Load Gemini studio session', () => prisma.imageChatSession.findFirst({
    where: { id: sessionId, userId },
    select: STUDIO_SESSION_SELECT,
  }));
  if (!session) throw new HttpError(404, '会话不存在或已删除');
  return session;
}

export async function listGeminiStudioSessions(userId: string, limit = 50): Promise<GeminiStudioSessionView[]> {
  const sessions = await withDatabaseRetry('List Gemini studio sessions', () => prisma.imageChatSession.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
    take: Math.max(1, Math.min(100, limit)),
    select: STUDIO_SESSION_SELECT,
  }));
  const labels = await providerLabelMap(sessions.map(item => item.provider));
  return sessions.map(item => studioSessionView(item, labels));
}

export async function createGeminiStudioSession(
  userId: string,
  input: CreateGeminiStudioSessionInput,
): Promise<GeminiStudioSessionView> {
  const option = await requireStudioModel(input.provider, input.model);
  const aspectRatio = input.aspectRatio ?? '1:1';
  if (!option.supportedRatios.includes(aspectRatio)) {
    throw new HttpError(400, `模型 ${option.model} 不支持比例 ${aspectRatio}`);
  }
  const defaultSize: GeminiImageSize = option.supportedSizes.includes('2K') ? '2K' : option.supportedSizes[0];
  const imageSize = input.imageSize ?? defaultSize;
  if (!option.supportedSizes.includes(imageSize)) {
    throw new HttpError(400, `模型 ${option.model} 不支持分辨率 ${imageSize}`);
  }
  const session = await withDatabaseRetry('Create Gemini studio session', () => prisma.imageChatSession.create({
    data: {
      userId,
      provider: option.provider,
      model: option.model,
      title: (input.title ?? '').trim().slice(0, GEMINI_STUDIO_MAX_TITLE_LENGTH),
      aspectRatio,
      imageSize,
    },
    select: STUDIO_SESSION_SELECT,
  }));
  const labels = new Map([[option.provider, option.providerLabel]]);
  return studioSessionView(session, labels);
}

export async function getGeminiStudioSession(userId: string, sessionId: string): Promise<GeminiStudioSessionDetail> {
  const session = await findOwnedStudioSession(userId, sessionId);
  await prisma.imageChatTurn.updateMany({
    where: { sessionId, status: 'pending', generationId: null, createdAt: { lt: new Date(Date.now() - 120_000) } },
    data: { status: 'failed', error: '提交未完成，请重新发送这一轮', completedAt: new Date() },
  });
  const [turns, labels] = await Promise.all([
    withDatabaseRetry('Load Gemini studio turns', () => prisma.imageChatTurn.findMany({
      where: { sessionId },
      orderBy: { position: 'asc' },
      select: STUDIO_TURN_SELECT,
    })),
    providerLabelMap([session.provider]),
  ]);
  return {
    session: studioSessionView(session, labels),
    turns: turns.map(studioTurnView),
  };
}

export async function updateGeminiStudioSession(
  userId: string,
  sessionId: string,
  input: UpdateGeminiStudioSessionInput,
): Promise<GeminiStudioSessionView> {
  const current = await findOwnedStudioSession(userId, sessionId);
  const option = input.model !== undefined || input.provider !== undefined
    ? await requireStudioModel(input.provider ?? current.provider, input.model ?? current.model)
    : null;
  const effectiveProfile = option ?? geminiModelProfile(current.model);
  if (input.aspectRatio !== undefined && !effectiveProfile.supportedRatios.includes(input.aspectRatio)) {
    throw new HttpError(400, `当前模型不支持比例 ${input.aspectRatio}`);
  }
  if (input.imageSize !== undefined && !effectiveProfile.supportedSizes.includes(input.imageSize)) {
    throw new HttpError(400, `当前模型不支持分辨率 ${input.imageSize}`);
  }
  const clampedAspectRatio = option && input.aspectRatio === undefined
    && !(effectiveProfile.supportedRatios as readonly string[]).includes(current.aspectRatio)
    ? effectiveProfile.supportedRatios[0]
    : undefined;
  const clampedImageSize = option && input.imageSize === undefined
    && !(effectiveProfile.supportedSizes as readonly string[]).includes(current.imageSize)
    ? effectiveProfile.supportedSizes[effectiveProfile.supportedSizes.length - 1]
    : undefined;
  const nextAspectRatio = input.aspectRatio ?? clampedAspectRatio;
  const nextImageSize = input.imageSize ?? clampedImageSize;
  const session = await withDatabaseRetry('Update Gemini studio session', () => prisma.imageChatSession.update({
    where: { id: current.id },
    data: {
      ...(input.title !== undefined ? { title: input.title.trim().slice(0, GEMINI_STUDIO_MAX_TITLE_LENGTH) } : {}),
      ...(option ? { provider: option.provider, model: option.model } : {}),
      ...(nextAspectRatio !== undefined ? { aspectRatio: nextAspectRatio } : {}),
      ...(nextImageSize !== undefined ? { imageSize: nextImageSize } : {}),
    },
    select: STUDIO_SESSION_SELECT,
  }));
  const labels = await providerLabelMap([session.provider]);
  return studioSessionView(session, labels);
}

export async function deleteGeminiStudioSession(userId: string, sessionId: string): Promise<void> {
  await deleteImageChatSession(userId, sessionId);
}

export async function getGeminiStudioTurn(
  userId: string,
  sessionId: string,
  turnId: string,
): Promise<GeminiStudioTurnView> {
  const turn = await withDatabaseRetry('Load Gemini studio turn', () => prisma.imageChatTurn.findFirst({
    where: { id: turnId, sessionId, session: { userId } },
    select: STUDIO_TURN_SELECT,
  }));
  if (!turn) throw new HttpError(404, '未找到该生成轮次');
  return studioTurnView(turn);
}

async function resolveParentTurnId(sessionId: string, requested: string | null | undefined): Promise<string | null> {
  if (requested === null) return null;
  const parent = await withDatabaseRetry('Load Gemini studio parent turn', () => prisma.imageChatTurn.findFirst({
    where: requested === undefined ? { sessionId, status: 'completed' } : { sessionId, id: requested },
    orderBy: { position: 'desc' },
    select: { id: true, status: true },
  }));
  if (requested === undefined) return parent?.id ?? null;
  if (!parent) throw new HttpError(400, '要继续的那一轮不存在');
  if (parent.status !== 'completed') throw new HttpError(409, '只能从已经生成成功的图片继续');
  return parent.id;
}

async function resolveReferenceBytes(
  userId: string,
  items: GeminiStudioReferenceInput[],
): Promise<Array<{ mimeType: string; bytes: Buffer; role: GeminiReferenceRole; label?: string }>> {
  const stagedIds = items
    .map(item => item.referenceId)
    .filter((id): id is string => typeof id === 'string' && Boolean(id.trim()));
  const stagedList = stagedIds.length ? await loadStagedReferenceBuffers(userId, stagedIds) : [];
  const stagedById = new Map(stagedList.map(row => [row.id, row]));

  const resolved: Array<{ mimeType: string; bytes: Buffer; role: GeminiReferenceRole; label?: string }> = [];
  for (const item of items) {
    const role: GeminiReferenceRole = item.role && GEMINI_STUDIO_VALID_ROLES.includes(item.role) ? item.role : 'reference';
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 60) : undefined;
    if (item.referenceId) {
      const staged = stagedById.get(item.referenceId);
      if (!staged) throw new HttpError(404, '参考图已过期或不可用，请重新上传');
      resolved.push({ mimeType: staged.mime, bytes: staged.bytes, role, label });
      continue;
    }
    const source = item.dataUrl?.replace(/^data:image\/jpg;/i, 'data:image/jpeg;') || '';
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(source);
    if (!match) throw new HttpError(400, '参考图必须是 PNG、JPEG 或 WebP 图片');
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length || bytes.length > GEMINI_STUDIO_MAX_REFERENCE_BYTES) {
      throw new HttpError(400, '每张参考图必须小于 10 MB');
    }
    const metadata = await sharp(bytes, { limitInputPixels: 100_000_000, failOn: 'error' }).metadata()
      .catch(() => { throw new HttpError(400, '参考图内容无法识别'); });
    if (`image/${metadata.format}` !== match[1]) throw new HttpError(400, '参考图格式与内容不符');
    resolved.push({ mimeType: match[1], bytes, role, label });
  }
  return resolved;
}

export async function submitGeminiStudioTurn(
  userId: string,
  sessionId: string,
  input: SubmitGeminiStudioTurnInput,
  ipAddress: string,
): Promise<GeminiStudioTurnView> {
  const key = input.idempotencyKey?.trim();
  if (key && key.length > 128) throw new HttpError(400, 'idempotencyKey must contain at most 128 characters');
  if (key) {
    const existing = await prisma.generatedImage.findFirst({
      where: { userId, idempotencyKey: key },
      select: { imageChatTurn: { select: { ...STUDIO_TURN_SELECT, sessionId: true } } },
    });
    if (existing) {
      if (existing.imageChatTurn?.sessionId !== sessionId) {
        throw new HttpError(409, '该提交标识已用于其他任务，请重试');
      }
      return studioTurnView(existing.imageChatTurn);
    }
  }

  const session = await findOwnedStudioSession(userId, sessionId);
  const userText = (input.text || '').trim();
  if (!userText) throw new HttpError(400, '请输入提示词或改图指令');
  if (userText.length > GEMINI_STUDIO_MAX_TEXT_LENGTH) {
    throw new HttpError(400, `提示词不能超过 ${GEMINI_STUDIO_MAX_TEXT_LENGTH} 个字符`);
  }
  const negativePrompt = (input.negativePrompt || '').trim().slice(0, GEMINI_STUDIO_MAX_NEGATIVE_LENGTH);
  const systemInstruction = (input.systemInstruction || '').trim().slice(0, GEMINI_STUDIO_MAX_SYSTEM_LENGTH);
  const option = await requireStudioModel(session.provider, session.model);

  const rawRefs = input.references ?? [];
  if (rawRefs.length > option.maxReferences) {
    throw new HttpError(400, `当前模型单轮最多支持 ${option.maxReferences} 张参考图`);
  }

  const fallbackRatio: GeminiAspectRatio = isGeminiStudioAspectRatio(session.aspectRatio) && option.supportedRatios.includes(session.aspectRatio)
    ? session.aspectRatio
    : option.supportedRatios[0];
  const aspectRatio = input.aspectRatio ?? fallbackRatio;
  if (!option.supportedRatios.includes(aspectRatio)) {
    throw new HttpError(400, `当前模型不支持比例 ${aspectRatio}`);
  }

  const fallbackSize: GeminiImageSize = isGeminiStudioImageSize(session.imageSize) && option.supportedSizes.includes(session.imageSize)
    ? session.imageSize
    : option.supportedSizes[0];
  const imageSize = input.imageSize ?? fallbackSize;
  if (!option.supportedSizes.includes(imageSize)) {
    throw new HttpError(400, `当前模型不支持分辨率 ${imageSize}`);
  }

  const thinkingLevel = option.supportsThinking && input.thinkingLevel && GEMINI_STUDIO_VALID_THINKING_LEVELS.includes(input.thinkingLevel)
    ? input.thinkingLevel
    : undefined;
  const includeThoughts = option.supportsThinking && input.includeThoughts === true ? true : undefined;
  const googleSearch = option.supportsGoogleSearch && input.googleSearch === true ? true : undefined;
  const seed = typeof input.seed === 'number' && Number.isInteger(input.seed) && input.seed >= 0 && input.seed <= 2_147_483_647
    ? input.seed
    : undefined;

  const parentTurnId = await resolveParentTurnId(session.id, input.parentTurnId);
  const decodedRefs = await resolveReferenceBytes(userId, rawRefs);
  const { width, height } = geminiStudioNominalDimensions(aspectRatio, imageSize);
  const sessionTitle = session.title ? null : userText.slice(0, 40);

  const root = getUploadDirectory();
  const storedReferences: StoredImageChatReference[] = [];
  let turnId: string | undefined;
  try {
    for (const ref of decodedRefs) {
      const url = await saveImageChatImage(session.id, ref.mimeType, ref.bytes, root);
      storedReferences.push({
        url,
        mimeType: ref.mimeType,
        accessToken: randomUUID(),
        ...(ref.role !== 'reference' ? { role: ref.role } : {}),
        ...(ref.label ? { label: ref.label } : {}),
      });
    }

    const turn = await withDatabaseRetry('Create Gemini studio turn', () => prisma.$transaction(async tx => {
      await tx.imageChatSession.update({
        where: { id: session.id },
        data: { updatedAt: new Date(), aspectRatio, imageSize },
      });
      if (sessionTitle) {
        await tx.imageChatSession.updateMany({
          where: { id: session.id, title: '' },
          data: { title: sessionTitle },
        });
      }
      const last = await tx.imageChatTurn.findFirst({
        where: { sessionId: session.id },
        orderBy: { position: 'desc' },
        select: { position: true },
      });
      return tx.imageChatTurn.create({
        data: {
          sessionId: session.id,
          parentTurnId,
          position: (last?.position ?? 0) + 1,
          userText,
          referenceImages: JSON.stringify(storedReferences),
          aspectRatio,
          imageSize,
        },
        select: { id: true },
      });
    }));
    turnId = turn.id;

    const generation = await generateImage({
      prompt: userText,
      negPrompt: negativePrompt,
      provider: option.provider,
      model: option.model,
      style: 'default',
      width,
      height,
      quality: 'standard',
      seed,
      chatTurnId: turn.id,
      ...(thinkingLevel ? { geminiThinkingLevel: thinkingLevel } : {}),
      ...(includeThoughts !== undefined ? { geminiIncludeThoughts: includeThoughts } : {}),
      ...(googleSearch !== undefined ? { geminiGoogleSearch: googleSearch } : {}),
      ...(systemInstruction ? { geminiSystemInstruction: systemInstruction } : {}),
      idempotencyKey: key,
    }, ipAddress, userId, { action: 'gemini-studio' });

    const linked = await prisma.imageChatTurn.findUnique({
      where: { generationId: generation.id },
      select: { ...STUDIO_TURN_SELECT, sessionId: true },
    });
    if (!linked || linked.sessionId !== session.id) {
      throw new HttpError(409, '该提交标识已用于其他任务，请重试');
    }
    if (linked.id !== turn.id) {
      await prisma.imageChatTurn.delete({ where: { id: turn.id } });
      await getImageStorage(root).remove(storedReferences.map(image => image.url));
    }
    return studioTurnView(linked);
  } catch (error) {
    if (turnId) {
      const linked = await prisma.imageChatTurn.findUnique({
        where: { id: turnId },
        select: STUDIO_TURN_SELECT,
      });
      if (linked?.generationId) return studioTurnView(linked);
      await prisma.imageChatTurn.updateMany({
        where: { id: turnId, generationId: null, status: 'pending' },
        data: {
          status: 'failed',
          error: error instanceof Error ? error.message : '提交失败',
          completedAt: new Date(),
        },
      });
    } else {
      await getImageStorage(root).remove(storedReferences.map(image => image.url));
    }
    throw error;
  }
}
