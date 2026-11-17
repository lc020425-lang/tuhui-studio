import { apiClient } from '../core/http/client';

export type RepoUpdateTone = 'success' | 'muted' | 'warning';
export type RepoUpdateTaskState = 'idle' | 'queued' | 'running' | 'succeeded' | 'failed';
export type RepoUpdateTaskStage =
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
export type RepoUpdateTaskTone = 'info' | 'success' | 'warning' | 'danger';

export interface RepoUpdateConfig {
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
  tone: RepoUpdateTone;
  changelog: string;
  can_update: boolean;
  update_mode: 'git_repo' | 'managed_container' | 'release_bundle';
  update_mode_label: string;
  checked_at: string;
  config: RepoUpdateConfig;
}

export interface RepoUpdateTaskEventView {
  id: string;
  timestamp: string;
  label: string;
  message: string;
  tone: RepoUpdateTaskTone;
}

export interface RepoUpdateTaskView {
  task_id: string;
  state: RepoUpdateTaskState;
  stage: RepoUpdateTaskStage;
  current: number;
  total: number;
  status_label: string;
  message: string;
  tone: RepoUpdateTaskTone;
  busy: boolean;
  current_tag: string;
  latest_tag: string;
  error: string;
  updated_at: string;
  events: RepoUpdateTaskEventView[];
}

export const getRepoUpdateStatus = (force = false) =>
  apiClient
    .get<RepoUpdateStatusView>('/admin/updates/repo-status', {
      params: force ? { force: 'true' } : undefined,
      timeout: 20_000,
    })
    .then(res => res.data);

export const getRepoUpdateTask = () =>
  apiClient.get<RepoUpdateTaskView>('/admin/updates/repo-task', { timeout: 15_000 }).then(res => res.data);

export const startRepoUpdate = (targetTag?: string) =>
  apiClient
    .post<RepoUpdateTaskView>('/admin/updates/repo-start', targetTag ? { targetTag } : {}, { timeout: 20_000 })
    .then(res => res.data);

export const saveRepoUpdateConfig = (patch: Partial<RepoUpdateConfig>) =>
  apiClient
    .put<{ config: RepoUpdateConfig; status: RepoUpdateStatusView }>('/admin/updates/repo-config', patch, {
      timeout: 20_000,
    })
    .then(res => res.data);
