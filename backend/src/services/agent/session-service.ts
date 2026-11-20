import { readAgentTrace } from './message-state';
import { ATTACHMENT_META_SELECT, attachmentView, type ChatAttachmentView } from '../chatAttachments';
import { reconcileAgentTurns } from './runtime';
import { prisma } from '../../utils/prisma';
import { requestFingerprint } from '../requestFingerprint';
import { HttpError } from '../../utils/httpError';
import { isLogicalProvider } from '../logicalProvider';
import { logger } from '../../utils/logger';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { languageModelLabel, loadLanguageModelConfig, resolveLanguageModel, type LanguageModelConfig } from '../languageModelConfig';
import { keepAgentImages, readAgentImageSnapshots } from './image-tool';
import type { AgentImageStatus } from './tool-parser';
import { AGENT_MAX_TITLE_LENGTH, AGENT_SESSION_LIST_LIMIT, type AgentLanguageModelOption, type AgentModelCatalog, type AgentChatSessionView, type AgentChatSessionDetail, type AgentChatMessageView, type AgentMessageStatus, type AgentBranchInfo } from './contracts';
function modelOptions(config: LanguageModelConfig): AgentLanguageModelOption[] {
  return Object.entries(config.bindings).map(([value, binding]) => ({
    value,
    label: languageModelLabel(binding),
    provider: binding.provider,
    model: binding.model,
    capabilities: binding.capabilities,
    capabilityVerification: binding.capabilityVerification,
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

export async function agentSessionVersions(userId:string, sessionId:string) {
  const session=await prisma.agentChatSession.findFirst({where:{id:sessionId,userId},select:{updatedAt:true}});
  if (!session) throw new HttpError(404,'会话不存在');
  const messages=await prisma.agentChatMessage.findMany({where:{sessionId},orderBy:{position:'desc'},take:50,select:{id:true,revision:true}});
  return { updatedAt:session.updatedAt.toISOString(), messages };
}

/** Scope every notification to its owner. Include the preceding user message on another tab's new turn. */
export async function changedAgentMessages(userId:string, sessionId:string, ids:string[], seen: Map<string,number>) {
  const versions = await prisma.agentChatMessage.findMany({where:{sessionId, session:{userId}, id:{in:ids}},select:{id:true,revision:true,position:true}});
  const positions = versions.filter(r=>seen.get(r.id)!==r.revision).flatMap(r=>[r.position,r.position-1]);
  if (!positions.length) return [];
  const records = await prisma.agentChatMessage.findMany({where:{sessionId,session:{userId},position:{in:positions}},orderBy:{position:'asc'},select:MESSAGE_SELECT});
  const messages=await messageViews(records,userId);
  for (const m of messages) seen.set(m.id,m.revision);
  if (seen.size>256) for (const key of [...seen.keys()].slice(0,seen.size-128)) seen.delete(key);
  return messages;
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
  branchMeta: true,
  branchRequestHash: true,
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
  branchMeta?: string;
  branchRequestHash?: string | null;
  createdAt: Date;
  updatedAt: Date;
  _count: { messages: number };
  messages: Array<{ content: string; role: string }>;
}

const BRANCH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function branchInfo(session: SessionRecord, userId: string): Promise<AgentBranchInfo | undefined> {
  if (!session.branchMeta || !session.branchRequestHash) return undefined;
  let meta: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(session.branchMeta);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    meta = parsed as Record<string, unknown>;
  } catch { return undefined; }
  if (meta.version !== 1 || meta.ownerId !== userId
    || typeof meta.sourceSessionId !== 'string' || !BRANCH_UUID.test(meta.sourceSessionId)
    || typeof meta.sourceMessageId !== 'string' || !BRANCH_UUID.test(meta.sourceMessageId)
    || typeof meta.mode !== 'string' || !['continue', 'retry', 'edit'].includes(meta.mode)
    || typeof meta.createdAt !== 'string' || !Number.isFinite(Date.parse(meta.createdAt))
    || typeof meta.hasSourceImages !== 'boolean'
    || !Number.isSafeInteger(meta.prefixCount) || Number(meta.prefixCount) < 0 || Number(meta.prefixCount) > 500
    || (meta.expectedRevision !== undefined && (!Number.isSafeInteger(meta.expectedRevision) || Number(meta.expectedRevision) < 0))) return undefined;
  // 来源信息必须与创建时的同归属请求指纹一致；源删除不使已建分支失效。
  if (session.branchRequestHash !== requestFingerprint({ version: 1, userId, sourceSessionId: meta.sourceSessionId, sourceMessageId: meta.sourceMessageId, mode: meta.mode, expectedRevision: meta.expectedRevision })) return undefined;
  // 来源仍存在时再次确认归属；已删除来源允许保留安全 ID 供前端说明来源已删除。
  const sourceOwner = await prisma.agentChatSession.findUnique({ where: { id: meta.sourceSessionId }, select: { userId: true } });
  if (sourceOwner && sourceOwner.userId !== userId) return undefined;
  const info: AgentBranchInfo = {
    sourceSessionId: meta.sourceSessionId,
    sourceMessageId: meta.sourceMessageId,
    mode: meta.mode as AgentBranchInfo['mode'],
    createdAt: new Date(meta.createdAt).toISOString(),
    hasSourceImages: meta.hasSourceImages,
  };
  if (session._count.messages !== meta.prefixCount || typeof meta.draftContent !== 'string') return info;
  if (!Array.isArray(meta.draftAttachmentIds) || meta.draftAttachmentIds.length > 4
    || meta.draftAttachmentIds.some(id => typeof id !== 'string' || !BRANCH_UUID.test(id))
    || new Set(meta.draftAttachmentIds).size !== meta.draftAttachmentIds.length) return info;
  const ids = meta.draftAttachmentIds as string[];
  const attachments = ids.length ? await prisma.chatAttachment.findMany({ where: { userId, id: { in: ids } }, select: ATTACHMENT_META_SELECT }) : [];
  const byId = new Map(attachments.map(attachment => [attachment.id, attachment]));
  if (ids.some(id => !byId.has(id))) return info;
  info.draft = { content: meta.draftContent, attachments: ids.map(id => attachmentView(byId.get(id)!)) };
  return info;
}

function sessionView(session: SessionRecord, branch?: AgentBranchInfo): AgentChatSessionView {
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
    ...(branch ? { branch } : {}),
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
  return Promise.all(sessions.map(async session => sessionView(session, await branchInfo(session, userId))));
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
  return sessionView(session, await branchInfo(session, userId));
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
  revision: true,
  textOffset: true,
  trace: true,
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
  revision?: number;
  textOffset?: number;
  trace?: string;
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
  // 图片缓存关联可能推进父消息版本，快照必须读取关联后的权威水位。
  const currentStates = allImages.length ? await prisma.agentChatMessage.findMany({ where: { id: { in: messages.map(message => message.id) }, session: { userId: ownerUserId } }, select: { id: true, revision: true, textOffset: true, content: true, trace: true, status: true, error: true } }) : [];
  const states = new Map(currentStates.map(state => [state.id, state]));

  return messages.map(original => {
    const message = { ...original, ...states.get(original.id) };
    const trace = readAgentTrace(message.trace);
    return ({

    id: message.id, position: message.position,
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
    revision: message.revision ?? 0,
    textOffset: message.textOffset ?? 0,
    offsetUnit: 'utf16',
    sources: trace.sources,
    activities: ['pending', 'streaming'].includes(message.status) ? trace.activities : [],
    publicSummaries: trace.publicSummaries,
    ...(trace.cancel ? { cancel: trace.cancel } : {}),
    });
  });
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

export async function getAgentSession(userId: string, sessionId: string, before?: number): Promise<AgentChatSessionDetail> {
  const session = await findOwnedSession(userId, sessionId);
  await reconcileAgentTurns(session.id);

  const records = await withDatabaseRetry('Load agent chat messages', () => prisma.agentChatMessage.findMany({
    where: { sessionId: session.id, ...(before !== undefined ? {position:{lt:before}} : {}) },
    orderBy: { position: 'desc' }, take:51,
    select: MESSAGE_SELECT,
  }));

  const page = records.slice(0,50).sort((a,b)=>a.position-b.position);
  const messages = await messageViews(page as MessageRecord[], userId);
  const completedGenerationIds = messages
    .flatMap(message => message.images)
    .filter(image => image.status === 'completed' && image.generationId)
    .map(image => image.generationId as string);
  await reconcileKeptImages(userId, completedGenerationIds);

  const { models } = await loadImageToolModelsSafe();
  return {
    olderCursor: records.length>50 ? page[0].position : null,
    session: sessionView(session, await branchInfo(session, userId)),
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
  } catch {
    logger.warn('[agent] 绘图模型目录暂不可用');
    return { models: [], error: '生图模型列表暂不可用，请重试' };
  }
}
