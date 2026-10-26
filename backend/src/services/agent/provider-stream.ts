import { logAgent } from './observability';
import { agentProviderAdapter, buildStreamRequest, supportsNativeStream } from './provider-adapters';
import { HttpError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { outboundFetch } from '../aiProviders/proxyFetch';
import {
  normalizeLanguageApiProtocol,
  requestLanguageChat,
  type LanguageChatMessage,
  type LanguageChatPayload,
  type LanguageChatResult,
} from '../languageClient';
import { requestLanguageChatWithFailover } from '../languageFailover';
import type { ResolvedLanguageModel } from '../languageModelConfig';
export interface StreamLanguageChatInput {
  resolved: ResolvedLanguageModel;
  messages: LanguageChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /** 客户端断开时中断上游请求。 */
  signal?: AbortSignal;
  onDelta: (text: string) => void;
  trace?: { sessionId: string; messageId: string; agentTurnId: string; traceId: string };
  /** 超过这个时间没有任何增量就回退到一次性请求。 */
  firstTokenTimeoutMs?: number;
  /** 整条流的总时长上限。 */
  timeoutMs?: number;
}

export interface StreamLanguageChatResult {
  ok: boolean;
  status: number;
  content: string;
  /** true 表示本次内容来自一次性请求（上游不支持流式或流式失败）。 */
  degraded: boolean;
}

const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 3_000;
const DEFAULT_STREAM_TIMEOUT_MS = 120_000;
/** 上游流式协议里，单次读取允许的最长等待，避免半开连接挂死整轮。 */
const READ_IDLE_TIMEOUT_MS = 45_000;

type StreamOutcome =
  | { kind: 'ok'; content: string }
  | { kind: 'degraded'; reason: string; status: number };

async function readStream(
  response: globalThis.Response,
  protocol: string,
  onDelta: (text: string) => void,
  controller: AbortController,
  state: { firstDelta: boolean; firstTokenTimer: NodeJS.Timeout | undefined },
): Promise<StreamOutcome> {
  const body = response.body;
  if (!body) return { kind: 'degraded', reason: '上游没有返回响应体', status: response.status };

  const adapter = agentProviderAdapter(protocol);
  let completed = false;
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = '';
  let content = '';
  // 半开连接守卫：首字之后若长时间没有新数据就主动 abort，
  // 否则 `reader.read()` 会一直挂着，整轮对话永远不结束。
  let idleTimer: NodeJS.Timeout | undefined;
  const refreshIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), READ_IDLE_TIMEOUT_MS);
    if (typeof idleTimer.unref === 'function') idleTimer.unref();
  };

  const flushBuffered = () => {
    // SSE 事件以空行分隔；只处理完整的帧，最后半帧留到下一次读取。
    buffer = buffer.replace(/\r\n/g,'\n');
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() ?? '';
    for (const chunk of chunks) {
      const dataLines = chunk
        .split('\n')
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart());
      if (dataLines.length === 0) continue;
      for (const part of adapter.parse(dataLines.join('\n'))) {
        if (part.type === 'completed') { completed = true; continue; }
        const delta = part.text;
        if (!state.firstDelta) { state.firstDelta = true; if (state.firstTokenTimer) clearTimeout(state.firstTokenTimer); }
        content += delta; onDelta(delta);
      }
    }
  };

  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  controller.signal.addEventListener('abort',onAbort,{once:true});
  refreshIdleTimer();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      refreshIdleTimer();
      if (value) buffer += decoder.decode(value, { stream: true });
      flushBuffered();
      if (completed) { await reader.cancel(); break; }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      buffer += '\n\n';
      flushBuffered();
    }
  } catch (error) {
    try { await reader.cancel(); } catch { /* already closed */ }
    const aborted = controller.signal.aborted;
    const reason = aborted
      ? state.firstDelta ? '上游流式响应中断或长时间无新数据' : '上游在 3 秒内没有返回内容'
      : error instanceof Error ? error.message : '读取上游流时出错';
    return { kind: 'degraded', reason, status: response.status };
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    controller.signal.removeEventListener('abort',onAbort);
    reader.releaseLock();
  }

  return { kind: 'ok', content };
}

/** 回退：一次性拿到完整文本，由上层分块推给前端。 */
async function fallbackComplete(
  input: StreamLanguageChatInput,
  reason: string,
): Promise<LanguageChatResult & { degraded: true }> {
  logger.warn('agent_model_fallback', { ...input.trace, reason: 'stream_unavailable', protocol: input.resolved.apiProtocol });
  const request = {
    signal: input.signal,
    messages: input.messages,
    temperature: input.temperature ?? 0.4,
    maxTokens: input.maxTokens ?? 2_000,
    timeoutMs: input.timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS,
  };
  const result = input.resolved.fallbacks?.length
    ? await requestLanguageChatWithFailover(input.resolved, request)
    : await requestLanguageChat({
      ...request,
      model: input.resolved.model,
      apiKey: input.resolved.apiKey,
      baseUrl: input.resolved.baseUrl,
      apiProtocol: input.resolved.apiProtocol,
    });
  return { ...result, degraded: true };
}

/**
 * 真流式调用语言模型，失败自动降级为一次性请求。
 *
 * 降级触发条件：上游非 2xx、content-type 不是 text/event-stream、3 秒内没有增量、
 * 或协议本身不支持流式（openai-completions / anthropic-messages）。
 */
