import { logAgent } from './observability';
import { randomUUID } from 'crypto';
import { subscribeQueueChannel, withControlRedis } from '../../queue/redis';
import { logger } from '../../utils/logger';

export type AgentNotice =
  | { type: 'cancel'; messageId: string; sessionId: string }
  | { type: 'message'; messageId: string; sessionId: string }
  | { type: 'generation'; messageId: string; generationId: string; status: string };
export type AgentEvent = AgentNotice & { eventId: string; occurredAt: string };
const databaseName = (() => { try { return new URL(process.env.DATABASE_URL || '').pathname; } catch { return 'default'; } })();
const channel = 'tuhui:agent:' + databaseName + ':events:v1';
const listeners = new Set<(event: AgentEvent) => void>();
const seen = new Set<string>();
let unsubscribe: (() => Promise<void>) | undefined;
let starting: Promise<void> | undefined;
function deliver(event: AgentEvent) {
  if (seen.has(event.eventId)) return;
  seen.add(event.eventId);
  if (seen.size > 2048) seen.delete(seen.values().next().value!);
  for (const listen of listeners) { try { listen(event); } catch { logAgent('agent_event_listener_failed'); } }
}
export function onAgentEvent(listener: (event: AgentEvent) => void): () => void {
  listeners.add(listener); return () => { listeners.delete(listener); };
}
export async function startAgentEvents(): Promise<void> {
  if (unsubscribe) return;
  if (!starting) starting = subscribeQueueChannel(channel, raw => {
    try { const e = JSON.parse(raw); if (typeof e.eventId === 'string' && typeof e.messageId === 'string' && ['cancel','message','generation'].includes(e.type)) deliver(e); } catch { /* invalid notification */ }
  }).then(stop => { unsubscribe = stop; }).finally(() => { starting = undefined; });
  await starting;
}
export async function stopAgentEvents(): Promise<void> { await starting?.catch(() => undefined); await unsubscribe?.(); unsubscribe = undefined; }
/** Database writes precede notifications. Redis is a hint; detail reads repair missed events. */
export async function publishAgentEvent(notice: AgentNotice, required = false): Promise<AgentEvent> {
  const event: AgentEvent = { ...notice, eventId: randomUUID(), occurredAt: new Date().toISOString() };
  deliver(event);
  try { await withControlRedis(c => c.publish(channel, JSON.stringify(event))); }
  catch { logAgent('agent_event_publish_unavailable', { type: notice.type, messageId: notice.messageId }); if (required) throw new Error('Agent notification is unavailable'); }
  return event;
}
