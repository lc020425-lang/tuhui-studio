import type { AgentImageStatus } from './image-tool';
export const AGENT_MAX_TEXT_LENGTH = 8_000;
export const AGENT_MAX_TITLE_LENGTH = 80;
export const AGENT_HISTORY_MESSAGE_LIMIT = 20;
export const AGENT_HISTORY_MESSAGE_CHAR_LIMIT = 4_000;
export const AGENT_HISTORY_CHAR_BUDGET = 24_000;
/** 首条需求锚点的截断长度；预算再紧也要留住用户在说什么产品。 */
export const AGENT_ANCHOR_CHAR_LIMIT = 300;
/** 超过这个时长仍是 streaming 的消息，读取时惰性修正为 failed。 */
export const AGENT_STALE_STREAMING_MS = 10 * 60 * 1_000;
export const AGENT_SESSION_LIST_LIMIT = 50;

export type AgentMessageStatus = 'pending' | 'streaming' | 'completed' | 'failed' | 'cancelled';
export type AgentMessageRole = 'user' | 'assistant';
export type { AgentImageStatus };

/**
 * 取消文案。
 *
 * 取消只停文本：已经提交到主站队列的图片任务照旧跑完，用户必须被告知，
 * 否则会以为图片也一起没了，然后重复出图。放在 contracts 里是为了让
 * runtime / turn-service 共用同一份措辞（contracts 无运行时依赖，不会成环）。
 */
export function cancelNotice(pendingImages: number | null): string {
  if (pendingImages === null) return '已停止文本生成；已提交的图片会继续完成，数量暂不可用';
  return pendingImages > 0 ? `已停止文本生成；已提交的 ${pendingImages} 张图片会继续完成` : '已停止生成';
}

export type AgentSourceType = 'provider_search' | 'provider_summary' | 'application_search' | 'text_link';
export interface AgentSourceRecord {
  id: string;
  url: string;
  title: string;
  type: AgentSourceType;
  observedAt: string;
  eventId: string;
}
export interface AgentActivity {
  eventId: string;
  phase: 'waiting' | 'thinking' | 'searching' | 'reading';
  label: string;
  observedAt: string;
}
export interface AgentPublicSummary {
  id: string;
  eventId: string;
  text: string;
  type: 'publicSummary';
  observedAt: string;
}
export interface AgentTrace {
  version: 1;
  activities: AgentActivity[];
  sources: AgentSourceRecord[];
  publicSummaries: AgentPublicSummary[];
  sourceEvents: Array<{ eventId: string; sourceId: string; observedAt: string; type: AgentSourceType }>;
  cancel?: AgentCancelSummary;
}
export interface AgentEvent {
  version: 1;
  eventId: string;
  messageId: string;
  revision: number;
  /** 服务端 UTF-16 code units，delta 的 offset 为起点，textOffset 为终点。 */
  textOffset: number;
  offsetUnit: 'utf16';
  occurredAt: string;
  type: string;
  payload: unknown;
}

// ─── 视图 ────────────────────────────────────────────────────────────────────

export interface AgentLanguageModelOption {
  value: string;
  label: string;
  provider: string;
  model: string;
  capabilities?: import('../aiProviders/types').ModelCapabilities;
  capabilityVerification?: import('../aiProviders/types').CapabilityVerification;
}

export interface AgentModelCatalog {
  defaultImageModel?: { provider: string; model: string; label: string } | null;
  imageModels?: Array<{ provider: string; model: string; label: string }>;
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

/**
 * 取消结果摘要：文本生成已停，但已提交的图片任务仍会跑完。
 * 供调用方展示；当前 UI 直接渲染 `message.error` 的文案，此字段留给后续接入。
 */
export interface AgentCancelSummary {
  textStopped: boolean;
  unsubmittedStopped: boolean;
  acceptedImagesContinue: boolean | 'unknown';
  reason: string;
  pendingImages: number | null;
}

export interface AgentChatMessageView {
  id: string;
  position?: number;
  role: AgentMessageRole;
  content: string;
  status: AgentMessageStatus;
  error: string;
  images: AgentChatImageView[];
  attachments?: ChatAttachmentView[];
  imageCount: number;
  provider: string;
  model: string;
  createdAt: string;
  completedAt: string | null;
  updatedAt?: string;
  revision: number;
  textOffset: number;
  offsetUnit: 'utf16';
  sources: AgentSourceRecord[];
  activities: AgentActivity[];
  publicSummaries: AgentPublicSummary[];
  /** 取消接口及取消后的详情均返回。 */
  cancel?: AgentCancelSummary;
}

export interface AgentBranchInfo {
  sourceSessionId: string;
  sourceMessageId: string;
  mode: 'continue' | 'retry' | 'edit';
  createdAt: string;
  hasSourceImages: boolean;
  draft?: { content: string; attachments: ChatAttachmentView[] };
}

export interface AgentChatSessionView {
  id: string;
  title: string;
  provider: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  /** 会话列表里显示的最后一条消息摘要。 */
  lastMessagePreview: string;
  branch?: AgentBranchInfo;
}

export interface AgentChatSessionDetail {
  refreshVisibleHistory?: boolean;
  pagination?: {hasOlder:boolean;nextBefore:number|null};
  session: AgentChatSessionView;
  messages: AgentChatMessageView[];
  imageModels: Array<{ provider: string; model: string; label: string }>;
}
import type { ChatAttachmentView } from '../chatAttachments';

