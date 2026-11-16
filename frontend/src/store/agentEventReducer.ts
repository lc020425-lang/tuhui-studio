import type { AgentChatMessage, AgentChatImageView, AgentMessageStatus, AgentVersion, SourceRecord, AgentPublicSummary, AgentActivity, AgentCancelSummary } from '../api/agent';
export const isAgentTerminal = (status: string) => ['completed', 'failed', 'cancelled'].includes(status);
const versioned = (value: AgentVersion) => Number.isSafeInteger(value.revision) && (value.revision ?? 0) > 0;
const settled = (message: AgentChatMessage): AgentChatMessage => isAgentTerminal(message.status) ? { ...message, activity: null, activities: [] } : message;
function mergeRecords<T>(previous: T[] | undefined, incoming: T[] | undefined, keyOf: (item: T) => string): T[] | undefined {
  if (incoming === undefined) return previous;
  if (incoming.length === 0) return [];
  return [...new Map([...(previous || []), ...incoming].map(item => [keyOf(item), item])).values()];
}
export function upsertImage(message: AgentChatMessage, next: AgentChatImageView): AgentChatMessage {
  const previous = message.images.find(image => image.id === next.id);
  const rank = (status: string) => status === 'completed' ? 3 : status === 'failed' ? 2 : status === 'running' ? 1 : 0;
  if (previous && rank(previous.status) > rank(next.status)) return message;
  const images = previous ? message.images.map(image => image.id === next.id ? { ...image, ...next } : image) : [...message.images, next];
  return { ...message, images: images.sort((a, b) => a.position - b.position), imageCount: Math.max(message.imageCount, images.length) };
}
function compareVersion(left?: string, right?: string): number {
  if (!left || !right) return 0;
  const a = Date.parse(left), b = Date.parse(right);
  return Number.isNaN(a) || Number.isNaN(b) || a === b ? 0 : a > b ? 1 : -1;
}
export function mergeAgentMessages(previous: AgentChatMessage[], incoming: AgentChatMessage[], authoritativeRead = false): AgentChatMessage[] {
  const byId = new Map(previous.map(message => [message.id, message]));
  for (const next of incoming) {
    const old = byId.get(next.id);
    if (!old) { byId.set(next.id, settled(next)); continue; }
    let merged: AgentChatMessage;
    if (versioned(old) || versioned(next)) {
      if (versioned(old) && (!versioned(next) || next.revision! < old.revision!)) continue;
      if (next.textOffset !== undefined && next.textOffset !== next.content.length) {
        byId.set(next.id, { ...old, needsDetail: true }); continue;
      }
      if (old.revision === next.revision && (old.content !== next.content || old.status !== next.status) && !(old.needsDetail && authoritativeRead)) {
        byId.set(next.id, { ...old, needsDetail: true }); continue;
      }
      merged = { ...old, ...next, needsDetail: false };
      if (isAgentTerminal(old.status) && !isAgentTerminal(next.status)) merged = { ...old, needsDetail: true };
    } else {
      const version = compareVersion(old.updatedAt, next.updatedAt);
      if (version > 0) merged = { ...old };
      else if (version === 0 && isAgentTerminal(old.status) && isAgentTerminal(next.status)) {
        merged = { ...old, content: next.content.length > old.content.length ? next.content : old.content, error: next.error || old.error, completedAt: next.completedAt ?? old.completedAt, updatedAt: next.updatedAt ?? old.updatedAt, cancel: next.cancel ?? old.cancel };
      } else {
        merged = isAgentTerminal(old.status) && !isAgentTerminal(next.status) ? { ...old } : { ...old, ...next };
        if (!isAgentTerminal(merged.status) && old.content.length > next.content.length) merged.content = old.content;
      }
    }
    merged.images = old.images;
    for (const image of next.images) merged = upsertImage(merged, image);
    byId.set(next.id, settled(merged));
  }
  return [...byId.values()].sort((a, b) => a.position !== undefined && b.position !== undefined
    ? a.position - b.position || a.id.localeCompare(b.id)
    : a.createdAt.localeCompare(b.createdAt));
}
type Metadata = AgentVersion & { sources?: SourceRecord[]; activities?: AgentActivity[]; publicSummaries?: AgentPublicSummary[]; cancel?: AgentCancelSummary };
export type AgentMessageEvent =
 | { type: 'snapshot'; messages: AgentChatMessage[]; authoritativeRead?: boolean }
 | (Metadata & { type: 'start'; optimisticUserId: string; messageId: string; userMessageId: string; provider?: string; model?: string })
 | (Metadata & { type: 'delta'; messageId: string; text: string; offset: number })
 | (Metadata & { type: 'status'; messageId: string; phase?: 'waiting' | 'thinking' | 'searching' | 'reading'; label?: string })
 | (Metadata & { type: 'image'; messageId: string; image: AgentChatImageView })
 | (Metadata & { type: 'done'; messageId: string; content: string; status: AgentMessageStatus; imageCount: number; cancel?: AgentCancelSummary })
 | (Metadata & { type: 'error'; messageId?: string; message: string });
