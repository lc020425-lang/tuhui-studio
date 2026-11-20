import { logAgent } from './observability';
import type { Response } from 'express';
import { randomUUID } from 'crypto';
import { prisma } from '../../utils/prisma';
import { findOwnedSession, getAgentSession, changedAgentMessages } from './session-service';
import { onAgentEvent, startAgentEvents } from './events';
import { createAgentSse } from './sse';
import { trackMaintenanceWork, isMaintenanceActive } from '../maintenance';
/** Snapshots compensate missed Redis notices. eventId is opaque/dedup-only, not a replay log. */
export async function openAgentSessionEvents(userId: string, sessionId: string, res: Response): Promise<void> {
  await findOwnedSession(userId, sessionId);
  await startAgentEvents();
  if (res.destroyed) return;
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
    if ('sessionId' in event) { if (event.sessionId === sessionId) {ids.add(event.messageId); schedule();} return; }
    if (closed || sse.closed || isMaintenanceActive()) return;
    void trackMaintenanceWork(() => prisma.agentChatMessage.findFirst({ where: { id: event.messageId, sessionId, session: { userId } }, select: { id: true } })).then(row => { if (row) {ids.add(event.messageId);schedule();} }).catch(() => undefined);
  });
  const cleanup = () => { if (closed) return; closed = true; off(); if (timer) clearTimeout(timer); logAgent('agent_sse_closed', { sessionId }); };
  res.once('close', cleanup);
  logAgent('agent_sse_connected', { sessionId });
  sse.emit('ready', { eventId: randomUUID(), sessionId, type: 'ready', occurredAt: new Date().toISOString(), payload: {} });
  await refresh();
}
