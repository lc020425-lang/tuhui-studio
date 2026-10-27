import { HttpError } from '../utils/httpError';
import {
  CustomLanguageApiProtocol,
  isCustomLanguageApiProtocol,
  resolveGeminiNativeBaseUrl,
} from './aiProviders/customOpenAICompatible';
import { getGlobalOutboundProxyUrl, outboundFetch } from './aiProviders/proxyFetch';

export interface LanguageChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{
    type: 'text' | 'image_url';
    text?: string;
    image_url?: { url: string };
  }>;
}

export interface LanguageChatRequest {
  model: string;
  apiKey: string;
  baseUrl: string;
  apiProtocol: CustomLanguageApiProtocol;
  messages: LanguageChatMessage[];
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LanguageChatResult {
  ok: boolean;
  status: number;
  content: string;
  payload: LanguageChatPayload;
}

export interface LanguageChatPayload {
  choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
  content?: unknown;
  candidates?: unknown;
  error?: { message?: unknown; type?: unknown };
  message?: unknown;
}

const IMAGE_DATA_URI = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/i;

export function normalizeLanguageApiProtocol(value: unknown): CustomLanguageApiProtocol {
  return isCustomLanguageApiProtocol(value) ? value : 'openai-messages';
}

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function messageText(message: LanguageChatMessage): string {
  if (typeof message.content === 'string') return message.content;
  return message.content.flatMap(part => (
    part.type === 'text' && typeof part.text === 'string' ? [part.text] : []
  )).join('\n').trim();
}

export function messageImages(message: LanguageChatMessage): Array<{ mimeType: string; data: string }> {
  if (typeof message.content === 'string') return [];
  return message.content.flatMap(part => {
    if (part.type !== 'image_url' || typeof part.image_url?.url !== 'string') return [];
    const match = IMAGE_DATA_URI.exec(part.image_url.url);
    return match ? [{ mimeType: match[1].toLowerCase(), data: match[2] }] : [];
  });
}

function hasImageParts(messages: LanguageChatMessage[]): boolean {
  return messages.some(message => messageImages(message).length > 0);
}

function flattenPrompt(messages: LanguageChatMessage[]): string {
  return messages
    .map(message => `${message.role}: ${messageText(message)}`)
    .filter(line => !line.endsWith(':'))
    .join('\n\n');
}

function contentFromUnknown(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value.flatMap(part => {
      if (typeof part === 'string') return [part];
      if (!part || typeof part !== 'object') return [];
      const record = part as Record<string, unknown>;
      if (typeof record.text === 'string') return [record.text];
      return [];
    }).join('').trim();
  }
  return '';
}

export function languageChatContent(payload: LanguageChatPayload): string {
  const chat = payload.choices?.[0]?.message?.content;
  if (chat !== undefined) {
    const text = contentFromUnknown(chat);
    if (text) return text;
  }
  const completion = payload.choices?.[0]?.text;
  if (typeof completion === 'string' && completion.trim()) return completion.trim();

  const anthropic = contentFromUnknown(payload.content);
  if (anthropic) return anthropic;

  if (Array.isArray(payload.candidates)) {
    for (const candidate of payload.candidates) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
      const content = (candidate as { content?: { parts?: unknown } }).content;
      const parts = content && typeof content === 'object' ? content.parts : undefined;
      const text = contentFromUnknown(parts);
      if (text) return text;
    }
  }
  return '';
}

export function languageChatErrorMessage(payload: LanguageChatPayload, status: number, fallback: string): string {
  const raw = typeof payload.error?.message === 'string'
    ? payload.error.message
    : typeof payload.message === 'string'
      ? payload.message
      : '';
  const sanitized = raw
    .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, '[image]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/(x-api-key|x-goog-api-key|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 280);
  return sanitized || `${fallback} (HTTP ${status})`;
}

function shouldRetryWithoutJsonMode(result: LanguageChatResult): boolean {
  if (result.ok || result.status !== 400) return false;
  const message = languageChatErrorMessage(result.payload, result.status, '');
  return /response[\s_-]?format|json[\s_-]?(?:object|mode)|responseMimeType|application\/json/i.test(message);
}

function openaiHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

