import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { AGENT_LEASE_MS } from './runtime';
export interface AcceptedAgentTurn { userMessageId: string; assistantMessageId: string; replay: boolean }
/** Serialize allocation within a session, including calls from different API processes. */
export async function acceptAgentTurn(plan: { sessionId: string; userId: string; text: string; attachmentIds?: string[]; requestId?: string; resolved: { selection: string; model: string } }): Promise<AcceptedAgentTurn> {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${plan.sessionId}, 0))::text`;
    const owned = await tx.agentChatSession.findFirst({ where: { id: plan.sessionId, userId: plan.userId }, select: { id: true } });
    if (!owned) throw new HttpError(404, '会话不存在或已删除');
    if (plan.requestId) {
      const prior = await tx.agentChatMessage.findUnique({ where: { sessionId_requestKey: { sessionId: plan.sessionId, requestKey: plan.requestId } }, include: { attachments: { select: { id: true } } } });
      if (prior) {
        if (prior.content !== plan.text || JSON.stringify((prior.attachments || []).map(item => item.id).sort()) !== JSON.stringify([...(plan.attachmentIds || [])].sort())) throw new HttpError(409, '同一请求标识不能用于不同消息');
        const reply = await tx.agentChatMessage.findUnique({ where: { sessionId_requestKey: { sessionId: plan.sessionId, requestKey: 'reply:' + plan.requestId } } });
        if (!reply) throw new HttpError(409, '轮次记录不完整');
        return { userMessageId: prior.id, assistantMessageId: reply.id, replay: true };
      }
    }
    if (await tx.agentChatMessage.findFirst({ where: { sessionId: plan.sessionId, role: 'assistant', status: { in: ['pending','streaming'] } }, select: { id: true } })) throw new HttpError(409, '本会话仍有回复进行中');
    const last = await tx.agentChatMessage.findFirst({ where: { sessionId: plan.sessionId }, orderBy: { position: 'desc' }, select: { position: true } });
    const position = (last?.position ?? -1) + 1;
    const user = await tx.agentChatMessage.create({ data: { sessionId: plan.sessionId, position, role: 'user', content: plan.text, attachments: { connect: (plan.attachmentIds || []).map(id => ({ id, userId: plan.userId })) }, status: 'completed', completedAt: new Date(), requestKey: plan.requestId || null }, select: { id: true } });
    const assistant = await tx.agentChatMessage.create({ data: { sessionId: plan.sessionId, position: position + 1, role: 'assistant', status: 'streaming', provider: plan.resolved.selection, model: plan.resolved.model, requestKey: plan.requestId ? 'reply:' + plan.requestId : null, leaseExpiresAt: new Date(Date.now() + AGENT_LEASE_MS) }, select: { id: true } });
    return { userMessageId: user.id, assistantMessageId: assistant.id, replay: false };
  });
}
