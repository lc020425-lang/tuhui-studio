import { randomUUID } from 'node:crypto';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { requestFingerprint } from '../requestFingerprint';
import { readAgentTrace } from './message-state';
import { getAgentSession } from './session-service';
import type { AgentBranchInfo, AgentChatSessionDetail } from './contracts';

const MAX_BRANCH_MESSAGES = 500;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);

export interface CreateAgentBranchInput {
  sourceMessageId: string;
  mode: AgentBranchInfo['mode'];
  requestId: string;
  expectedRevision?: number;
}

/** 只复制历史文字和同归属附件关联；重试草稿不会自动受理新的上游任务。 */
export async function createAgentBranch(userId: string, sourceSessionId: string, input: CreateAgentBranchInput): Promise<AgentChatSessionDetail> {
  const requestHash = requestFingerprint({
    version: 1, userId, sourceSessionId, sourceMessageId: input.sourceMessageId,
    mode: input.mode, expectedRevision: input.expectedRevision,
  });
  const priorWhere = { userId_branchRequestKey: { userId, branchRequestKey: input.requestId } };
  const priorId = (prior: { id: string; branchRequestHash: string | null }): string => {
    if (prior.branchRequestHash !== requestHash) throw new HttpError(409, '同一分支请求标识的参数不同，请使用新的请求标识');
    return prior.id;
  };
  // 先检查同归属幂等记录，允许源会话已删除后的响应重放。
  const prior = await prisma.agentChatSession.findUnique({ where: priorWhere, select: { id: true, branchRequestHash: true } });
  if (prior) return getAgentSession(userId, priorId(prior));

  let branchId: string;
  try {
    branchId = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${sourceSessionId}, 0))::text`;
      const existing = await tx.agentChatSession.findUnique({ where: priorWhere, select: { id: true, branchRequestHash: true } });
      if (existing) return priorId(existing);
      const source = await tx.agentChatSession.findFirst({
        where: { id: sourceSessionId, userId },
        select: { id: true, title: true, provider: true, model: true },
      });
      if (!source) throw new HttpError(404, '会话不存在或已删除');
      const target = await tx.agentChatMessage.findFirst({
        where: { id: input.sourceMessageId, sessionId: source.id },
        select: { id: true, position: true, role: true, status: true, revision: true },
      });
      if (!target) throw new HttpError(404, '消息不存在或不属于该会话');
      if (input.expectedRevision !== undefined && input.expectedRevision !== target.revision) throw new HttpError(409, '消息版本已变化，请重新读取后操作');
      if (!TERMINAL_STATUSES.has(target.status)) throw new HttpError(409, '消息仍在处理中，暂不能创建分支');
      if (input.mode === 'retry' && (target.role !== 'assistant' || !['failed', 'cancelled'].includes(target.status))) throw new HttpError(409, '只能重试失败或已取消的助手消息');
      if (input.mode === 'edit' && target.role !== 'user') throw new HttpError(409, '只能从用户消息编辑分支');
      if (!['user', 'assistant'].includes(target.role)) throw new HttpError(409, '消息类型不支持分支');

      // 只读取目标及之前的有序历史；第 501 条用于明确拒绝，绝不静默截断。
      const records = await tx.agentChatMessage.findMany({
        where: { sessionId: source.id, position: { lte: target.position } },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        take: MAX_BRANCH_MESSAGES + 2,
        select: {
          id: true, role: true, content: true, status: true, error: true, provider: true, model: true,
          position: true, revision: true, trace: true, createdAt: true, completedAt: true, imageCount: true,
          attachments: { select: { id: true }, orderBy: { createdAt: 'asc' } },
          _count: { select: { images: true } },
        },
      });
      const targetIndex = records.findIndex(message => message.id === target.id);
      if (targetIndex !== -1 && (records[targetIndex].revision !== target.revision || !TERMINAL_STATUSES.has(records[targetIndex].status))) throw new HttpError(409, '消息状态已变化，请重新读取后操作');
      if (targetIndex === -1) throw new HttpError(413, '分支历史超过 500 条消息，请选择更早的分支位置');
      let draft = target.role === 'user' ? records[targetIndex] : undefined;
      let prefixEnd = target.role === 'user' ? targetIndex : targetIndex + 1;
      if (input.mode === 'retry') {
        draft = records[targetIndex - 1];
        if (!draft || draft.role !== 'user' || !TERMINAL_STATUSES.has(draft.status)) throw new HttpError(409, '失败回复前没有可重试的紧邻用户消息');
        prefixEnd = targetIndex - 1;
      }
      const prefix = records.slice(0, prefixEnd);
      if (prefix.length > MAX_BRANCH_MESSAGES) throw new HttpError(413, '分支历史超过 500 条消息，请选择更早的分支位置');
      if (prefix.some(message => !TERMINAL_STATUSES.has(message.status))) throw new HttpError(409, '历史消息仍在处理中，暂不能复制到分支');
      const attachmentIds = [...new Set([...prefix, ...(draft ? [draft] : [])].flatMap(message => message.attachments.map(attachment => attachment.id)))];
      const attachments = attachmentIds.length ? await tx.chatAttachment.findMany({
        where: { userId, id: { in: attachmentIds } }, select: { id: true },
      }) : [];
      if (attachments.length !== attachmentIds.length) throw new HttpError(404, '历史附件不存在或无权读取，请重新上传');
      const id = randomUUID();
      const createdAt = new Date();
      const branch = await tx.agentChatSession.create({
        data: {
          id, userId, title: source.title, provider: source.provider, model: source.model,
          branchRequestKey: input.requestId, branchRequestHash: requestHash,
          branchMeta: JSON.stringify({
            version: 1, ownerId: userId, sourceSessionId: source.id, sourceMessageId: target.id,
            mode: input.mode, expectedRevision: input.expectedRevision, createdAt: createdAt.toISOString(),
            hasSourceImages: records.some(message => message.imageCount > 0 || message._count.images > 0),
            prefixCount: prefix.length,
            ...(draft ? { draftContent: draft.content, draftAttachmentIds: draft.attachments.map(attachment => attachment.id) } : {}),
          }),
        },
        select: { id: true },
      });
      for (const [position, message] of prefix.entries()) {
        const trace = readAgentTrace(message.trace);
        await tx.agentChatMessage.create({
          data: {
            id: randomUUID(), sessionId: branch.id, position, role: message.role, content: message.content,
            status: message.status, error: message.error, provider: message.provider, model: message.model,
            trace: JSON.stringify({ version: 1, sources: trace.sources, sourceEvents: trace.sourceEvents, publicSummaries: trace.publicSummaries, activities: [] }),
            createdAt: message.createdAt, completedAt: message.completedAt,
            revision: 1, textOffset: message.content.length, imageCount: 0,
            attachments: { connect: message.attachments.map(attachment => ({ id: attachment.id, userId })) },
          },
          select: { id: true },
        });
      }
      return branch.id;
    }, { timeout: 30_000 });
  } catch (error) {
    // 全局同归属 requestId 跨源会话并发时，由唯一索引裁决再读赢家。
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'P2002') throw error;
    const winner = await prisma.agentChatSession.findUnique({ where: priorWhere, select: { id: true, branchRequestHash: true } });
    if (!winner) throw error;
    branchId = priorId(winner);
  }
  return getAgentSession(userId, branchId);
}