function buildRequest(input: LanguageChatRequest, jsonMode: boolean): { url: string; headers: Record<string, string>; body: unknown } {
  const protocol = normalizeLanguageApiProtocol(input.apiProtocol);
  const temperature = input.temperature ?? 0.2;
  const maxTokens = input.maxTokens ?? 1_024;

  if (protocol === 'openai-completions') {
    if (hasImageParts(input.messages)) {
      throw new HttpError(400, 'The OpenAI Completions protocol does not support image inputs');
    }
    return {
      url: endpoint(input.baseUrl, 'completions'),
      headers: openaiHeaders(input.apiKey),
      body: {
        model: input.model,
        prompt: flattenPrompt(input.messages),
        temperature,
        max_tokens: maxTokens,
      },
    };
  }

  if (protocol === 'anthropic-messages') {
    const system = input.messages.filter(message => message.role === 'system').map(messageText).filter(Boolean).join('\n\n');
    const messages = input.messages.filter(message => message.role !== 'system').map(message => {
      const images = messageImages(message);
      const text = messageText(message);
      const content = [
        ...(text ? [{ type: 'text', text }] : []),
        ...images.map(image => ({
          type: 'image',
          source: { type: 'base64', media_type: image.mimeType, data: image.data },
        })),
      ];
      return { role: message.role, content: content.length > 0 ? content : [{ type: 'text', text: '' }] };
    });
    return {
      url: endpoint(input.baseUrl, 'messages'),
      headers: {
        'x-api-key': input.apiKey,
        'anthropic-version': '2023-06-01',
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: {
        model: input.model,
        max_tokens: maxTokens,
        temperature,
        ...(system ? { system } : {}),
        messages,
      },
    };
  }

  if (protocol === 'google-gemini') {
    const model = input.model.replace(/^models\//, '').trim();
    if (!/^[A-Za-z0-9._-]+$/.test(model)) throw new HttpError(400, 'Invalid Gemini model name');
    const system = input.messages.filter(message => message.role === 'system').map(messageText).filter(Boolean).join('\n\n');
    const contents = input.messages.filter(message => message.role !== 'system').map(message => {
      const text = messageText(message);
      const images = messageImages(message);
      return {
        role: message.role === 'assistant' ? 'model' : 'user',
        parts: [
          ...images.map(image => ({ inlineData: { mimeType: image.mimeType, data: image.data } })),
          ...(text ? [{ text }] : []),
        ],
      };
    });
    return {
      url: endpoint(resolveGeminiNativeBaseUrl(input.baseUrl), `models/${model}:generateContent`),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'x-goog-api-key': input.apiKey,
        Authorization: `Bearer ${input.apiKey}`,
      },
      body: {
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents,
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens,
          ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      },
    };
  }

  return {
    url: endpoint(input.baseUrl, 'chat/completions'),
    headers: openaiHeaders(input.apiKey),
    body: {
      model: input.model,
      messages: input.messages,
      temperature,
      max_tokens: maxTokens,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    },
  };
}

async function postLanguageChat(input: LanguageChatRequest, jsonMode: boolean): Promise<LanguageChatResult> {
  const request = buildRequest(input, jsonMode);
  let response: globalThis.Response;
  try {
    response = await outboundFetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs ?? 60_000)]) : AbortSignal.timeout(input.timeoutMs ?? 60_000),
    });
  } catch (error) {
    if (input.signal?.aborted) throw new HttpError(499, '请求已取消');
    if (error instanceof HttpError) throw error;
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new HttpError(504, 'The language model request timed out');
    }
    const proxy = getGlobalOutboundProxyUrl();
    throw new HttpError(502, proxy
      ? 'Unable to reach the language model through the configured outbound proxy'
      : 'Unable to reach the language model');
  }

  const payload = await response.json().catch(() => ({})) as LanguageChatPayload;
  if (input.signal?.aborted) throw new HttpError(499, '请求已取消');
  return {
    ok: response.ok,
    status: response.status,
    content: languageChatContent(payload),
    payload,
  };
}

export async function requestLanguageChat(input: LanguageChatRequest): Promise<LanguageChatResult> {
  const jsonMode = input.jsonMode === true;
  let result = await postLanguageChat(input, jsonMode);
  if (jsonMode && shouldRetryWithoutJsonMode(result)) {
    result = await postLanguageChat(input, false);
  }
  return result;
}
