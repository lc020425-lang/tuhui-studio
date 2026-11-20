import { useUserStore } from '../store';
import { apiClient } from '../core/http/client';

/**
 * 作图 Agent 的前端 API 层。
 *
 * REST 复用 `core/http/client.ts` 的共享 axios 实例（baseURL `/api`、自动带 token、统一错误文案）；
 * SSE 必须用 `fetch` + `ReadableStream`，因为 axios 无法逐块读取响应体。
 * 字段名与 `backend/src/routes/agent.ts` / `services/agentChat.ts` 严格一致。
 */

export const AGENT_API_PREFIX = '/agent';
export const AGENT_MAX_TEXT_LENGTH = 8_000;
export const AGENT_MAX_IMAGES_PER_TURN = 4;

export type AgentMessageStatus = 'pending' | 'streaming' | 'completed' | 'failed' | 'cancelled';
export type AgentImageStatus = 'pending' | 'running' | 'completed' | 'failed';
export type AgentMessageRole = 'user' | 'assistant';

export interface AgentLanguageModelOption {
  value: string;
  label: string;
  provider: string;
  model: string;
}

export interface AgentModelCatalog {
  defaultImageModel?: AgentImageModelOption | null;
  imageModels?: AgentImageModelOption[];
  imageModelsError?: string;
  defaultModel: string;
  items: AgentLanguageModelOption[];
}

export interface AgentChatImageView {
  id: string;
  position: number;
  status: AgentImageStatus;
  prompt: string;
  imageUrl: string | null;
  thumbnailUrl: string | null;
  error: string;
  generationId: string | null;
}

export interface AgentVersion {
  revision?: number;
  textOffset?: number;
  offsetUnit?: 'utf16';
  eventId?: string;
  occurredAt?: string;
}
export interface SourceRecord {
  id: string; url: string; title: string;
  type: 'provider_search' | 'provider_summary' | 'application_search' | 'text_link';
  observedAt: string; eventId: string;
}
export interface AgentPublicSummary {
  id: string; text: string; type: 'publicSummary'; observedAt: string; eventId: string;
}
export interface AgentActivity {
  phase: 'waiting' | 'thinking' | 'searching' | 'reading';
  label: string;
  observedAt?: string;
  eventId?: string;
}

/**
 * 取消接口的附加摘要：文本已停，但已提交的图片会继续跑完。
 * 详情与取消响应均可返回，界面按真实停止结果展示。
 */
export interface AgentCancelSummary {
  textStopped: boolean;
  pendingImages: number | null;
  unsubmittedStopped: boolean;
  acceptedImagesContinue: boolean | 'unknown';
  reason: string;
}

export interface AgentChatMessage extends AgentVersion {
  position?: number;
  sources?: SourceRecord[];
  activities?: AgentActivity[];
  publicSummaries?: AgentPublicSummary[];
  needsDetail?: boolean;
  attachments?: ChatAttachment[];
  activity?: AgentActivity | null;
  updatedAt?: string;
  /** 取消接口及后续详情返回。 */
  cancel?: AgentCancelSummary;
  id: string;
  role: AgentMessageRole;
  content: string;
  status: AgentMessageStatus;
  error: string;
  images: AgentChatImageView[];
  imageCount: number;
  provider: string;
  model: string;
  createdAt: string;
  completedAt: string | null;
}

export type AgentBranchMode = 'continue' | 'retry' | 'edit';
export interface AgentBranchInfo {
  sourceSessionId: string;
  sourceMessageId: string;
  mode: AgentBranchMode;
  createdAt: string;
  hasSourceImages: boolean;
  draft?: { content: string; attachments: ChatAttachment[] };
}
export interface CreateAgentBranchPayload {
  sourceMessageId: string;
  mode: AgentBranchMode;
  requestId: string;
  expectedRevision?: number;
}

export interface AgentChatSession {
  branch?: AgentBranchInfo;
  id: string;
  title: string;
  provider: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  lastMessagePreview: string;
}

export interface AgentImageModelOption {
  provider: string;
  model: string;
  label: string;
}

export interface AgentChatSessionDetail {
  olderCursor?: number | null;
  session: AgentChatSession;
  messages: AgentChatMessage[];
  imageModels: AgentImageModelOption[];
}

export interface CreateAgentSessionPayload {
  provider?: string;
  model?: string;
  title?: string;
}

export interface UpdateAgentSessionPayload {
  title?: string;
  provider?: string;
  model?: string;
}

export interface SubmitAgentMessagePayload {
  attachmentIds?: string[];
  imageProvider?: string;
  imageModel?: string;
  requestId?: string;
  content: string;
  provider?: string;
  model?: string;
}

// ─── REST ────────────────────────────────────────────────────────────────────

export const getAgentModels = () =>
  apiClient.get<AgentModelCatalog>(`${AGENT_API_PREFIX}/models`).then(response => response.data);

