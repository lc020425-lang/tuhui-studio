import { HttpError } from '../../utils/httpError';
import { isSafeSourceUrl } from './reply-sources';
import { normalizeLanguageApiProtocol, messageText, messageImages, buildNativeWebSearchBody, supportsNativeWebSearch } from '../languageClient';
import type { LanguageChatMessage } from '../languageClient';
import { resolveGeminiNativeBaseUrl } from '../aiProviders/customOpenAICompatible';
import type { StreamLanguageChatInput } from './provider-stream';
import { supportsNativeLanguageStream } from '../aiProviders/protocols';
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

/** Supported streaming transports; model capability verification remains separate. */
export function supportsNativeStream(protocol: string): boolean {
  return supportsNativeLanguageStream(protocol);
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

  const nativeSearch = input.webSearch && input.webSearch !== 'off' && supportsNativeWebSearch(protocol, input.resolved);
  if (protocol === 'openai-responses' || protocol === 'openai-messages' && nativeSearch) {
    if (input.messages.some(message => messageImages(message).length > 0)) {
      throw new HttpError(400, '原生联网搜索暂不支持图片输入');
    }
    return {
      url: endpoint(input.resolved.baseUrl, 'responses'),
      headers: {
        Authorization: `Bearer ${input.resolved.apiKey}`,
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
      },
      body: {
        ...(nativeSearch ? buildNativeWebSearchBody({
          model: input.resolved.model,
          apiKey: input.resolved.apiKey,
          baseUrl: input.resolved.baseUrl,
          apiProtocol: protocol,
          capabilities: input.resolved.capabilities,
          capabilityVerification: input.resolved.capabilityVerification,
          messages: input.messages,
          maxTokens,
        }, input.webSearch as 'auto' | 'required') : {
          model: input.resolved.model,
          instructions: systemPromptOf(input.messages),
          input: input.messages.filter(message => message.role !== 'system').map(message => ({ role: message.role, content: messageText(message) })),
          max_output_tokens: maxTokens,
        }),
        stream: true,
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

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function responseSource(value: unknown): AgentActivitySource | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as { url?: unknown; title?: unknown; name?: unknown };
  const url = textValue(record.url);
  if (!isSafeSourceUrl(url)) return null;
  return { url, title: textValue(record.title) || textValue(record.name) || hostLabel(url) || url };
}

interface ProviderStreamFrame {
  type?: string;
  delta?: string | { type?: string; text?: string; url?: string; title?: string };
  item?: { type?: string; action?: { type?: string; query?: string; url?: string; title?: string; sources?: unknown[] } };
  action?: { query?: string };
  query?: string;
  response?: { status?: string; error?: { message?: string; code?: string }; incomplete_details?: { reason?: string } };
  error?: { message?: string; code?: string };
  annotation?: { type?: string; url?: string; title?: string };
  part?: { type?: string; url?: string; title?: string };
  candidates?: Array<{ finishReason?: string }>;
  choices?: Array<{ finish_reason?: string }>;
}
function responsesActivityChunks(frame: ProviderStreamFrame): AgentModelChunk[] {
  const type = textValue(frame?.type);
  if (type === 'response.completed' && ['failed', 'incomplete', 'cancelled'].includes(textValue(frame.response?.status))) return [{ type: 'failed', message: '联网响应未完成' }];
  if (type === 'response.output_text.delta') return [{ type: 'text', text: typeof frame.delta === 'string' ? frame.delta : '' }];
  // 仅显式公开摘要可展示；隐藏 reasoning_text 丢弃。
  if (type === 'response.reasoning_summary_text.delta') {
    return typeof frame.delta === 'string' ? [{ type: 'summary', text: frame.delta }] : [];
  }
  if (type === 'response.reasoning_text.delta') return [];
  if (type === 'response.web_search_call.searching' || type === 'response.web_search_call.in_progress') {
    return [{ type: 'activity', phase: 'searching', label: '正在联网搜索' }];
  }
  if (type === 'response.output_item.done' && frame.item?.type === 'web_search_call') {
    const action = textValue(frame.item.action?.type);
    if (action === 'open_page') {
      const source = responseSource(frame.item.action);
      return [
        { type: 'activity', phase: 'reading', label: source ? `正在阅读 ${hostLabel(source.url) || '网页'}` : '正在阅读网页' },
        ...(source ? [{ type: 'source' as const, source }] : []),
      ];
    }
    // 一次 search 可能返回多条来源，全部收集，交给上层去重与截断。
    const sources: unknown[] = Array.isArray(frame.item.action?.sources) ? frame.item.action.sources : [];
    const collected = sources
      .map((entry: unknown) => responseSource(entry))
      .filter((source: AgentActivitySource | null): source is AgentActivitySource => Boolean(source));
    if (collected.length > 0) return collected.map((source: AgentActivitySource) => ({ type: 'source' as const, source }));
    return [{ type: 'activity', phase: 'searching', label: '已完成一次搜索' }];
  }
  if (type === 'response.failed' || type === 'response.incomplete') {
    const error = frame.response?.error || frame.error;
    const detail = textValue(error?.message) || textValue(error?.code) || textValue(frame.response?.incomplete_details?.reason);
    return [{
      type: 'failed',
      message: detail
        ? '联网响应未完成，请显式重试'
        : type === 'response.incomplete' ? '联网响应未完成' : '联网响应失败',
    }];
  }
  const annotation = frame.annotation || frame.part || (frame.delta && typeof frame.delta === 'object' ? frame.delta : null) || (type === 'url_citation' ? frame : null);
  if (annotation?.type === 'url_citation' && (type.includes('annotation') || type === 'url_citation' || frame.annotation || frame.part)) {
    const source = responseSource(annotation);
    return source ? [{ type: 'source', source: { ...source, type: 'provider_summary' } }] : [];
  }
  return [];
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
      const { text, thought } = part as { text?: unknown; thought?: unknown };
      return thought !== true && typeof text === 'string' ? text : '';
    }).join('');
  } catch {
    return '';
  }
}


