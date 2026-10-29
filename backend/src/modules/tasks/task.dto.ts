export const TASK_KINDS = ['image', 'video', 'agent_text', 'agent_image', 'mask'] as const;
export const TASK_STATUSES = ['queued', 'running', 'saving', 'completed', 'failed', 'cancelled'] as const;

export type TaskKind = typeof TASK_KINDS[number];
export type TaskStatus = typeof TASK_STATUSES[number];
export type SourceType = 'provider_search' | 'provider_summary' | 'application_search' | 'text_link';

export interface SourceRecord {
  id: string;
  url: string;
  title: string;
  type: SourceType;
  observedAt: string;
  eventId: string;
}

export interface TaskView {
  id: string;
  kind: TaskKind;
  status: TaskStatus;
  rawStatus: string;
  phase: string;
  phaseStartedAt: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
  attempt: number;
  errorCode: string | null;
  partial: boolean;
  sourceRef: { page: string; sessionId?: string; messageId?: string } | null;
  safeParams: { prompt?: string; model?: string; mode?: string; width?: number; height?: number };
  cancel: { allowed: boolean; reason?: string };
  childTaskIds: string[];
}

export interface TaskListResponse {
  items: TaskView[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface AgentEvent {
  version: 1;
  eventId: string;
  messageId: string;
  revision: number;
  textOffset: number;
  occurredAt: string;
  type: string;
  payload: unknown;
}
