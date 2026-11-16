import { SessionRefreshGate } from './session-refresh';
import { logAgent } from './observability';
import type { Response } from 'express';
import { randomUUID } from 'crypto';
import { prisma } from '../../utils/prisma';
import { findOwnedSession, getAgentSession } from './session-service';
import { onAgentEvent, startAgentEvents } from './events';
import { createAgentSse } from './sse';
/** Live snapshots carry only the active tail; older rows are loaded by explicit paging. */
const SSE_MESSAGE_WINDOW = 40;
/** Snapshots compensate missed Redis notices. eventId is opaque/dedup-only, not a replay log. */
export async function openAgentSessionEvents(userId: string, sessionId: string, res: Response): Promise<void> {
  await findOwnedSession(userId, sessionId);
  await startAgentEvents();
  const sse = createAgentSse(res, sessionId);
  let closed = false, busy = false, dirty = false;
  let ownershipChecks = 0;
  const ownershipPending = new Set<string>();
  let since: string | undefined;
  const confirmClosed = () => { if (closed && !busy && ownershipChecks === 0) res.locals?.confirmMaintenanceCompletion?.(); };
  const refresh = async () => {
    if (closed) return;
    if (busy) { dirty = true; return; }
    busy = true;
    try {
      // Anchor before the read, never after a possibly slow query. When the
      // changed-row cap is hit, clients repair their visible range by paging.
      const nextSince = new Date(Date.now() - 5000).toISOString();
      const detail = await getAgentSession(userId, sessionId, { limit: SSE_MESSAGE_WINDOW }, since);
      since = nextSince;
      sse.emit('update', { eventId: randomUUID(), sessionId, type: 'snapshot', occurredAt: new Date().toISOString(), payload: { detail } });
    } catch { sse.emit('error', { message: '会话更新中断，请重新连接', code: 'session_unavailable' }); sse.close(); }
    finally { busy = false; confirmClosed(); if (dirty && !closed) { dirty = false; schedule(); } }
  };
  const gate = new SessionRefreshGate(refresh);
  const schedule = () => gate.notify();
  const off = onAgentEvent(event => {
    if ('sessionId' in event) { if (event.sessionId === sessionId) schedule(); return; }
    if (closed || ownershipPending.has(event.messageId)) return;
    if (ownershipPending.size >= 16) { schedule(); return; }
    ownershipPending.add(event.messageId); ownershipChecks++;
    void prisma.agentChatMessage.findFirst({ where: { id: event.messageId, sessionId, session: { userId } }, select: { id: true } })
      .then(row => { if (row && !closed) schedule(); }).catch(() => undefined)
      .finally(() => { ownershipPending.delete(event.messageId); ownershipChecks--; confirmClosed(); });
  });
  const cleanup = () => { if (closed) return; closed = true; off(); gate.close(); logAgent('agent_sse_closed', { sessionId }); confirmClosed(); };
  res.once('close', cleanup);
  logAgent('agent_sse_connected', { sessionId });
  sse.emit('ready', { eventId: randomUUID(), sessionId, type: 'ready', occurredAt: new Date().toISOString(), payload: {} });
  await refresh();
}
