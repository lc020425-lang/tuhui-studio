export interface BuildInfo {
  version: string;
  revision: string;
  builtAt: string | null;
  schemaFingerprint: string;
  dataEpoch: number | null;
}

export interface ReleaseInfo extends BuildInfo {
  image: string;
  publishedAt: string;
  notes: string;
  url: string;
}

export type UpdateKind = 'upgrade' | 'rollback';

export interface UpdateOperation {
  id: string;
  kind: UpdateKind;
  phase: string;
  active: boolean;
  recoveryRequired?: boolean;
  startedAt: string;
  updatedAt: string;
  targetVersion: string;
  logs: Array<{ at: string; level: 'info' | 'error'; message: string }>;
  error?: string;
}

export interface UpdateStatus {
  current: BuildInfo;
  updater: { configured: boolean; available: boolean; reason?: string };
  release?: ReleaseInfo;
  operation?: UpdateOperation;
  rollback: { available: boolean; version?: string; reason?: string };
}