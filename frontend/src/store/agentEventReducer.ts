import type { AgentChatMessage, AgentChatImageView, AgentMessageStatus } from '../api/agent';
export const isAgentTerminal = (status: string) => ['completed','failed','cancelled'].includes(status);
export function upsertImage(message: AgentChatMessage, next: AgentChatImageView): AgentChatMessage {
  const previous = message.images.find(i => i.id === next.id);
  const rank = (s: string) => s === 'completed' ? 3 : s === 'failed' ? 2 : s === 'running' ? 1 : 0;
  if (previous && rank(previous.status) > rank(next.status)) return message;
  const images = previous ? message.images.map(i => i.id === next.id ? { ...i, ...next } : i) : [...message.images,next];
  return { ...message, images: images.sort((a,b)=>a.position-b.position), imageCount: Math.max(message.imageCount, images.length) };
}
export function mergeAgentMessages(previous: AgentChatMessage[], incoming: AgentChatMessage[]): AgentChatMessage[] {
  const byId = new Map(previous.map(m=>[m.id,m]));
  for (const next of incoming) {
    const old = byId.get(next.id);
    if (!old) { byId.set(next.id,next); continue; }
    let merged = isAgentTerminal(old.status) && !isAgentTerminal(next.status) ? { ...old } : { ...old,...next };
    if (!isAgentTerminal(merged.status) && old.content.length > next.content.length) merged.content = old.content;
    merged.images = old.images;
    for (const image of next.images) merged = upsertImage(merged,image);
    byId.set(next.id,merged);
  }
  return [...byId.values()].sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
}
export type AgentMessageEvent =
 | { type: 'snapshot'; messages: AgentChatMessage[] }
 | { type: 'start'; optimisticUserId: string; messageId: string; userMessageId: string; provider?: string; model?: string }
 | { type: 'delta'; messageId: string; text: string; offset: number }
 | { type: 'image'; messageId: string; image: AgentChatImageView }
 | { type: 'done'; messageId: string; content: string; status: AgentMessageStatus; imageCount: number }
 | { type: 'error'; messageId?: string; message: string };
/** All transport and detail paths cross this reducer. Terminal state never returns to streaming. */
export function reduceAgentMessages(messages: AgentChatMessage[], event: AgentMessageEvent): AgentChatMessage[] {
  if (event.type === 'snapshot') return mergeAgentMessages(messages.filter(m=>!m.id.startsWith('local-user-')),event.messages);
  if (event.type === 'start') {
    const optimistic = messages.find(m=>m.id===event.optimisticUserId);
    const next = messages.filter(m=>m.id!==event.optimisticUserId);
    if (optimistic && !next.some(m=>m.id===event.userMessageId)) next.push({...optimistic,id:event.userMessageId});
    if (!next.some(m=>m.id===event.messageId)) next.push({id:event.messageId,role:'assistant',content:'',status:'streaming',error:'',images:[],imageCount:0,provider:event.provider||'',model:event.model||'',createdAt:new Date().toISOString(),completedAt:null});
    return next;
  }
  return messages.map(message=>{
    if (message.id!==event.messageId) return message;
    if (event.type==='delta') {
      if (isAgentTerminal(message.status) || event.offset > message.content.length) return message;
      const suffix=event.text.slice(Math.max(0,message.content.length-event.offset));
      return {...message,content:message.content+suffix};
    }
    if (event.type==='image') return upsertImage(message,event.image);
    if (event.type==='error') return {...message,error:event.message};
    if (event.type==='done') {
      if (isAgentTerminal(message.status) && message.status!==event.status) return message;
      return {...message,content:event.content || message.content,status:event.status,imageCount:Math.max(event.imageCount,message.images.length),completedAt:new Date().toISOString()};
    }
    return message;
  });
}

export function reconcileAgentMessageState(previous: AgentChatMessage[], incoming: AgentChatMessage[], pending = false) {
  const messages=reduceAgentMessages(previous,{type:'snapshot',messages:incoming});
  return {messages,streamingMessageId:messages.find(m=>m.role==='assistant'&&!isAgentTerminal(m.status))?.id || (pending?'pending':null)};
}
