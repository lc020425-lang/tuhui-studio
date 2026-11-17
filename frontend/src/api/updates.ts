import { apiClient } from '../core/http/client';

export interface UpdateBuild {
  version: string;
  revision: string | null;
  builtAt: string | null;
  schemaFingerprint: string | null;
  dataEpoch: string | null;
  buildType?: string;
  image?: string | null;
}

export interface UpdateManifest {
  format: 1;
  version: string;
  revision: string;
  builtAt: string;
  schemaFingerprint: string;
  dataEpoch: string;
  image: string;
}

export interface UpdateRelease {
  version: string;
  tag: string;
  name: string;
  notes: string;
  url: string;
  publishedAt: string;
  compatible: boolean;
  reason?: string;
  manifest?: UpdateManifest;
}

export interface UpdateOperation {
  id: string;
  kind: 'upgrade' | 'rollback';
  version: string;
  phase: string;
  active: boolean;
  startedAt: string;
  updatedAt: string;
  errorCode?: string;
  logs: Array<{ at: string; phase: string; message: string }>;
}

export interface UpdatesStatus {
  current: UpdateBuild;
  repository: { name: string; url: string };
  catalog: {
    state: 'unchecked' | 'ready' | 'error';
    checkedAt: string | null;
    cached: boolean;
    stale: boolean;
    error?: string;
    latest: UpdateRelease | null;
    releases: UpdateRelease[];
  };
  updater: {
    available: boolean;
    reason?: string;
    current?: UpdateBuild;
    previous?: UpdateBuild;
    operation?: UpdateOperation;
    rollback: { available: boolean; version?: string; reason?: string };
    recoveryRequired: boolean;
  };
}

export const getUpdatesStatus = () =>
  apiClient.get<UpdatesStatus>('/admin/updates', { timeout: 65_000 }).then(response => response.data);

export const checkUpdates = () =>
  apiClient.post<UpdatesStatus>('/admin/updates/check', {}, { timeout: 65_000 }).then(response => response.data);

export const startUpdate = (kind: UpdateOperation['kind'], version: string, expectedCurrentVersion: string) =>
  apiClient.post<{ operation: UpdateOperation }>(`/admin/updates/${kind}`, {
    version, expectedCurrentVersion,
  }, { timeout: 45_000 }).then(response => response.data);

// ── chatgpt2api-style Repository Online Update Client ──────────────────────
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
