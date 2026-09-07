import type { UpdateLogPhase } from './stages';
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
export interface UpdateOperation {
  id: string;
  kind: 'upgrade' | 'rollback';
  phase: string;
  active: boolean;
  startedAt: string;
  updatedAt: string;
  targetVersion: string;
  logs: Array<{ at: string; level: 'info' | 'error'; message: string; phase?: UpdateLogPhase }>;
  error?: string;
  recoveryRequired?: boolean;
}
export interface UpdateStatus {
  current: BuildInfo;
  updater: { configured: boolean; available: boolean; reason?: string };
  release?: ReleaseInfo;
  operation?: UpdateOperation;
  rollback: { available: boolean; version?: string; reason?: string };
}
export type UpdateCommand = 'status' | 'check' | 'upgrade' | 'rollback';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function isStableVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/.test(value) && !/\s/.test(value);
}
export function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
}
export function parseBuildInfo(value: unknown): BuildInfo | undefined {
  if (!isRecord(value)) return;
  if (!isStableVersion(value.version) || typeof value.revision !== 'string' || !/^[a-f0-9]{40}$/.test(value.revision)
      || !Number.isSafeInteger(value.dataEpoch) || (value.dataEpoch as number) <= 0
      || !isTimestamp(value.builtAt) || typeof value.schemaFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.schemaFingerprint)) return;
  return { version: value.version, revision: value.revision, builtAt: value.builtAt, schemaFingerprint: value.schemaFingerprint, dataEpoch: value.dataEpoch as number };
}
