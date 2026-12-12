import { logAgent } from './observability';
import { agentProviderAdapter, buildStreamRequest, supportsNativeStream } from './provider-adapters';
import { HttpError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { outboundFetch } from '../aiProviders/proxyFetch';
import {
  normalizeLanguageApiProtocol,
  languageChatContent,
  requestLanguageChat,
  supportsNativeWebSearch,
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
  onActivity?: (activity: { phase: 'thinking' | 'searching' | 'reading'; label: string }) => void;
  onSource?: (source: { title: string; url: string; type?: 'provider_search' | 'provider_summary' }) => void;
  onPublicSummary?: (text: string) => void;
  /** Off by default. Auto lets the model decide; required forces one search. */
  webSearch?: 'off' | 'auto' | 'required';
  trace?: { sessionId: string; messageId: string; agentTurnId: string; traceId: string };
  /** 等待上游产出首字或首个有效活动（思考/搜索/阅读）的超时上限。 */
  firstTokenTimeoutMs?: number;
  /** 整条流的总时长上限。 */
  timeoutMs?: number;
}

export interface StreamLanguageChatResult {
  ok: boolean;
  status: number;
  content: string;
  /** true 表示本次内容来自一次性请求（上游忽略 stream:true 直接返回 JSON）。 */
  degraded: boolean;
}

const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 30_000;
const MULTIMODAL_FIRST_TOKEN_TIMEOUT_MS = 60_000;
const DEFAULT_STREAM_TIMEOUT_MS = 120_000;
/** 上游流式协议里，单次读取允许的最长等待，避免半开连接挂死整轮。 */
const READ_IDLE_TIMEOUT_MS = 45_000;

type StreamOutcome =
  | { kind: 'ok'; content: string }
  | { kind: 'degraded'; reason: string; status: number };

interface StreamState {
  /** 已收到正文增量。 */
  firstDelta: boolean;
  /** 已收到任何有效上游活动（搜索、阅读、来源、思考摘要）。 */
  firstActivity: boolean;
  firstTokenTimer: NodeJS.Timeout | undefined;
  /** 上游明确报告失败或未完成时记录原因。 */
  failureReason: string;
}

async function readStream(
  response: globalThis.Response,
  protocol: string,
  onDelta: (text: string) => void,
  controller: AbortController,
  state: StreamState,
  hooks: Pick<StreamLanguageChatInput, 'onActivity' | 'onSource' | 'onPublicSummary'> = {},
  /** Responses 协议必须显式收到 completed 才算成功。 */
  requiresCompletion = false,
): Promise<StreamOutcome> {
  const body = response.body;
  if (!body) return { kind: 'degraded', reason: '上游没有返回响应体', status: response.status };

  const adapter = agentProviderAdapter(protocol);
  let responsesFrameSeen = protocol === 'openai-responses';
  let completed = false;
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = '';
  let content = '';
  let terminalFailure = false;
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
      const raw = dataLines.join('\n');
      if (/"type"\s*:\s*"response\./.test(raw)) responsesFrameSeen = true;
      if (responsesFrameSeen && raw === '[DONE]') continue;
      for (const part of adapter.parse(raw)) {
        if (part.type === 'completed') { completed = true; continue; }
        if (part.type === 'failed') { state.failureReason = part.message; terminalFailure = true; continue; }
        if (part.type === 'activity') {
          state.firstActivity = true;
          if (state.firstTokenTimer) { clearTimeout(state.firstTokenTimer); state.firstTokenTimer = undefined; }
          hooks.onActivity?.(part);
          continue;
        }
        if (part.type === 'source') {
          state.firstActivity = true;
          if (state.firstTokenTimer) { clearTimeout(state.firstTokenTimer); state.firstTokenTimer = undefined; }
          hooks.onSource?.(part.source);
          continue;
        }
        if (part.type === 'summary') {
          state.firstActivity = true;
          if (state.firstTokenTimer) { clearTimeout(state.firstTokenTimer); state.firstTokenTimer = undefined; }
          hooks.onPublicSummary?.(part.text);
          continue;
        }
        const delta = part.text;
        if (!delta) continue;
        if (!state.firstDelta) {
          state.firstDelta = true;
          state.firstActivity = true;
          if (state.firstTokenTimer) { clearTimeout(state.firstTokenTimer); state.firstTokenTimer = undefined; }
        }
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
      if (completed || terminalFailure) { await reader.cancel(); break; }
    }
    buffer += decoder.decode();
    if (buffer.trim() && !terminalFailure) {
      buffer += '\n\n';
      flushBuffered();
    }
  } catch (error) {
    try { await reader.cancel(); } catch { /* already closed */ }
    const aborted = controller.signal.aborted;
    const reason = aborted
      ? state.firstDelta || state.firstActivity ? '上游流式响应中断或长时间无新数据' : '上游在 3 秒内没有返回内容'
      : error instanceof Error ? error.message : '读取上游流时出错';
    return { kind: 'degraded', reason, status: response.status };
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    controller.signal.removeEventListener('abort',onAbort);
    reader.releaseLock();
  }

  // 上游明确报错优先于正文是否为空：即使已输出部分内容也不能当成功。
  if (state.failureReason) return { kind: 'degraded', reason: state.failureReason, status: response.status };
  // Responses 必须显式 completed；只收到半截正文就 EOF 视为未完成。
  if (requiresCompletion && !completed) {
    return { kind: 'degraded', reason: '联网响应未正常结束（缺少完成事件）', status: response.status };
  }

  return { kind: 'ok', content };
}

/** 回退：一次性拿到完整文本，由上层分块推给前端。 */
async function fallbackComplete(
  input: StreamLanguageChatInput,
): Promise<LanguageChatResult & { degraded: true }> {
  logger.warn('agent_model_fallback', { ...input.trace, reason: 'stream_unavailable', protocol: input.resolved.apiProtocol });
  // 降级只对支持的协议携带搜索工具，否则上游会直接 400。
  const webSearch = input.webSearch && supportsNativeWebSearch(input.resolved.apiProtocol, input.resolved)
    ? input.webSearch
    : undefined;
  const request = {
    signal: input.signal,
    messages: input.messages,
    temperature: input.temperature ?? 0.4,
    maxTokens: input.maxTokens ?? 2_000,
    timeoutMs: input.timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS,
    webSearch,
  };
  const result = input.resolved.fallbacks?.length
    ? await requestLanguageChatWithFailover(input.resolved, request)
    : await requestLanguageChat({
      ...request,
      model: input.resolved.model,
      apiKey: input.resolved.apiKey,
      baseUrl: input.resolved.baseUrl,
      apiProtocol: input.resolved.apiProtocol,
      capabilities: input.resolved.capabilities,
      capabilityVerification: input.resolved.capabilityVerification,
    });
  collectNonStreamEvidence(result.payload, input);
  const payload = result.payload as LanguageChatPayload & { status?: string };
  if (payload.error || ['failed', 'incomplete', 'cancelled'].includes(payload.status || '') || (input.resolved.apiProtocol === 'openai-responses' || webSearch && webSearch !== 'off') && payload.status !== 'completed') throw new HttpError(502, '语言模型响应未完成');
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
  const canSearch = supportsNativeWebSearch(protocol, input.resolved);
  if (input.webSearch === 'required' && !canSearch) throw new HttpError(400, '所选通道的联网搜索能力未验证或不支持');
  input = { ...input, webSearch: canSearch ? input.webSearch : 'off' };
  if (!supportsNativeStream(protocol) || input.resolved.capabilities?.streaming === false) {
    const result = await fallbackComplete(input);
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
  const state: StreamState = {
    firstDelta: false,
    firstActivity: false,
    firstTokenTimer: undefined,
    failureReason: '',
  };
  const onClientAbort = () => controller.abort();
  input.signal?.addEventListener('abort', onClientAbort, { once: true });

  const isResponsesSearch = protocol === 'openai-responses' || protocol === 'openai-messages' && Boolean(input.webSearch && input.webSearch !== 'off');
  const hasImageAttachments = input.messages.some(message => (
    Array.isArray(message.content) && message.content.some(part => part.type === 'image_url')
  ));

  state.firstTokenTimer = setTimeout(() => {
    // 已有搜索/阅读等活动说明上游正在工作，不能按“无响应”中断并重发。
    if (!state.firstDelta && !state.firstActivity) controller.abort();
  }, input.firstTokenTimeoutMs ?? (hasImageAttachments ? MULTIMODAL_FIRST_TOKEN_TIMEOUT_MS : isResponsesSearch ? READ_IDLE_TIMEOUT_MS : DEFAULT_FIRST_TOKEN_TIMEOUT_MS));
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
  } catch {
    cleanup();
    if (input.signal?.aborted) throw new HttpError(499, '请求已取消');
    // 请求已经发出，受理结果未知，不能通过第二次 POST 猜测恢复。
    throw new HttpError(controller.signal.aborted ? 504 : 502, '语言模型连接中断，受理结果未知，请显式重试');
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    cleanup();
    if (input.signal?.aborted) throw new HttpError(499, '请求已取消');
    return { ok: false, status: response.status, content: '', degraded: false };
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('text/event-stream')) {
    // 上游忽略了 stream:true，直接返回完整 JSON。
    try {
      const payload: unknown = await response.json();
      if (input.signal?.aborted) throw new HttpError(499, '请求已取消');
      if (!payload || typeof payload !== 'object') throw new HttpError(502, '语言模型响应无效');
      const record = payload as LanguageChatPayload & { status?: string; response?: { status?: string } };
      collectNonStreamEvidence(payload, input);
      if (record.error || ['failed', 'incomplete', 'cancelled'].includes(record.status || record.response?.status || '')) {
        throw new HttpError(502, '语言模型响应未完成');
      }
      if (isResponsesSearch && record.status !== 'completed') throw new HttpError(502, '联网响应缺少完成状态');
      const content = languageChatContent(record);
      if (!content.trim()) throw new HttpError(502, '语言模型没有返回正文');
      return { ok: true, status: response.status, content, degraded: true };
    } catch (error) {
      if (input.signal?.aborted) throw new HttpError(499, '请求已取消');
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, '语言模型响应读取中断');
    } finally { cleanup(); }
  }

  const waitingSince = Date.now();
  let receivedFirst = false;
  const downstreamDelta = input.onDelta;
  const onDelta = (text: string) => { if (!receivedFirst) { receivedFirst = true; logAgent('agent_first_token', { ...input.trace, elapsedMs: Date.now() - waitingSince }); } downstreamDelta(text); };
  let outcome: StreamOutcome;
  try { outcome = await readStream(response, protocol, onDelta, controller, state, input, true); }
  finally { cleanup(); }

  if (input.signal?.aborted) throw new HttpError(499, '请求已取消');

  // 上游已经产出正文或执行过搜索/阅读，重发会产生重复内容与重复计费。
  const upstreamStarted = state.firstDelta || state.firstActivity;

  if (controller.signal.aborted && upstreamStarted) throw new HttpError(502,'语言模型输出中断，请重试');
  if (controller.signal.aborted && !upstreamStarted) throw new HttpError(504, '等待供应商响应超时，受理结果未知');
  if (outcome.kind === 'degraded') {
    // 部分内容或搜索活动已经产生时不再补发，避免正文重复和重复付费。
    if (upstreamStarted) {
      throw new HttpError(502, '语言模型输出中断，已保留部分内容，请显式重试');
    }
    throw new HttpError(502, '语言模型响应未完成，请显式重试');
  }

  if (!outcome.content.trim()) {
    // 搜索已经执行但没有正文时，重发只会再花一次钱；直接报可读错误。
    if (state.firstActivity) throw new HttpError(502, '联网搜索已完成，但模型没有返回正文，请重试');
    throw new HttpError(502, '语言模型没有返回正文，请显式重试');
  }

  return { ok: true, status: response.status, content: outcome.content, degraded: false };
}

/** 非流式响应与 SSE 共用来源/公开摘要边界，不把原始 reasoning 暴露出去。 */
function collectNonStreamEvidence(payload: unknown, input: StreamLanguageChatInput): void {
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const record = value as Record<string, unknown>;
    if (typeof record.url === 'string' && ['url_citation', 'open_page', 'url'].includes(String(record.type))) {
      input.onSource?.({ url: record.url, title: typeof record.title === 'string' ? record.title : record.url, type: record.type === 'url_citation' ? 'provider_summary' : 'provider_search' });
    }
    if (record.type === 'web_search_call' && record.action && typeof record.action === 'object') {
      const action = record.action as { type?: string; url?: string; sources?: Array<{ url?: string; title?: string }> };
      if (action.type === 'open_page' && action.url) input.onSource?.({ url: action.url, title: action.url });
      action.sources?.forEach(source => { if (source.url) input.onSource?.({ url: source.url, title: source.title || source.url }); });
    }
    if (record.type === 'summary_text' && typeof record.text === 'string') input.onPublicSummary?.(record.text);
    Object.entries(record).forEach(([key, child]) => { if (key !== 'reasoning_text') visit(child); });
  };
  visit(payload);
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

