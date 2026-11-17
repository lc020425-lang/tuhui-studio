import { apiClient as api } from '../http/client';

export interface RuntimeStatus {
  images?: { active: number; queued: number } | null;
  active: number;
  limit: number;
  queued: number;
  degraded?: boolean;
  redis?: 'ok' | 'unavailable';
  worker?: 'ok' | 'unavailable';
  workers?: number;
  failure?: 'redis_unavailable' | 'worker_unavailable';
  limitScope?: 'image-queue-global;other-ai-per-api-process';
}

export interface ServiceHealth extends RuntimeStatus {
  version: string;
  revision?: string;
}

export const getRuntimeStatus = (signal?: AbortSignal) =>
  api.get<RuntimeStatus>('/runtime-status', { timeout: 5_000, signal }).then(r => r.data);

export const getServiceHealth = (signal?: AbortSignal) =>
  api.get<ServiceHealth>('/health', { timeout: 5_000, signal }).then(r => r.data);

export interface NetworkEntryPointsResponse {
  port: number;
  urls: string[];
}

export const getNetworkEntryPoints = () =>
  api.get<NetworkEntryPointsResponse>('/network/entry-points', { timeout: 5_000 }).then(r => r.data);
