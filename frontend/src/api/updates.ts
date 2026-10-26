import { apiClient } from './index';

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