export function reduceAgentMessages(messages: AgentChatMessage[], event: AgentMessageEvent): AgentChatMessage[] {
  if (event.type === 'snapshot') return mergeAgentMessages(messages.filter(message => !message.id.startsWith('local-user-')), event.messages, event.authoritativeRead);
  if (event.type === 'start') {
    const optimistic = messages.find(message => message.id === event.optimisticUserId);
    const next = messages.filter(message => message.id !== event.optimisticUserId);
    if (optimistic && !next.some(message => message.id === event.userMessageId)) next.push({ ...optimistic, id: event.userMessageId });
    if (!next.some(message => message.id === event.messageId)) next.push({ id: event.messageId, role: 'assistant', content: '', status: 'streaming', error: '', images: [], imageCount: 0, provider: event.provider || '', model: event.model || '', createdAt: event.occurredAt || new Date().toISOString(), completedAt: null, revision: event.revision, textOffset: event.textOffset, offsetUnit: event.offsetUnit });
    return next;
  }
  return messages.map(message => {
    if (message.id !== event.messageId) return message;
    const authoritative = versioned(event);
    if (versioned(message) && !authoritative && event.type !== 'image') return { ...message, needsDetail: true };
    if (authoritative && versioned(message) && event.revision! < message.revision!) return message;
    if (authoritative && versioned(message) && event.revision! > message.revision! + 1) return settled({ ...message, needsDetail: true });
    if (event.type === 'image') {
      if (authoritative && event.textOffset !== undefined && event.textOffset !== message.content.length) return { ...message, needsDetail: true };
      const next = upsertImage(message, event.image);
      return settled(authoritative ? { ...next, revision: event.revision, textOffset: event.textOffset ?? message.textOffset } : next);
    }
    if (event.type === 'status') {
      if (authoritative && event.textOffset !== undefined && event.textOffset !== message.content.length) return settled({ ...message, needsDetail: true });
      const activity = event.phase !== undefined && event.label !== undefined
        ? { phase: event.phase, label: event.label, observedAt: event.occurredAt, eventId: event.eventId } : undefined;
      if (authoritative && activity && !isAgentTerminal(message.status) && event.revision === message.revision
        && (message.activity?.phase !== activity.phase || message.activity?.label !== activity.label)) {
        return { ...message, needsDetail: true };
      }
      return settled({
        ...message,
        ...(authoritative ? { revision: event.revision, textOffset: event.textOffset ?? message.textOffset, offsetUnit: event.offsetUnit ?? message.offsetUnit } : {}),
        ...(event.sources !== undefined ? { sources: mergeRecords(message.sources, event.sources, source => source.id) } : {}),
        ...(event.publicSummaries !== undefined ? { publicSummaries: mergeRecords(message.publicSummaries, event.publicSummaries, summary => summary.id) } : {}),
        ...(event.activities !== undefined ? { activities: mergeRecords(message.activities, event.activities, item => item.eventId || `${item.phase}:${item.observedAt || ''}:${item.label}`) } : {}),
        ...(event.cancel !== undefined ? { cancel: event.cancel } : {}),
        ...(activity && !isAgentTerminal(message.status) ? { activity } : {}),
      });
    }
    if (isAgentTerminal(message.status) && event.type === 'delta') return settled(message);
    if (authoritative && event.type === 'delta') {
      const end = event.textOffset;
      if (event.offset !== end! - event.text.length) return { ...message, needsDetail: true };
      if (!Number.isSafeInteger(end) || end! < event.text.length) return { ...message, needsDetail: true };
      const start = end! - event.text.length;
      if (event.revision === message.revision) {
        return message.content.slice(start, end) === event.text && message.content.length === end ? message : { ...message, needsDetail: true };
      }
      if (start !== message.content.length) return { ...message, needsDetail: true };
      return { ...message, content: message.content + event.text, revision: event.revision, textOffset: end, offsetUnit: event.offsetUnit ?? message.offsetUnit, needsDetail: false };
    }
    if (authoritative && event.type !== 'done' && event.textOffset !== undefined && event.textOffset !== message.content.length) return { ...message, needsDetail: true };
    const metadata = authoritative ? { revision: event.revision, textOffset: event.textOffset ?? message.textOffset, offsetUnit: event.offsetUnit ?? message.offsetUnit } : {};
    if (event.type === 'delta') {
      if (event.offset > message.content.length) return { ...message, needsDetail: true };
      const overlap = Math.max(0, message.content.length - event.offset);
      if (message.content.slice(event.offset, event.offset + overlap) !== event.text.slice(0, overlap)) return { ...message, needsDetail: true };
      return { ...message, content: message.content + event.text.slice(overlap) };
    }
    if (event.type === 'error') return settled({ ...message, ...metadata, error: event.message });
    if (event.type === 'done') {
      if (authoritative && (event.textOffset !== undefined && event.textOffset !== event.content.length || event.revision === message.revision && (event.content !== message.content || event.status !== message.status))) return { ...message, cancel: event.cancel ?? message.cancel, needsDetail: true };
      if (isAgentTerminal(message.status) && message.status !== event.status) return settled({ ...message, cancel: event.cancel ?? message.cancel, needsDetail: authoritative });
      return settled({ ...message, ...metadata, content: authoritative ? event.content : event.content || message.content, status: event.status, sources: mergeRecords(message.sources, event.sources, source => source.id), activities: [], publicSummaries: mergeRecords(message.publicSummaries, event.publicSummaries, summary => summary.id), cancel: event.cancel ?? message.cancel, imageCount: Math.max(event.imageCount, message.images.length), completedAt: event.occurredAt || new Date().toISOString() });
    }
    return message;
  });
}
export function reconcileAgentMessageState(previous: AgentChatMessage[], incoming: AgentChatMessage[], pending = false, authoritativeRead = false) {
  const messages = reduceAgentMessages(previous, { type: 'snapshot', messages: incoming, authoritativeRead });
  return { messages, streamingMessageId: messages.find(message => message.role === 'assistant' && !isAgentTerminal(message.status))?.id || (pending ? 'pending' : null) };
}