export const getAgentSessions = (limit = 50) =>
  apiClient.get<{ items: AgentChatSession[] }>(`${AGENT_API_PREFIX}/sessions`, { params: { limit } })
    .then(response => response.data.items);

export const createAgentSession = (payload: CreateAgentSessionPayload = {}) =>
  apiClient.post<AgentChatSession>(`${AGENT_API_PREFIX}/sessions`, payload).then(response => response.data);

export const getAgentSession = (id: string, before?: number) =>
  apiClient.get<AgentChatSessionDetail>(`${AGENT_API_PREFIX}/sessions/${encodeURIComponent(id)}`, { params: before === undefined ? undefined : {before}, timeout: 20_000 })
    .then(response => response.data);

export const createAgentBranch = (id: string, payload: CreateAgentBranchPayload) =>
  apiClient.post<AgentChatSessionDetail>(`${AGENT_API_PREFIX}/sessions/${encodeURIComponent(id)}/branches`, payload)
    .then(response => response.data);

export const updateAgentSession = (id: string, payload: UpdateAgentSessionPayload) =>
  apiClient.patch<AgentChatSession>(`${AGENT_API_PREFIX}/sessions/${encodeURIComponent(id)}`, payload)
    .then(response => response.data);

export const deleteAgentSession = (id: string) =>
  apiClient.delete<{ success: true }>(`${AGENT_API_PREFIX}/sessions/${encodeURIComponent(id)}`)
    .then(response => response.data);

export const cancelAgentMessage = (sessionId: string, messageId: string) =>
  apiClient.post<AgentChatMessage>(
    `${AGENT_API_PREFIX}/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/cancel`,
  ).then(response => response.data);

// ─── SSE ─────────────────────────────────────────────────────────────────────

export interface AgentSessionEvent { eventId: string; sessionId: string; type: string; occurredAt: string; payload: { detail?: AgentChatSessionDetail; messages?: AgentChatMessage[] } }
export interface AgentSseHandlers {
  onUpdate?: (payload: AgentSessionEvent) => void;
  onStart?: (payload: AgentVersion & {
    messageId: string;
    userMessageId: string;
    position: number;
    provider?: string;
    model?: string;
  }) => void;
  onDelta?: (payload: AgentVersion & { text: string; offset?: number }) => void;
  onStatus?: (payload: AgentVersion & { messageId?: string; phase?: 'waiting' | 'thinking' | 'searching' | 'reading'; label?: string; sources?: SourceRecord[]; activities?: AgentActivity[]; publicSummaries?: AgentPublicSummary[]; cancel?: AgentCancelSummary }) => void;
  onImage?: (payload: AgentVersion & {
    imageId: string;
    generationId: string | null;
    position: number;
    prompt: string;
    status: AgentImageStatus;
  }) => void;
  onImageUpdate?: (payload: AgentVersion & {
    imageId: string;
    status: AgentImageStatus;
    imageUrl?: string;
    thumbnailUrl?: string;
    error?: string;
  }) => void;
  onDone?: (payload: AgentVersion & {
    sources?: SourceRecord[];
    activities?: AgentActivity[];
    publicSummaries?: AgentPublicSummary[];
    cancel?: AgentCancelSummary;
    messageId: string;
    content: string;
    imageCount: number;
    status: AgentMessageStatus;
  }) => void;
  onError?: (payload: AgentVersion & { message: string; code: string; messageId?: string }) => void;
}

interface SseFrame {
  event: string;
  data: string;
}

/** 从缓冲区里切出完整帧，返回剩余未完成的尾巴。 */
function drainFrames(buffer: string): { frames: SseFrame[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  const frames: SseFrame[] = [];
  for (const part of parts) {
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of part.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      // 注释行（以 ':' 开头，心跳）直接忽略。
    }
    if (dataLines.length > 0) frames.push({ event, data: dataLines.join('\n') });
  }
  return { frames, rest };
}

function dispatchFrame(frame: SseFrame, handlers: AgentSseHandlers): void {
  let payload: unknown;
  try {
    payload = JSON.parse(frame.data);
  } catch {
    return;
  }
  if (!payload || typeof payload !== 'object') return;
  const envelope = payload as Record<string, unknown>;
  if (frame.event !== 'update' && envelope.payload && typeof envelope.payload === 'object') {
    payload = { ...envelope.payload, ...Object.fromEntries(['messageId', 'revision', 'textOffset', 'offsetUnit', 'eventId', 'occurredAt'].filter(key => envelope[key] !== undefined).map(key => [key, envelope[key]])) };
  }
  switch (frame.event) {
    case 'update': handlers.onUpdate?.(payload as AgentSessionEvent); break;
    case 'start':
      handlers.onStart?.(payload as Parameters<NonNullable<AgentSseHandlers['onStart']>>[0]);
      break;
    case 'delta':
      handlers.onDelta?.(payload as { text: string });
      break;
    case 'status':
      handlers.onStatus?.(payload as Parameters<NonNullable<AgentSseHandlers['onStatus']>>[0]);
      break;
    case 'image':
      handlers.onImage?.(payload as Parameters<NonNullable<AgentSseHandlers['onImage']>>[0]);
      break;
    case 'image-update':
      handlers.onImageUpdate?.(payload as Parameters<NonNullable<AgentSseHandlers['onImageUpdate']>>[0]);
      break;
    case 'done':
      handlers.onDone?.(payload as Parameters<NonNullable<AgentSseHandlers['onDone']>>[0]);
      break;
    case 'error':
      handlers.onError?.(payload as { message: string; code: string; messageId?: string });
      break;
    default:
      break;
  }
}

