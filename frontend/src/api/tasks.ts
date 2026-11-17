import { apiClient } from '../core/http/client';

export type TaskKind = 'image' | 'video' | 'agent_text' | 'agent_image' | 'mask';
export type TaskStatus = 'queued' | 'running' | 'saving' | 'completed' | 'failed' | 'cancelled';
export interface TaskView {
  id: string;
  kind: TaskKind;
  status: TaskStatus;
  rawStatus: string;
  phase: string;
  phaseStartedAt: string | null;
  updatedAt: string;
  createdAt?: string;
  revision: number;
  attempt: number;
  errorCode: string | null;
  partial: boolean;
  sourceRef: { page: string; sessionId?: string; messageId?: string } | null;
  safeParams: { prompt?: string; model?: string; mode?: string; width?: number; height?: number };
  cancel: { allowed: boolean; reason?: string };
  childTaskIds: string[];
}
export interface TaskListResponse { items: TaskView[]; nextCursor: string | null; hasMore: boolean }
export interface TaskQuery { kind?: TaskKind; status?: TaskStatus; cursor?: string; limit?: number }
export const getTasks = (params: TaskQuery = {}, signal?: AbortSignal) =>
  apiClient.get<TaskListResponse>('/tasks', { params, signal, timeout: 10_000 }).then(response => response.data);
export const getTask = (kind: TaskKind, id: string) =>
  apiClient.get<TaskView>(`/tasks/${kind}/${encodeURIComponent(id)}`).then(response => response.data);
