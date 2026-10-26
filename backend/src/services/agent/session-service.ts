import { ATTACHMENT_META_SELECT, attachmentView, type ChatAttachmentView } from '../chatAttachments';
import { reconcileAgentTurns } from './runtime';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { isLogicalProvider } from '../logicalProvider';
import { logger } from '../../utils/logger';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { languageModelLabel, loadLanguageModelConfig, resolveLanguageModel, type LanguageModelConfig } from '../languageModelConfig';
import { keepAgentImages, readAgentImageSnapshots } from './image-tool';
import type { AgentImageStatus } from './tool-parser';
import { AGENT_MAX_TITLE_LENGTH, AGENT_SESSION_LIST_LIMIT, type AgentLanguageModelOption, type AgentModelCatalog, type AgentChatSessionView, type AgentChatSessionDetail, type AgentChatMessageView, type AgentMessageStatus } from './contracts';
function modelOptions(config: LanguageModelConfig): AgentLanguageModelOption[] {
  return Object.entries(config.bindings).map(([value, binding]) => ({
    value,
    label: languageModelLabel(binding),
    provider: binding.provider,
    model: binding.model,
  }));
}

/** 可选语言模型列表；未配置时返回空列表而不是抛错，前端据此显示引导文案。 */
export async function listAgentModels(): Promise<AgentModelCatalog> {
  const imageCatalog = await loadImageToolModelsSafe();
  const images = { imageModels: imageCatalog.models, defaultImageModel: imageCatalog.defaultModel || null, ...(imageCatalog.error ? { imageModelsError: imageCatalog.error } : {}) };
  try {
    const config = await loadLanguageModelConfig();
    return { defaultModel: config.model, items: modelOptions(config), ...images };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 400) {
      return { defaultModel: '', items: [], ...images };
    }
    throw error;
  }
}

export async function loadLanguageConfigOrThrow(): Promise<LanguageModelConfig> {
  try {
    return await loadLanguageModelConfig();
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 400) {
      throw new HttpError(400, '管理员还没有配置可用的语言模型，请先在「API 配置 → 语言模型」中填写 API Key 与 Base URL');
    }
    throw error;
  }
}

// ─── 会话 ────────────────────────────────────────────────────────────────────

const SESSION_SELECT = {
  id: true,
  title: true,
  provider: true,
  model: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { messages: true } },
  messages: {
    orderBy: { position: 'desc' },
    take: 1,
    select: { content: true, role: true },
  },
} as const;

interface SessionRecord {
  id: string;
  title: string;
  provider: string;
  model: string;
  createdAt: Date;
  updatedAt: Date;
  _count: { messages: number };
  messages: Array<{ content: string; role: string }>;
}

function sessionView(session: SessionRecord): AgentChatSessionView {
  const last = session.messages[0];
  const preview = last ? last.content.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  return {
    id: session.id,
    title: session.title,
    provider: session.provider,
    model: session.model,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
    messageCount: session._count.messages,
    lastMessagePreview: preview,
  };
}

export async function findOwnedSession(userId: string, sessionId: string): Promise<SessionRecord> {
  const session = await withDatabaseRetry('Load agent chat session', () => prisma.agentChatSession.findFirst({
    where: { id: sessionId, userId },
    select: SESSION_SELECT,
  }));
  if (!session) throw new HttpError(404, '会话不存在或已删除');
  return session;
}

export async function listAgentSessions(userId: string, limit = AGENT_SESSION_LIST_LIMIT): Promise<AgentChatSessionView[]> {
  const sessions = await withDatabaseRetry('List agent chat sessions', () => prisma.agentChatSession.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
    take: Math.max(1, Math.min(100, limit)),
    select: SESSION_SELECT,
  }));
  return sessions.map(sessionView);
}

export interface CreateAgentSessionInput {
  provider?: string;
  model?: string;
  title?: string;
}

export async function createAgentSession(userId: string, input: CreateAgentSessionInput): Promise<AgentChatSessionView> {
  const config = await loadLanguageConfigOrThrow();
  const resolved = resolveLanguageModel(config, input.model || input.provider || undefined);
  const session = await withDatabaseRetry('Create agent chat session', () => prisma.agentChatSession.create({
    data: {
      userId,
      title: (input.title ?? '').trim().slice(0, AGENT_MAX_TITLE_LENGTH),
      provider: resolved.selection,
      model: resolved.model,
    },
    select: SESSION_SELECT,
  }));
  return sessionView(session);
}

export interface UpdateAgentSessionInput {
  title?: string;
  provider?: string;
  model?: string;
}

export async function updateAgentSession(userId: string, sessionId: string, input: UpdateAgentSessionInput): Promise<AgentChatSessionView> {
  const current = await findOwnedSession(userId, sessionId);
  let next: { provider: string; model: string } | null = null;
  if (input.model !== undefined || input.provider !== undefined) {
    const config = await loadLanguageConfigOrThrow();
    const resolved = resolveLanguageModel(config, input.model || input.provider);
    next = { provider: resolved.selection, model: resolved.model };
  }
  const session = await withDatabaseRetry('Update agent chat session', () => prisma.agentChatSession.update({
    where: { id: current.id },
    data: {
      ...(input.title !== undefined ? { title: input.title.trim().slice(0, AGENT_MAX_TITLE_LENGTH) } : {}),
      ...(next ?? {}),
    },
    select: SESSION_SELECT,
  }));
  return sessionView(session);
}

