import { api } from '../../api';

export type HandoffKind = 'project' | 'scheme' | 'asset' | 'skill';
export interface HandoffCandidate {
  id: string;
  type: HandoffKind;
  name: string;
  projectId: string | null;
  schemeId: string | null;
  revision: number | null;
  archived: boolean;
}
export interface HandoffPage<T> { items: T[]; page: number; pageSize: number; hasMore: boolean }
export interface HandoffItem { type: HandoffKind; id: string }
export interface HandoffInput { fromUserId: string; toUserId: string; items: HandoffItem[] }
export interface HandoffResult { success: true; eventId: string; count: number }
export interface HandoffCompletion extends HandoffResult { fromUserId: string; toUserId: string }
export interface IdentityEvent {
  id: string;
  type: string;
  actorId: string;
  subjectId: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
}

export const listHandoffCandidates = ({ ownerId, kind, page = 1 }: { ownerId: string; kind: HandoffKind; page?: number }, signal?: AbortSignal) =>
  api.get<HandoffPage<HandoffCandidate>>('/identity/handoff-candidates', { params: { ownerId, kind, page, pageSize: 30 }, signal }).then(response => response.data);

export const listIdentityEvents = (page = 1, signal?: AbortSignal) =>
  api.get<HandoffPage<IdentityEvent>>('/identity/events', { params: { page, pageSize: 30 }, signal }).then(response => response.data);

/** Explicit allowlist: candidate metadata, creator, visibility and revisions are never mutation fields. */
export const transferOwnership = ({ fromUserId, toUserId, items }: HandoffInput, signal?: AbortSignal) =>
  api.post<HandoffResult>('/identity/handoffs', { fromUserId, toUserId, items: items.map(({ type, id }) => ({ type, id })) }, { signal }).then(response => response.data);
