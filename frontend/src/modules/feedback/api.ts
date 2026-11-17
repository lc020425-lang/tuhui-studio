import { apiClient as api } from '../../core/http/client';

export const submitFeedback = (content: string) =>
  api.post<{ id: string; createdAt: string }>('/feedback', { content }).then(r => r.data);

export interface AdminFeedback {
  id: string;
  username: string;
  content: string;
  createdAt: string;
}
export const getAdminFeedback = () =>
  api.get<{ items: AdminFeedback[] }>('/admin/feedback').then(r => r.data);
export const deleteAdminFeedback = (id: string) =>
  api.delete<{ success: true }>(`/admin/feedback/${id}`).then(r => r.data);
