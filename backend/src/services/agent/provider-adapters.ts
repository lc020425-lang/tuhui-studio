import { HttpError } from '../../utils/httpError';
import { normalizeLanguageApiProtocol, messageText, messageImages } from '../languageClient';
import type { LanguageChatMessage } from '../languageClient';
import { resolveGeminiNativeBaseUrl } from '../aiProviders/customOpenAICompatible';
import type { StreamLanguageChatInput } from './provider-stream';
function systemPromptOf(messages: LanguageChatMessage[]): string {
  return messages
    .filter(message => message.role === 'system')
    .map(messageText)
    .filter(Boolean)
    .join('\n\n');
}

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

interface StreamRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** 只有这两套协议实现真流式；其余协议直接回退一次性请求。 */
export function supportsNativeStream(protocol: string): boolean {
  return protocol === 'openai-messages' || protocol === 'google-gemini' || protocol === 'anthropic-messages';
}

export function buildStreamRequest(input: StreamLanguageChatInput): StreamRequest {
  const protocol = normalizeLanguageApiProtocol(input.resolved.apiProtocol);
  const temperature = input.temperature ?? 0.4;
  const maxTokens = input.maxTokens ?? 2_000;

  if (protocol === 'google-gemini') {
    const model = input.resolved.model.replace(/^models\//, '').trim();
    if (!/^[A-Za-z0-9._-]+$/.test(model)) throw new HttpError(400, 'Gemini 模型名称不合法');
    const system = systemPromptOf(input.messages);
    const contents = input.messages
      .filter(message => message.role !== 'system')
      .map(message => ({
        role: message.role === 'assistant' ? 'model' : 'user',
        parts: [...messageImages(message).map(image => ({ inlineData: image })), { text: messageText(message) || '请查看附件图片' }],
      }));
    return {
      url: `${endpoint(resolveGeminiNativeBaseUrl(input.resolved.baseUrl), `models/${model}:streamGenerateContent`)}?alt=sse`,
      headers: {
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
        'x-goog-api-key': input.resolved.apiKey,
        Authorization: `Bearer ${input.resolved.apiKey}`,
      },
      body: {
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents,
        generationConfig: { temperature, maxOutputTokens: maxTokens },
      },
    };
  }

  if (protocol === 'anthropic-messages') return {
    url: endpoint(input.resolved.baseUrl, 'messages'),
    headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json', 'x-api-key': input.resolved.apiKey, 'anthropic-version': '2023-06-01' },
    body: { model: input.resolved.model, max_tokens: maxTokens, temperature, stream: true, system: systemPromptOf(input.messages), messages: input.messages.filter(m=>m.role!=='system').map(m=>({role:m.role,content:[...messageImages(m).map(image => ({type:'image',source:{type:'base64',media_type:image.mimeType,data:image.data}})),{type:'text',text:messageText(m)||'请查看附件图片'}]})) },
  };
  return {
    url: endpoint(input.resolved.baseUrl, 'chat/completions'),
    headers: {
      Authorization: `Bearer ${input.resolved.apiKey}`,
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
    },
    body: {
      model: input.resolved.model,
      messages: input.messages,
      temperature,
      max_tokens: maxTokens,
      stream: true,
    },
  };
}

function deltaFromOpenAiFrame(raw: string): string {
  if (!raw || raw === '[DONE]') return '';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return '';
    const choices = (parsed as { choices?: unknown }).choices;
    if (!Array.isArray(choices) || choices.length === 0) return '';
    const delta = (choices[0] as { delta?: { content?: unknown } }).delta;
    const content = delta?.content;
    if (typeof content === 'string') return content;
    // Some gateways stream the full message instead of a delta.
    const message = (choices[0] as { message?: { content?: unknown } }).message;
    return typeof message?.content === 'string' ? message.content : '';
  } catch {
    return '';
  }
}

function deltaFromGeminiFrame(raw: string): string {
  if (!raw || raw === '[DONE]') return '';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return '';
    const candidates = (parsed as { candidates?: unknown }).candidates;
    if (!Array.isArray(candidates) || candidates.length === 0) return '';
    const content = (candidates[0] as { content?: { parts?: unknown } }).content;
    const parts = content?.parts;
    if (!Array.isArray(parts)) return '';
    return parts.map(part => {
      const text = (part as { text?: unknown }).text;
      return typeof text === 'string' ? text : '';
    }).join('');
  } catch {
    return '';
  }
}


export type AgentModelChunk = { type:'text'; text:string } | { type:'completed' };
export interface AgentProviderAdapter { parse(raw:string):AgentModelChunk[]; }
/** Raw provider frames cannot escape this adapter. All adapters use the same transport/fallback. */
export function agentProviderAdapter(protocol:string):AgentProviderAdapter {
  return { parse(raw) {
    if (raw==='[DONE]') return [{type:'completed'}];
    let frame: any;
    try { frame=JSON.parse(raw); } catch { return []; }
    if (frame?.error || frame?.type==='error') throw new HttpError(502,'语言模型流式响应异常');
    const text=protocol==='google-gemini'?deltaFromGeminiFrame(raw):protocol==='anthropic-messages'?(frame?.type==='content_block_delta'&&frame.delta?.type==='text_delta'?frame.delta.text:''):deltaFromOpenAiFrame(raw);
    const completed=protocol==='anthropic-messages'?frame?.type==='message_stop':protocol==='google-gemini'?Boolean(frame?.candidates?.[0]?.finishReason):Boolean(frame?.choices?.[0]?.finish_reason);
    return [...(typeof text==='string'&&text?[{type:'text' as const,text}]:[]),...(completed?[{type:'completed' as const}]:[])];
  } };
}
