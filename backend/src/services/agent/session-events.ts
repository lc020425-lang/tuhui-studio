import { logAgent } from './observability';
import type { Response } from 'express';
import { randomUUID } from 'crypto';
import { prisma } from '../../utils/prisma';
import { logger } from '../../utils/logger';
import { findOwnedSession, getAgentSession } from './session-service';
import { onAgentEvent, startAgentEvents } from './events';
import { createAgentSse } from './sse';
/** Snapshots compensate missed Redis notices. eventId is opaque/dedup-only, not a replay log. */
export async function openAgentSessionEvents(userId: string, sessionId: string, res: Response): Promise<void> {
  await findOwnedSession(userId, sessionId);
  await startAgentEvents();
  const sse = createAgentSse(res, sessionId);
  let closed = false, busy = false, dirty = false;
  let timer: NodeJS.Timeout | undefined;
  const refresh = async () => {
    if (closed) return;
    if (busy) { dirty = true; return; }
    busy = true;
    try {
      const detail = await getAgentSession(userId, sessionId);
      sse.emit('update', { eventId: randomUUID(), sessionId, type: 'snapshot', occurredAt: new Date().toISOString(), payload: { detail } });
    } catch { sse.emit('error', { message: '会话更新中断，请重新连接', code: 'session_unavailable' }); sse.close(); }
    finally { busy = false; if (dirty && !closed) { dirty = false; schedule(); } }
  };
  const schedule = () => { if (!timer && !closed) timer = setTimeout(() => { timer = undefined; void refresh(); }, 25); };
  const off = onAgentEvent(event => {
    if ('sessionId' in event) { if (event.sessionId === sessionId) schedule(); return; }
    void prisma.agentChatMessage.findFirst({ where: { id: event.messageId, sessionId, session: { userId } }, select: { id: true } }).then(row => { if (row) schedule(); }).catch(() => undefined);
  });
  const cleanup = () => { if (closed) return; closed = true; off(); if (timer) clearTimeout(timer); logAgent('agent_sse_closed', { sessionId }); };
  res.once('close', cleanup);
  logAgent('agent_sse_connected', { sessionId });
  sse.emit('ready', { eventId: randomUUID(), sessionId, type: 'ready', occurredAt: new Date().toISOString(), payload: {} });
  await refresh();
}