export async function streamLanguageChat(input: StreamLanguageChatInput): Promise<StreamLanguageChatResult> {
  if (input.signal?.aborted) throw new HttpError(499,'请求已取消');
  const protocol = normalizeLanguageApiProtocol(input.resolved.apiProtocol);
  if (!supportsNativeStream(protocol)) {
    const result = await fallbackComplete(input, `协议 ${protocol} 未实现流式`);
    return { ok: result.ok, status: result.status, content: result.content, degraded: true };
  }
  if (input.signal?.aborted) throw new HttpError(499, '请求已取消');

  let request: ReturnType<typeof buildStreamRequest>;
  try {
    request = buildStreamRequest(input);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, '语言模型请求配置不合法');
  }

  const controller = new AbortController();
  const state: { firstDelta: boolean; firstTokenTimer: NodeJS.Timeout | undefined } = {
    firstDelta: false,
    firstTokenTimer: undefined,
  };
  const onClientAbort = () => controller.abort();
  input.signal?.addEventListener('abort', onClientAbort, { once: true });

  state.firstTokenTimer = setTimeout(() => {
    if (!state.firstDelta) controller.abort();
  }, input.firstTokenTimeoutMs ?? DEFAULT_FIRST_TOKEN_TIMEOUT_MS);
  const totalTimer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS);

  const cleanup = () => {
    if (state.firstTokenTimer) clearTimeout(state.firstTokenTimer);
    clearTimeout(totalTimer);
    input.signal?.removeEventListener('abort', onClientAbort);
  };

  let response: globalThis.Response;
  try {
    response = await outboundFetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: controller.signal,
    });
  } catch (error) {
    cleanup();
    if (input.signal?.aborted) throw new HttpError(499, '请求已取消');
    const result = await fallbackComplete(input, error instanceof Error ? error.message : '连接上游失败');
    if (input.signal?.aborted) throw new HttpError(499, '请求已取消');
    return { ok: result.ok, status: result.status, content: result.content, degraded: true };
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as LanguageChatPayload;
    cleanup();
    const message = `语言模型返回 HTTP ${response.status}`;
    const result = await fallbackComplete(input, message);
    if (input.signal?.aborted) throw new HttpError(499, '请求已取消');
    return {
      ok: result.ok,
      status: result.status,
      content: result.content,
      degraded: true,
    };
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('text/event-stream')) {
    // 上游忽略了 stream:true，直接返回完整 JSON。
    const payload = await response.json().catch(() => ({}));
    cleanup();
    const content = extractNonStreamContent(payload);
    if (content) return { ok: true, status: response.status, content, degraded: true };
    const result = await fallbackComplete(input, '上游返回了非流式响应且内容为空');
    return { ok: result.ok, status: result.status, content: result.content, degraded: true };
  }

  const waitingSince = Date.now();
  let receivedFirst = false;
  const downstreamDelta = input.onDelta;
  const onDelta = (text: string) => { if (!receivedFirst) { receivedFirst = true; logAgent('agent_first_token', { ...input.trace, elapsedMs: Date.now() - waitingSince }); } downstreamDelta(text); };
  const outcome = await readStream(response, protocol, onDelta, controller, state);
  cleanup();

  if (input.signal?.aborted) throw new HttpError(499, '请求已取消');

  if (controller.signal.aborted && state.firstDelta) throw new HttpError(502,'语言模型输出中断，请重试');
  if (controller.signal.aborted && !state.firstDelta) { const result=await fallbackComplete(input,'stream_timeout');return {ok:result.ok,status:result.status,content:result.content,degraded:true}; }
  if (outcome.kind === 'degraded') {
    // 部分内容已经推给前端时不再补发，避免正文重复。
    if (state.firstDelta) {
      throw new HttpError(502, `语言模型输出中断（${outcome.reason}）`);
    }
    const result = await fallbackComplete(input, outcome.reason);
    return {
      ok: result.ok,
      status: result.ok ? response.status : result.status,
      content: result.content,
      degraded: true,
    };
  }

  if (!outcome.content.trim()) {
    const result = await fallbackComplete(input, '流式响应没有正文');
    return { ok: result.ok, status: result.status, content: result.content, degraded: true };
  }

  return { ok: true, status: response.status, content: outcome.content, degraded: false };
}

/** 上游返回完整 JSON 时按 OpenAI / Gemini 两种形状取正文。 */
function extractNonStreamContent(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as {
    content?: Array<{ type?: string; text?: string }>; 
    choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
    candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>;
  };
  if (Array.isArray(record.content)) return record.content.filter(p=>p.type==='text').map(p=>p.text||'').join('');
  const choice = record.choices?.[0];
  if (typeof choice?.message?.content === 'string') return choice.message.content.trim();
  if (typeof choice?.text === 'string') return choice.text.trim();
  const parts = record.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts.map(part => (typeof part.text === 'string' ? part.text : '')).join('').trim();
  }
  return '';
}

/**
 * 把一次性拿到的完整文本按固定大小切块回放，供 SSE 逐块推送。
 * 纯文本，无 IO；编排层拿到降级结果后用它补齐 delta 事件。
 */
export function replayChunks(content: string, size = 28): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < content.length; index += size) {
    chunks.push(content.slice(index, index + size));
  }
  return chunks;
}

