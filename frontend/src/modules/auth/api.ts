import { apiClient as api } from '../../core/http/client';
import type { CurrentUserProfile } from '../../core/auth/contracts';
export type { CurrentUserProfile, UserPermissions } from '../../core/auth/contracts';

export const login = (username: string, password: string) =>
  api.post<{ token: string; username: string }>('/auth/login', { username, password }).then(r => r.data);

export const changeAdminPassword = (oldPassword: string, newPassword: string) =>
  api.post<{ success: true }>('/auth/change-password', { oldPassword, newPassword }).then(r => r.data);

export interface UserSession {
  token: string;
  username: string;
  isAdmin: boolean;
  adminToken?: string;
}
export const userLogin = (username: string, password: string) =>
  api.post<UserSession>('/user-auth/login', { username, password }).then(r => r.data);

export interface UserRegistrationResult {
  pendingApproval: boolean;
  autoApproved?: boolean;
  dailyGenerationQuota?: number;
  token?: string;
  username: string;
  isAdmin?: boolean;
  message: string;
}

export const userRegister = (emailOrPrefix: string, password: string, confirmPassword: string) =>
  api.post<UserRegistrationResult>('/user-auth/register', { email: emailOrPrefix, emailPrefix: emailOrPrefix, password, confirmPassword }).then(r => r.data);


export const getCurrentUser = () =>
  api.get<CurrentUserProfile>('/user-auth/me').then(r => r.data);

export interface UserProfileUpdate {
  displayName?: string | null;
  email?: string | null;
}

export type UpdatedUserProfile = Pick<CurrentUserProfile, 'id' | 'username'> & {
  displayName: string | null;
  email: string | null;
};

export const updateUserProfile = (data: UserProfileUpdate) =>
  api.patch<UpdatedUserProfile>('/user-auth/profile', {
    ...(Object.prototype.hasOwnProperty.call(data, 'displayName') && data.displayName !== undefined ? { displayName: data.displayName } : {}),
    ...(Object.prototype.hasOwnProperty.call(data, 'email') && data.email !== undefined ? { email: data.email } : {}),
  }).then(r => r.data);

export const changeUserPassword = (currentPassword: string, newPassword: string) =>
  api.post<{ success: true }>('/user-auth/change-password', { currentPassword, newPassword }).then(r => r.data);