export interface AgentActivitySource {
  title: string;
  url: string;
  type?: 'provider_search' | 'provider_summary';
}
export type AgentModelChunk =
  | { type: 'text'; text: string }
  | { type: 'activity'; phase: 'thinking' | 'searching' | 'reading'; label: string }
  | { type: 'source'; source: AgentActivitySource }
  | { type: 'summary'; text: string }
  | { type: 'failed'; message: string }
  | { type: 'completed' };
export interface AgentProviderAdapter { parse(raw:string):AgentModelChunk[]; }
/** Raw provider frames cannot escape this adapter. All adapters use the same transport/fallback. */
export function agentProviderAdapter(protocol:string):AgentProviderAdapter {
  return { parse(raw) {
    if (raw==='[DONE]') return protocol === 'openai-responses' ? [] : [{type:'completed'}];
    let frame: ProviderStreamFrame;
    try { frame=JSON.parse(raw); } catch { return []; }
    if (frame?.error || frame?.type==='error') throw new HttpError(502,'语言模型流式响应异常');
    const responseChunks = ['openai-messages', 'openai-responses'].includes(protocol) ? responsesActivityChunks(frame) : [];
    const responseText = responseChunks.find(chunk => chunk.type === 'text');
    const text=responseText?.type==='text'?responseText.text:protocol==='google-gemini'?deltaFromGeminiFrame(raw):protocol==='anthropic-messages'?(frame?.type==='content_block_delta'&&typeof frame.delta==='object'&&frame.delta?.type==='text_delta'?frame.delta.text:''):deltaFromOpenAiFrame(raw);
    const completed=protocol==='anthropic-messages'?frame?.type==='message_stop':protocol==='google-gemini'?Boolean(frame?.candidates?.[0]?.finishReason):frame?.type==='response.completed'||Boolean(frame?.choices?.[0]?.finish_reason);
    return [
      ...responseChunks.filter(chunk => chunk.type !== 'text'),
      ...(typeof text==='string'&&text?[{type:'text' as const,text}]:[]),
      ...(completed?[{type:'completed' as const}]:[]),
    ];
  } };
}
