import axios from 'axios';
import { api } from '../../api';
import type { CreatedInvitation, InvitationAcceptance, InvitationInput, InvitationList, InvitationPreview, InvitationSession, Member, MemberPage, MemberUpdate } from './types';

// Fetch is deliberate: XHR withCredentials:false still sends same-origin cookies.
// This instance has no shared auth/401 interceptors and never reads the auth stores.
const publicInvitations = axios.create({
  baseURL: '/api',
  timeout: 20_000,
  adapter: 'fetch',
  withCredentials: false,
  withXSRFToken: false,
  xsrfCookieName: undefined,
  xsrfHeaderName: undefined,
  headers: { Authorization: false },
  fetchOptions: { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' },
});

export const listMembers = (page = 1, signal?: AbortSignal) =>
  api.get<MemberPage>('/identity/members', { params: { page, pageSize: 30 }, signal }).then(response => response.data);

export const updateMember = (id: string, { revision, roles, isActive }: MemberUpdate, signal?: AbortSignal) =>
  api.patch<Member>(`/identity/members/${encodeURIComponent(id)}`, {
    revision,
    ...(roles !== undefined ? { roles } : {}),
    ...(isActive !== undefined ? { isActive } : {}),
  }, { signal }).then(response => response.data);

export const listInvitations = (page = 1, signal?: AbortSignal) =>
  api.get<InvitationList>('/identity/invitations', { params: { page, pageSize: 30 }, signal }).then(response => response.data);

export const createInvitation = ({ roles, expiresInHours }: InvitationInput, signal?: AbortSignal) =>
  api.post<CreatedInvitation>('/identity/invitations', { roles, expiresInHours }, { signal }).then(response => response.data);

export const revokeInvitation = (id: string, signal?: AbortSignal) =>
  api.post<{ success: true }>(`/identity/invitations/${encodeURIComponent(id)}/revoke`, undefined, { signal }).then(response => response.data);

export const previewInvitation = (token: string, signal?: AbortSignal) =>
  publicInvitations.post<InvitationPreview>('/identity/invitations/preview', { token }, { signal }).then(response => response.data);

export const acceptInvitation = ({ token, username, password }: InvitationAcceptance, signal?: AbortSignal) =>
  publicInvitations.post<InvitationSession>('/identity/invitations/accept', { token, username, password }, { signal }).then(response => response.data);
