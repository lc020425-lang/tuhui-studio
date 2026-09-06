import { api } from '../../api';
import type { CommercePlatform, DirectionContent, Page, PlanningCatalog, PlanningRunView, PlanningSnapshot, ProductProject, SaveWorkspace, SchemeSummary, WorkspaceView } from './types';
const path = (id: string) => `/creation/schemes/${encodeURIComponent(id)}`;
const json = (signal: AbortSignal) => ({ signal, headers: { 'Content-Type': 'application/json' } });
export const getCatalog = async (signal: AbortSignal) => (await api.get<PlanningCatalog>('/creation/catalog', { signal })).data;
export const getWorkspace = async (id: string, signal: AbortSignal) => (await api.get<WorkspaceView>(path(id), { signal })).data;
export const saveWorkspace = async (id: string, body: SaveWorkspace, signal: AbortSignal) => {
  // The body contains IDs and per-use intent only. Immutable references/snapshots belong to the server.
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 64 * 1024) throw new Error('creation-body-too-large');
  return (await api.put<WorkspaceView>(path(id), body, json(signal))).data;
};
export const requestPlan = async (id: string, revision: number, requestKey: string, signal: AbortSignal) =>
  (await api.post<PlanningRunView>(`${path(id)}/plans`, { revision, requestKey }, { ...json(signal), timeout: 90_000 })).data;
export const selectDirection = async (id: string, revision: number, runId: string, directionId: string, edited: DirectionContent | undefined, signal: AbortSignal) =>
  (await api.post<WorkspaceView>(`${path(id)}/direction`, { revision, runId, directionId, ...(edited ? { edited } : {}) }, json(signal))).data;
export const listPlans = async (id: string, page: number, signal: AbortSignal) =>
  (await api.get<Page<PlanningRunView>>(`${path(id)}/plans`, { params: { page, pageSize: 10 }, signal })).data;
export const getPlan = async (id: string, runId: string, signal: AbortSignal) =>
  (await api.get<{ run: PlanningRunView; snapshot: PlanningSnapshot }>(`${path(id)}/plans/${encodeURIComponent(runId)}`, { signal })).data;
// Existing shared helpers do not accept AbortSignal. Keep their DTOs/client, add cancellable reads/writes only here.
export const listProjects = async (page: number, signal: AbortSignal) => (await api.get<Page<ProductProject>>('/projects', { params: { page, pageSize: 20 }, signal })).data;
export const listPlatforms = async (signal: AbortSignal) => (await api.get<{ items: CommercePlatform[] }>('/platforms', { signal })).data.items;
export const listSchemes = async (projectId: string, signal: AbortSignal) => (await api.get<{ items: SchemeSummary[] }>('/schemes', { params: { projectId }, signal })).data.items;
export const createProject = async (body: { sku: string; name: string; description: string; visibility: 'private' | 'internal' }, signal: AbortSignal) =>
  (await api.post<ProductProject>('/projects', body, json(signal))).data;
export const createScheme = async (body: { projectId: string; platformId: string; name: string; visibility: SchemeSummary['visibility'] }, signal: AbortSignal) =>
  (await api.post<SchemeSummary>('/schemes', body, json(signal))).data;
