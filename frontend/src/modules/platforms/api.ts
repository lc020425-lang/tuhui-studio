import { apiClient as api } from '../../core/http/client';

export interface CommercePlatform {
  id: string; name: string; description: string; rules: Record<string, unknown>;
  rulesVersion: number; sortOrder: number; isActive: boolean; createdAt: string; updatedAt: string;
}
export const getCommercePlatforms = () => api.get<{ items: CommercePlatform[] }>('/platforms').then(r => r.data.items);
export const getAdminCommercePlatforms = () => api.get<{ items: CommercePlatform[] }>('/platforms/admin').then(r => r.data.items);
export const createCommercePlatform = (data: { name: string; description?: string; rules?: Record<string, unknown>; sortOrder?: number; isActive?: boolean }) => api.post<CommercePlatform>('/platforms/admin', data).then(r => r.data);
export const updateCommercePlatform = (id: string, data: { name: string; description?: string; rules?: Record<string, unknown>; sortOrder?: number; isActive?: boolean; rulesVersion: number }) => api.put<CommercePlatform>(`/platforms/admin/${encodeURIComponent(id)}`, data).then(r => r.data);
