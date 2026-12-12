import { apiClient as api } from '../../core/http/client';

export const downloadImageMaster = (id: string, signal: AbortSignal) =>
  api.get<Blob>('/generate/' + encodeURIComponent(id) + '/master', {
    signal, responseType: 'blob', timeout: 90_000,
  }).then(r => r.data);

export const getWorkspaceReference = (id: string, signal: AbortSignal) =>
  api.get<Blob>('/generate/references/' + encodeURIComponent(id), {
    signal, responseType: 'blob', timeout: 30_000,
  }).then(r => r.data);
