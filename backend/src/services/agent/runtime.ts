import { mutateAgentMessage, readAgentTrace, cancellationSummary } from './message-state';
import { logAgent } from './observability';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { onAgentEvent, publishAgentEvent } from './events';
import { cancelNotice } from './contracts';
export const AGENT_LEASE_MS = 30_000;
export const ACTIVE_MESSAGE_STATUSES = ['pending', 'streaming'];
const activeRuns = new Map<string, { controller: AbortController; userId: string; sessionId: string }>();
onAgentEvent(event => { if (event.type === 'cancel') { const run = activeRuns.get(event.messageId); if (run?.sessionId === event.sessionId) run.controller.abort(); } });
export function registerActiveRun(messageId: string, entry: { controller: AbortController; userId: string; sessionId: string }): void { activeRuns.set(messageId, entry); }
export function unregisterActiveRun(messageId: string): void { activeRuns.delete(messageId); }
export function abortActiveRun(messageId: string, userId: string): void { const run = activeRuns.get(messageId); if (run?.userId === userId) run.controller.abort(); }
export async function assertAgentTurnActive(messageId: string, userId: string): Promise<void> {
  const message = await prisma.agentChatMessage.findFirst({ where: { id: messageId, session: { userId } }, select: { status: true, cancelRequestedAt: true } });
  if (!message || !ACTIVE_MESSAGE_STATUSES.includes(message.status) || message.cancelRequestedAt) throw new HttpError(499, '请求已取消或轮次已结束');
}
/** Lease checkpoints also check persisted cancellation when Pub/Sub is lost. Never overlap polls. */
export function watchAgentTurn(messageId: string, userId: string, controller: AbortController): () => Promise<void> {
  let notifiedAt = 0;
  let consecutiveFailures = 0;
  let stopped = false, work: Promise<void> = Promise.resolve();
  const MAX_CONSECUTIVE_LEASE_FAILURES = 5;
  const timer = setInterval(() => {
    if (stopped) return;
    stopped = true;
    work = (async () => {
      try {
        const changed = await prisma.agentChatMessage.updateMany({ where: { id: messageId, session: { userId }, status: { in: ACTIVE_MESSAGE_STATUSES }, cancelRequestedAt: null }, data: { leaseExpiresAt: new Date(Date.now() + AGENT_LEASE_MS) } });
        consecutiveFailures = 0;
        if (!changed.count) controller.abort();
        else if (Date.now() - notifiedAt > 4000) { notifiedAt = Date.now(); await publishAgentEvent({ type: 'message', messageId, sessionId: activeRuns.get(messageId)?.sessionId || '' }); }
      } catch {
        consecutiveFailures += 1;
        logger.warn('agent_lease_checkpoint_failed', { messageId, consecutiveFailures });
        if (consecutiveFailures >= MAX_CONSECUTIVE_LEASE_FAILURES) {
          controller.abort(new Error('agent_lease_unavailable'));
        }
      }
      finally { stopped = false; }
    })();
  }, 3000);
  timer.unref();
  return async () => { clearInterval(timer); await work; };
}
export async function reconcileAgentTurns(sessionId?: string): Promise<void> {
  const now = new Date();
  const active = { status: { in: ACTIVE_MESSAGE_STATUSES }, ...(sessionId ? { sessionId } : {}), OR: [{ leaseExpiresAt: { lt: now } }, { leaseExpiresAt: null, createdAt: { lt: new Date(Date.now() - 10 * 60_000) } }] };
  const stale = await prisma.agentChatMessage.findMany({ where: active, select: { id: true, cancelRequestedAt: true } });
  for (const row of stale) {
    const changed = await mutateAgentMessage(row.id, current => {
      if (!ACTIVE_MESSAGE_STATUSES.includes(current.status) || current.leaseExpiresAt && current.leaseExpiresAt >= now || !current.leaseExpiresAt && current.createdAt.getTime() >= now.getTime() - 10 * 60_000) return null;
      const trace = readAgentTrace(current.trace);
      trace.activities = [];
      if (current.cancelRequestedAt) trace.cancel = trace.cancel ?? cancellationSummary(null);
      return { status: current.cancelRequestedAt ? 'cancelled' : 'failed', error: current.cancelRequestedAt ? current.error || cancelNotice(null) : '回复中断（执行进程退出或租约过期），请显式重新发送', trace: JSON.stringify(trace), completedAt: now, leaseExpiresAt: null };
    });
    if (ACTIVE_MESSAGE_STATUSES.includes(changed.status)) continue;
    await prisma.agentChatImage.updateMany({ where: { messageId: row.id, generationId: null, status: 'pending' }, data: { status: 'failed', error: '轮次中断，未提交生图' } });
    logAgent('agent_turn_recovered', { messageId: row.id, cancelled: Boolean(row.cancelRequestedAt) });
  }
}

export function interruptAgentRuns(): void { for (const run of activeRuns.values()) run.controller.abort(new Error('agent_process_stopping')); }

let recoveryTimer: NodeJS.Timeout | undefined;
export function startAgentRecovery(): void { if (recoveryTimer) return; let busy=false; recoveryTimer=setInterval(()=>{if(busy)return;busy=true;void reconcileAgentTurns().catch(()=>logger.warn('agent_recovery_unavailable')).finally(()=>{busy=false;});},10000);recoveryTimer.unref(); }
export function stopAgentRecovery(): void { if(recoveryTimer)clearInterval(recoveryTimer);recoveryTimer=undefined; }
