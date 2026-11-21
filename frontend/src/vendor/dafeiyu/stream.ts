import type { ChatAttachment } from '../../services/chatAttachments';
import type { CharacterId } from './characters';
export type ChatMessage = { role: 'user' | 'assistant'; content: string; attachments?: ChatAttachment[] };
export type PageContext = { title: string; url: string; content: string };
export type Mode = 'demo' | 'ai' | 'unknown';
export async function streamAnswer(
  endpoint: string,
  payload: { messages: ChatMessage[]; context?: PageContext; characterId?: CharacterId },
  signal: AbortSignal,
  onChunk: (chunk: string) => void,
  onMode: (mode: Mode) => void,
  request: typeof fetch = fetch,
) {
  const { characterId, ...rest } = payload;
  const response = await request(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...rest, ...(characterId && characterId !== 'deepseek' ? { characterId } : {}), messages: payload.messages.map(message => ({ role: message.role, content: message.content, ...(message.attachments?.length ? { attachmentIds: message.attachments.map(attachment => attachment.id) } : {}) })) }),
    signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(
      typeof data?.error === 'string'
        ? data.error
        : '连接失败（' + response.status + '），请检查接口后重试。',
    );
  }
  if (response.headers.get('content-type')?.includes('application/json')) {
    const data = await response.json();
    const text = data.reply ?? data.content ?? data.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('接口没有返回回复内容。');
    onMode(data.mode === 'demo' ? 'demo' : 'ai');
    onChunk(text);
    return;
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream'))
    throw new Error('接口返回格式不正确，请填写聊天代理地址。');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('回复内容为空，请重试。');
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let complete = false;
  let received = false;
  const consume = (line: string) => {
    if (line.startsWith('event:')) {
      event = line.slice(6).trim();
      return;
    }
    if (!line) {
      event = '';
      return;
    }
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (raw === '[DONE]') {
      complete = true;
      return;
    }
    if (!raw) return;
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error('回复数据格式不正确，请重试。');
    }
    if (event === 'error' || data.error)
      throw new Error(typeof data.error === 'string' ? data.error : '模型回复失败，请重试。');
    if (event === 'done') complete = true;
    if (event === 'mode') onMode(data.mode === 'demo' ? 'demo' : 'ai');
    const content = event === 'delta' ? data.content : data.choices?.[0]?.delta?.content;
    if (typeof content === 'string' && content) {
      received = true;
      onChunk(content);
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        consume(buffer.slice(0, index).replace(/\r$/, ''));
        buffer = buffer.slice(index + 1);
      }
      if (complete) break;
      if (done) {
        if (buffer.trim()) consume(buffer);
        break;
      }
    }
    if (!complete || !received)
      throw new Error(received ? '连接中断，回复可能不完整。请重试。' : '没有收到回复，请重试。');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