/** 后端在流内也返回 200；非 2xx 时响应体是 JSON 错误，需要先读出来。 */
async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string') {
        return (parsed as { error: string }).error;
      }
    } catch {
      // 不是 JSON 就用原始文本。
    }
    return text || `请求失败 (HTTP ${response.status})`;
  } catch {
    return `请求失败 (HTTP ${response.status})`;
  }
}

/**
 * 发送一条消息并消费 SSE 流。
 *
 * 客户端断开只结束本地读取，不表示服务端任务取消；停止必须走取消接口。
 * 断开后不再派发任何 handler，避免已卸载的组件被回调。
 */
export async function streamAgentMessage(
  sessionId: string,
  payload: SubmitAgentMessagePayload,
  handlers: AgentSseHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const token = useUserStore.getState().token;
  const response = await fetch(`/api${AGENT_API_PREFIX}/sessions/${encodeURIComponent(sessionId)}/messages`, {
    method: 'POST',
    // 与共享 axios 实例的 withCredentials 保持一致：鉴权走 Bearer，cookie 仅在
    // 反向代理开启时兜底，不影响纯 token 部署。
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    const message = await readErrorBody(response);
    // axios 拦截器管不到 fetch：401 时必须自己清会话并跳登录页，
    // 否则用户只会看到「请求失败 (HTTP 401)」而不明白该重新登录。
    if (response.status === 401) {
      const store = useUserStore.getState();
      // 只失效本次请求携带的那条会话，避免踢掉后来登录的新会话。
      if (store.token && store.token === token) {
        store.logout();
        const path = window.location.pathname;
        if (path !== '/login') {
          const redirect = path + window.location.search + window.location.hash;
          window.location.href = `/login?redirect=${encodeURIComponent(redirect)}`;
        }
      }
    }
    throw new Error(message);
  }
  if (!response.body) {
    throw new Error('浏览器不支持流式响应，请更换现代浏览器');
  }

  await readAgentStream(response, handlers, signal);
}

async function readAgentStream(response: Response, handlers: AgentSseHandlers, signal?: AbortSignal): Promise<void> {
  if (!response.body) throw new Error('响应没有事件流');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const seen = new Set<string>();
  const dispatchOnce = (frame: SseFrame) => {
    try { const id = JSON.parse(frame.data)?.eventId; if (typeof id === 'string') { if (seen.has(id)) return;seen.add(id);if(seen.size>4096)seen.delete(seen.values().next().value!); } } catch { return; }
    dispatchFrame(frame,handlers);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal?.aborted) break;
      buffer += value ? decoder.decode(value, { stream: true }) : '';
      const { frames, rest } = drainFrames(buffer);
      buffer = rest;
      for (const frame of frames) dispatchOnce(frame);
    }
    buffer += decoder.decode();
    if (!signal?.aborted && buffer.trim()) {
      buffer += '\n\n';
      const { frames } = drainFrames(buffer);
      for (const frame of frames) dispatchOnce(frame);
    }
  } finally {
    try { await reader.cancel(); } catch { /* already released */ }
  }
}

export async function streamAgentSession(sessionId: string, onUpdate: (event: AgentSessionEvent) => void, signal: AbortSignal): Promise<void> {
  const token = useUserStore.getState().token;
  const response = await fetch('/api/agent/sessions/'+encodeURIComponent(sessionId)+'/events',{headers:{Accept:'text/event-stream',...(token?{Authorization:'Bearer '+token}:{})},credentials:'include',signal});
  if (!response.ok) throw new Error(await readErrorBody(response));
  await readAgentStream(response,{onUpdate,onError:()=>{ throw new Error('会话事件中断'); }},signal);
}
import type { ChatAttachment } from '../services/chatAttachments';


export const getAgentSessionVersions = (id:string) => apiClient.get<{updatedAt:string;messages:Array<{id:string;revision:number}>}>(AGENT_API_PREFIX+'/sessions/'+encodeURIComponent(id)+'/versions', {timeout:10_000}).then(r=>r.data);
