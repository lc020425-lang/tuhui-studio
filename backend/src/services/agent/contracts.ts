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

// ─── 视图 ────────────────────────────────────────────────────────────────────

export interface AgentLanguageModelOption {
  value: string;
  label: string;
  provider: string;
  model: string;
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

export interface AgentChatMessageView {
  id: string;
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
}

export interface AgentChatSessionDetail {
  session: AgentChatSessionView;
  messages: AgentChatMessageView[];
  imageModels: Array<{ provider: string; model: string; label: string }>;
}
import type { ChatAttachmentView } from '../chatAttachments';

