import { logAgent } from './observability';
import type { Response } from 'express';
import { randomUUID } from 'crypto';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { findOwnedSession, getAgentSession, changedAgentMessages } from './session-service';
import { onAgentEvent, startAgentEvents } from './events';
import { createAgentSse } from './sse';
import { trackMaintenanceWork, isMaintenanceActive } from '../maintenance';

const MAX_SSE_CONNECTIONS_PER_USER = 8;
const activeUserSseCounts = new Map<string, number>();

/** Snapshots compensate missed Redis notices. eventId is opaque/dedup-only, not a replay log. */
export async function openAgentSessionEvents(userId: string, sessionId: string, res: Response): Promise<void> {
  await findOwnedSession(userId, sessionId);
  const currentCount = activeUserSseCounts.get(userId) ?? 0;
  if (currentCount >= MAX_SSE_CONNECTIONS_PER_USER) {
    throw new HttpError(429, '实时连接数已达上限，请关闭多余标签页后重试');
  }
  await startAgentEvents();
  if (res.destroyed) return;
  activeUserSseCounts.set(userId, (activeUserSseCounts.get(userId) ?? 0) + 1);
  const sse = createAgentSse(res, sessionId);
  let closed = false, busy = false, dirty = false;
  let timer: NodeJS.Timeout | undefined;
  const seen = new Map<string,number>();
  const ids = new Set<string>();
  let initial=true;
  const refresh = async () => {
    if (closed || sse.closed || isMaintenanceActive()) return;
    if (busy) { dirty = true; return; }
    busy = true;
    try {
      if(initial) {
        initial=false;
        const detail=await trackMaintenanceWork(()=>getAgentSession(userId,sessionId));
        detail.messages.forEach(m=>seen.set(m.id,m.revision));
        sse.emit('update',{eventId:randomUUID(),sessionId,type:'snapshot',occurredAt:new Date().toISOString(),payload:{detail}});
      } else {
        const changed=[...ids]; ids.clear();
        const messages=await trackMaintenanceWork(()=>changedAgentMessages(userId,sessionId,changed,seen));
        if(messages.length) sse.emit('update',{eventId:randomUUID(),sessionId,type:'messages',occurredAt:new Date().toISOString(),payload:{messages}});
      }
    } catch { sse.emit('error', { message: '会话更新中断，请重新连接', code: 'session_unavailable' }); sse.close(); }
    finally { busy = false; if (dirty && !closed) { dirty = false; schedule(); } }
  };
  const schedule = () => { if (!timer && !closed) timer = setTimeout(() => { timer = undefined; void refresh(); }, 25); };
  const off = onAgentEvent(event => {
    if (typeof event.sessionId === 'string' && event.sessionId) {
      if (event.sessionId === sessionId) { ids.add(event.messageId); schedule(); }
      return;
    }
    if (closed || sse.closed || isMaintenanceActive()) return;
    void trackMaintenanceWork(() => prisma.agentChatMessage.findFirst({ where: { id: event.messageId, sessionId, session: { userId } }, select: { id: true } })).then(row => { if (row) {ids.add(event.messageId);schedule();} }).catch(() => undefined);
  });
  const cleanup = () => {
    if (closed) return;
    closed = true;
    off();
    if (timer) clearTimeout(timer);
    const remaining = (activeUserSseCounts.get(userId) ?? 1) - 1;
    if (remaining <= 0) activeUserSseCounts.delete(userId);
    else activeUserSseCounts.set(userId, remaining);
    logAgent('agent_sse_closed', { sessionId });
  };
  res.once('close', cleanup);
  logAgent('agent_sse_connected', { sessionId });
  sse.emit('ready', { eventId: randomUUID(), sessionId, type: 'ready', occurredAt: new Date().toISOString(), payload: {} });
  await refresh();
}
