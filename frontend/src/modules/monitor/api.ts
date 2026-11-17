import { apiClient as api } from '../../core/http/client';
import type { RealtimeMonitorSnapshotView } from './contracts';
export * from './contracts';

export const getRealtimeMonitorSnapshot = () =>
  api.get<RealtimeMonitorSnapshotView>('/admin/monitor/realtime', { timeout: 10_000 }).then(r => r.data);