/** 删除会话：消息与图片行随外键级联删除，已生成的图片仍留在图库里。 */
export async function deleteAgentSession(userId: string, sessionId: string): Promise<void> {
  const session = await findOwnedSession(userId, sessionId);
  await withDatabaseRetry('Delete agent chat session', () => prisma.agentChatSession.delete({ where: { id: session.id } }));
}

// ─── 消息读取 ────────────────────────────────────────────────────────────────

export const MESSAGE_SELECT = {
  attachments: { select: ATTACHMENT_META_SELECT, orderBy: { createdAt: 'asc' } },
  id: true,
  role: true,
  content: true,
  status: true,
  error: true,
  imageCount: true,
  provider: true,
  model: true,
  position: true,
  createdAt: true,
  completedAt: true,
  updatedAt: true,
  cancelRequestedAt: true,
  images: {
    orderBy: { position: 'asc' },
    select: { id: true, position: true, prompt: true, status: true, error: true, generationId: true },
  },
} as const;

export interface MessageRecord {
  attachments?: ChatAttachmentView[];
  id: string;
  role: string;
  content: string;
  status: string;
  error: string;
  imageCount: number;
  provider: string;
  model: string;
  position: number;
  createdAt: Date;
  completedAt: Date | null;
  updatedAt?: Date;
  images: Array<{
    id: string;
    position: number;
    prompt: string;
    status: string;
    error: string;
    generationId: string | null;
  }>;
}

export function normalizeMessageStatus(value: string): AgentMessageStatus {
  return value === 'pending' || value === 'streaming' || value === 'failed' || value === 'cancelled'
    ? value
    : 'completed';
}

/** 图片状态词汇与消息不同（有 running、没有 streaming），必须分开归一化。 */
function normalizeImageStatus(value: string): AgentImageStatus {
  return value === 'running' || value === 'completed' || value === 'failed' ? value : 'pending';
}

/** 把一批消息记录转成视图；图片状态一次批量取回，避免每张图各查一次。 */
export async function messageViews(messages: MessageRecord[], ownerUserId: string): Promise<AgentChatMessageView[]> {
  const allImages = messages.flatMap(message => message.images);
  const snapshots = await readAgentImageSnapshots(allImages, ownerUserId);
  const byImageId = new Map(snapshots.map(snapshot => [snapshot.id, snapshot]));

  return messages.map(message => ({
    id: message.id,
    role: message.role === 'user' ? 'user' : 'assistant',
    content: message.content,
    status: normalizeMessageStatus(message.status),
    error: message.error,
    attachments: (message.attachments || []).map(attachmentView),
    images: message.images.map(image => {
      const snapshot = byImageId.get(image.id);
      return {
        id: image.id,
        position: image.position,
        status: snapshot?.status ?? normalizeImageStatus(image.status),
        prompt: snapshot?.prompt ?? image.prompt,
        imageUrl: snapshot?.imageUrl ?? null,
        thumbnailUrl: snapshot?.thumbnailUrl ?? null,
        error: snapshot?.error ?? image.error,
        generationId: snapshot?.generationId ?? image.generationId,
      };
    }),
    imageCount: message.imageCount,
    provider: message.provider,
    model: message.model,
    createdAt: message.createdAt.toISOString(),
    completedAt: message.completedAt?.toISOString() ?? null,
    updatedAt: message.updatedAt?.toISOString(),
  }));
}

/**
 * 惰性修正：进程在流式中途退出会留下永久 streaming 的消息，读取时把它们标为 failed，
 * 其下没有生成任务的占位图同步标失败。这样用户不必等超时就能重发。
 */
/** 自愈：已完成但仍是 active 的图片补一次保活（覆盖进程重启窗口）。 */
async function reconcileKeptImages(userId: string, generationIds: string[]): Promise<void> {
  if (generationIds.length === 0) return;
  await keepAgentImages(userId, generationIds);
}

export async function getAgentSession(userId: string, sessionId: string): Promise<AgentChatSessionDetail> {
  const session = await findOwnedSession(userId, sessionId);
  await reconcileAgentTurns(session.id);

  const records = await withDatabaseRetry('Load agent chat messages', () => prisma.agentChatMessage.findMany({
    where: { sessionId: session.id },
    orderBy: { position: 'asc' },
    select: MESSAGE_SELECT,
  }));

  const messages = await messageViews(records as MessageRecord[], userId);
  const completedGenerationIds = messages
    .flatMap(message => message.images)
    .filter(image => image.status === 'completed' && image.generationId)
    .map(image => image.generationId as string);
  await reconcileKeptImages(userId, completedGenerationIds);

  const { models } = await loadImageToolModelsSafe();
  return {
    session: sessionView(session),
    messages,
    imageModels: models,
  };
}

async function loadImageToolModelsSafe(): Promise<{ models: Array<{ provider: string; model: string; label: string }>; defaultModel?: { provider: string; model: string; label: string }; error?: string }> {
  try {
    const catalog = await import('../imageModelCatalog').then(module => module.loadImageToolModels());
    const usable = catalog.models.filter(model => (model.textToImage || model.imageToImage) && !isLogicalProvider(model.provider));
    const selected = usable.find(model => model.id === catalog.defaultModel) || usable[0];
    const option = (model: typeof usable[number]) => ({ provider: model.provider, model: model.model, label: model.name });
    return { models: usable.map(option), ...(selected ? { defaultModel: option(selected) } : {}) };
  } catch (error) {
    logger.warn('[agent] 绘图模型目录暂不可用');
    return { models: [], error: '生图模型列表暂不可用，请重试' };
  }
}
