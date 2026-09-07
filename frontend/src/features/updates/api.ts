import { api } from '../../api';
import type { UpdateStatus } from './types';

const endpoint = '/admin/updates';

// Keep the shared admin-token / matching-401 handling. Transport failures are not logout events.
export const getUpdateStatus = (signal?: AbortSignal) =>
  api.get<UpdateStatus>(endpoint, { signal, timeout: 5_000 }).then(response => response.data);

export const checkForUpdates = (signal?: AbortSignal) =>
  api.post<UpdateStatus>(`${endpoint}/check`, {}, { signal, timeout: 70_000 }).then(response => response.data);

// Only a server-advertised version crosses this boundary, never an image, URL, path, or command.
// Do not retry a mutation: a lost response does not mean the updater rejected the request.
export const upgradeVersion = (version: string, signal?: AbortSignal) =>
  api.post<UpdateStatus>(`${endpoint}/upgrade`, { version }, { signal, timeout: 15_000 }).then(response => response.data);

export const rollbackVersion = (version: string, signal?: AbortSignal) =>
  api.post<UpdateStatus>(`${endpoint}/rollback`, { version }, { signal, timeout: 15_000 }).then(response => response.data);