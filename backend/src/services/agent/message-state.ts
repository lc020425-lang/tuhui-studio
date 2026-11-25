import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { isSafeSourceUrl, type ReplySource } from './reply-sources';
import type { AgentCancelSummary, AgentSourceType, AgentTrace } from './contracts';

export function readAgentTrace(value: string | null | undefined): AgentTrace {
  const empty: AgentTrace = { version: 1, activities: [], sources: [], publicSummaries: [], sourceEvents: [] };
  if (!value) return empty;
  try {
    const parsed: unknown = JSON.parse(value);
    // 旧数组不具有权威事件时间或版本，不补造来源证据。
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const trace = parsed as Partial<AgentTrace>;
    if (trace.version !== 1) return empty;
    return {
      version: 1,
      activities: Array.isArray(trace.activities) ? trace.activities.filter(activity => activity && typeof activity.eventId === 'string' && typeof activity.observedAt === 'string' && ['waiting', 'thinking', 'searching', 'reading'].includes(activity.phase) && typeof activity.label === 'string') : [],
      sources: Array.isArray(trace.sources) ? trace.sources.filter(source => source && typeof source.id === 'string' && typeof source.observedAt === 'string' && typeof source.eventId === 'string' && typeof source.title === 'string' && ['provider_search', 'provider_summary', 'application_search', 'text_link'].includes(source.type) && typeof source.url === 'string' && isSafeSourceUrl(source.url)) : [],
      publicSummaries: Array.isArray(trace.publicSummaries) ? trace.publicSummaries.filter(summary => summary?.type === 'publicSummary' && typeof summary.text === 'string' && typeof summary.observedAt === 'string') : [],
      sourceEvents: Array.isArray(trace.sourceEvents) ? trace.sourceEvents.filter(event => event && typeof event.eventId === 'string' && typeof event.sourceId === 'string' && typeof event.observedAt === 'string' && ['provider_search', 'provider_summary', 'application_search', 'text_link'].includes(event.type)) : [],
      ...(trace.cancel ? { cancel: trace.cancel } : {}),
    };
  } catch { return empty; }
}

export function addTraceSource(trace: AgentTrace, source: ReplySource, type: AgentSourceType, eventId = randomUUID()): void {
  if (!isSafeSourceUrl(source.url)) return;
  const url = new URL(source.url).href;
  const observedAt = new Date().toISOString();
  let record = trace.sources.find(item => item.url === url);
  if (!record) {
    record = { id: randomUUID(), url, title: source.title || new URL(url).hostname, type, observedAt, eventId };
    trace.sources.push(record);
  }
  if (type === 'text_link' && trace.sourceEvents.some(event => event.sourceId === record.id && event.type === type)) return;
  if (!trace.sourceEvents.some(event => event.eventId === eventId && event.sourceId === record.id)) {
    trace.sourceEvents.push({ eventId, sourceId: record.id, observedAt, type });
  }
}

export function cancellationSummary(pendingImages: number | null): AgentCancelSummary {
  return {
    textStopped: true,
    unsubmittedStopped: true,
    acceptedImagesContinue: pendingImages === null ? 'unknown' : pendingImages > 0,
    reason: pendingImages === null ? 'accepted_image_count_unavailable' : pendingImages > 0 ? 'accepted_images_continue' : 'text_cancelled',
    pendingImages,
  };
}

export const MESSAGE_STATE_SELECT = { id: true, sessionId: true, content: true, status: true, error: true, imageCount: true, revision: true, textOffset: true, trace: true, cancelRequestedAt: true, leaseExpiresAt: true, createdAt: true } as const;
export type AgentMessageState = Prisma.AgentChatMessageGetPayload<{ select: typeof MESSAGE_STATE_SELECT }>;
type MessageMutation = (current: AgentMessageState) => Prisma.AgentChatMessageUpdateManyMutationInput | null;

/** 只有成功 CAS 的可见状态变更递增版本；lease 不走此入口。 */
export async function mutateAgentMessage(messageId: string, mutation: MessageMutation, tx?: Prisma.TransactionClient): Promise<AgentMessageState> {
  const db = tx ?? prisma;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const current = await db.agentChatMessage.findUnique({ where: { id: messageId }, select: MESSAGE_STATE_SELECT });
    if (!current) throw new HttpError(404, '消息不存在');
    const data = mutation(current);
    if (!data) return current;
    try {
      return await db.agentChatMessage.update({
        where: { id: messageId, revision: current.revision, status: current.status, cancelRequestedAt: current.cancelRequestedAt, leaseExpiresAt: current.leaseExpiresAt },
        data: { ...data, revision: { increment: 1 } },
        select: MESSAGE_STATE_SELECT,
      });
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'P2025') throw error;
    }
  }
  throw new HttpError(409, '消息状态已变化，请重新读取');
}

export async function synchronizeAgentGenerationWithSession(
  messageId: string,
  generationId: string,
): Promise<{ status: string; sessionId: string } | null> {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${messageId}, 0))::text`;
    // 同步期间阻止图片状态继续变更，避免读到running后覆盖稍后提交的completed。
    await tx.$queryRaw`SELECT "id" FROM "GeneratedImage" WHERE "id" = ${generationId} FOR SHARE`;
    const image = await tx.agentChatImage.findFirst({
      where: { messageId, generationId },
      select: {
        id: true, status: true,
        generation: { select: { status: true, userId: true } },
        message: { select: { role: true, sessionId: true, session: { select: { userId: true } } } },
      },
    });
    if (!image?.generation || image.message.role !== 'assistant' || image.generation.userId !== image.message.session.userId) return null;
    const status = image.generation.status;
    const sessionId = image.message.sessionId;
    if (!['pending', 'running', 'completed', 'failed'].includes(status)) return null;
    if (image.status === status) return { status, sessionId };
    if (['completed', 'failed'].includes(image.status) || image.status === 'running' && status === 'pending') return null;
    const changed = await tx.agentChatImage.updateMany({
      where: { id: image.id, messageId, generationId, status: image.status },
      data: { status },
    });
    if (!changed.count) return null;
    await mutateAgentMessage(messageId, () => ({ imageCount: { increment: 0 } }), tx);
    return { status, sessionId };
  });
}

export async function synchronizeAgentGeneration(messageId: string, generationId: string): Promise<string | null> {
  const result = await synchronizeAgentGenerationWithSession(messageId, generationId);
  return result?.status ?? null;
}

export function isActiveMessage(message: Pick<AgentMessageState, 'status' | 'cancelRequestedAt'>): boolean {
  return ['pending', 'streaming'].includes(message.status) && !message.cancelRequestedAt;
}
