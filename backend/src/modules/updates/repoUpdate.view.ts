/**
 * View contracts for chatgpt2api-style Repository & Release Update System.
 * Mirrors `contracts/updates.py` (`UpdateStatusView`, `UpdateTaskEventView`, `UpdateTaskView`).
 */

export type UpdateTone = 'success' | 'muted' | 'warning';
export type UpdateTaskState = 'idle' | 'queued' | 'running' | 'succeeded' | 'failed';
export type UpdateTaskStage =
  | 'idle'
  | 'queued'
  | 'checking'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'syncing'
  | 'restarting'
  | 'completed'
  | 'failed';
export type UpdateTaskTone = 'info' | 'success' | 'warning' | 'danger';
export type RuntimeUpdateMode = 'git_repo' | 'managed_container' | 'release_bundle';

export interface RepoUpdateConfigView {
  repository: string;
  branch: string;
  proxyPrefix: string;
  autoBackup: boolean;
}

export interface RepoUpdateStatusView {
  current_tag: string;
  latest_tag: string;
  update_available: boolean;
  release_url: string;
  status_label: string;
  status_message: string;
  tone: UpdateTone;
  changelog: string;
  can_update: boolean;
  update_mode: RuntimeUpdateMode;
  update_mode_label: string;
  checked_at: string;
  config: RepoUpdateConfigView;
}

export interface RepoUpdateTaskEventView {
  id: string;
  timestamp: string;
  label: string;
  message: string;
  tone: UpdateTaskTone;
}

export interface RepoUpdateTaskView {
  task_id: string;
  state: UpdateTaskState;
  stage: UpdateTaskStage;
  current: number;
  total: number;
  status_label: string;
  message: string;
  tone: UpdateTaskTone;
  busy: boolean;
  current_tag: string;
  latest_tag: string;
  error: string;
  updated_at: string;
  events: RepoUpdateTaskEventView[];
}
