import { apiClient as api } from '../../core/http/client';
import type { UserPermissions } from '../../core/auth/contracts';

export interface KeepRateStats {
  successCount: number;
  keptCount: number;
  discardedCount: number;
  pendingKeepCount: number;
  wasteEligibleCount: number;
  keepRate: number;
  todaySuccessCount: number;
  todayKeptCount: number;
  todayKeepRate: number;
}

export interface StatsRange { start: string; end: string; days: number }

export interface DashboardRecentImage {
  providerLabel?: string;
  id: string;
  prompt: string;
  provider: string;
  status: string;
  createdAt: string;
  imageUrl?: string;
  thumbnailUrl?: string;
}

export interface DashboardStats {
  totalImages?: number;
  totalVideos?: number;
  todayImages?: number;
  todayVideos?: number;
  range?: StatsRange;
  rangeSummary?: {
    total: number;
    totalImages?: number;
    totalVideos?: number;
    imageSuccess: number;
    videoSuccess?: number;
    kept: number;
    failed: number;
    pending: number;
    keepRate: number;
  };
  keepRate?: KeepRateStats;
  pendingApprovalCount?: number;
  providers?: Array<{ provider: string; isActive: boolean }>;
  recentImages?: DashboardRecentImage[];
}

export interface ModelTrendResponse {
  range: StatsRange;
  models: Array<{ key: string; provider: string; providerLabel: string; model: string; generated: number; kept: number; keepRate: number }>;
  points: Array<{ date: string; provider: string; model: string; generated: number; kept: number }>;
}

export const getDashboard = (params?: { start?: string; end?: string }) =>
  api.get<DashboardStats>('/admin/dashboard', { params }).then(r => r.data);

export const getModelTrends = (params?: { start?: string; end?: string }) =>
  api.get<ModelTrendResponse>('/admin/usage/model-trends', { params }).then(r => r.data);

export type CleanupScope = 'policy' | '24h' | 'all_unkept';

export interface WasteImagePreview {
  scope?: CleanupScope;
  eligibleCount: number;
  estimatedBytes?: number;
  prunableLogCount?: number;
  oldestCreatedAt: string | null;
  newestCreatedAt: string | null;
  minAgeMinutes: number;
}

export interface WasteImageCleanupResult {
  scope?: CleanupScope;
  scanned: number;
  discarded: number;
  failed: number;
  skipped: number;
  freedBytes?: number;
  prunableLogsDeleted?: number;
  memoryAfter?: {
    rssBytes: number;
    heapUsedBytes: number;
    externalBytes: number;
  };
}

export const getWasteImages = (scope?: CleanupScope) =>
  api.get<WasteImagePreview>('/admin/waste-images', scope ? { params: { scope } } : undefined).then(r => r.data);

export const cleanupWasteImages = (scope?: CleanupScope) =>
  api.post<WasteImageCleanupResult>('/admin/waste-images/cleanup', scope ? { scope } : undefined).then(r => r.data);

export const trimServerMemory = () =>
  api.post<{ success: boolean; processMemory: { rssBytes: number; heapUsedBytes: number; externalBytes: number } }>(
    '/admin/memory/trim',
  ).then(r => r.data);

export interface OutboundProxyConfig {
  url: string;
  username: string;
  enabled: boolean;
  passwordConfigured: boolean;
}

export interface OutboundProxyTestResult {
  ok: boolean;
  status: number | null;
  egressIp: string | null;
  error: string | null;
}

export const getOutboundProxy = () =>
  api.get<OutboundProxyConfig>('/admin/outbound-proxy').then(r => r.data);

export const updateOutboundProxy = (data: {
  url?: string;
  username?: string;
  password?: string;
  enabled?: boolean;
  clearPassword?: boolean;
}) => api.put<OutboundProxyConfig>('/admin/outbound-proxy', data).then(r => r.data);

export const testOutboundProxy = (data?: {
  url?: string;
  username?: string;
  password?: string;
  clearPassword?: boolean;
}) => api.post<OutboundProxyTestResult>('/admin/outbound-proxy/test', data || {}).then(r => r.data);

export const clearOutboundProxy = () =>
  api.delete<OutboundProxyConfig>('/admin/outbound-proxy').then(r => r.data);

export interface UserModelUsage {
  provider: string;
  model: string;
  providerLabel?: string;
  count: number;
  completed: number;
  failed: number;
}

export type ImageExecution = 'server';
export type UserApprovalStatus = 'pending' | 'approved' | 'rejected';

interface AccountUsageItem {
  id: string;
  username: string;
  approvalStatus?: UserApprovalStatus;
  isActive: boolean;
  dailyGenerationQuota: number;
  imageExecution: ImageExecution;
  /** Administrator-only metadata. Never included in the current-user profile. */
  adminNote?: string;
  group?: { id: string; name: string } | null;
  createdAt: string;
  permissions: UserPermissions;
  usage: {
    today: number;
    total: number;
    completed: number;
    failed: number;
    pending: number;
    lastGeneratedAt: string | null;
    models?: UserModelUsage[];
  };
}

export interface AccountUsagePage {
  items: AccountUsageItem[];
  total: number;
  page: number;
  totalPages: number;
  pendingApprovals?: ManagedUser[];
  range?: StatsRange;
}

export const getAccountUsage = (params?: { page?: number; limit?: number; search?: string; start?: string; end?: string }) =>
  api.get<AccountUsagePage>('/admin/users/usage', { params }).then(r => r.data);

export interface ManagedUser {
  id: string;
  username: string;
  approvalStatus?: UserApprovalStatus;
  isActive: boolean;
  dailyGenerationQuota: number;
  imageExecution: ImageExecution;
  /** Administrator-only metadata. Never included in the current-user profile. */
  adminNote?: string;
  createdAt: string;
  permissions: UserPermissions;
}

export const createManagedUser = (data: {
  username: string;
  password: string;
  dailyGenerationQuota: number;
  isActive: boolean;
}) => api.post<ManagedUser>('/admin/users', data).then(r => r.data);

export const approveManagedUser = (id: string, dailyGenerationQuota: number) =>
  api.post<ManagedUser>(`/admin/users/${encodeURIComponent(id)}/approve`, { dailyGenerationQuota }).then(r => r.data);

export const rejectManagedUser = (id: string) =>
  api.post<ManagedUser>(`/admin/users/${encodeURIComponent(id)}/reject`).then(r => r.data);

export const updateManagedUser = (id: string, data: {
  dailyGenerationQuota?: number;
  isActive?: boolean;
  imageExecution?: 'server';
  groupId?: string | null;
}) => api.patch<ManagedUser>(`/admin/users/${id}`, data).then(r => r.data);

export interface GenerationExperienceItem {
  execution: ImageExecution;
  provider: string;
  providerLabel: string;
  model: string;
  size: string;
  total: number;
  completed: number;
  failed: number;
  viewed: number;
  viewP50Ms: number | null;
  viewP90Ms: number | null;
  generateP50Ms: number | null;
}

export interface GenerationExperience {
  range: StatsRange;
  items: GenerationExperienceItem[];
}

export const getGenerationExperience = (params?: { start?: string; end?: string }) =>
  api.get<GenerationExperience>('/admin/generation-experience', { params }).then(r => r.data);

export const updateManagedUserPermissions = (id: string, permissions: Partial<UserPermissions>) =>
  api.patch<ManagedUser>(`/admin/users/${id}/permissions`, permissions).then(r => r.data);

export interface AdminUserGroup { id: string; name: string }
export const getAdminUserGroups = () => api.get<AdminUserGroup[]>('/admin/user-groups').then(r => r.data);
export const createAdminUserGroup = (name: string) => api.post<AdminUserGroup>('/admin/user-groups', { name }).then(r => r.data);
export const deleteAdminUserGroup = (id: string, mode?: 'release' | 'delete-users') => api.delete<{ success: true; releasedUsers: number; deletedUsers: number }>(`/admin/user-groups/${encodeURIComponent(id)}`, { params: mode ? { mode } : undefined }).then(r => r.data);
export const updateManagedUserNote = (id: string, note: string) =>
  api.put<{ userId: string; adminNote: string; updatedAt: string }>(`/admin/users/${encodeURIComponent(id)}/note`, { note }).then(r => r.data);

export const resetManagedUserPassword = (id: string, newPassword: string) =>
  api.post<{ success: true }>(`/admin/users/${id}/reset-password`, { newPassword }).then(r => r.data);

export interface ManagedUserDeletionOptions {
  references: { projects: number; schemes: number };
  candidates: Array<{ id: string; username: string }>;
  hasMore: boolean;
}

export const getManagedUserDeletionOptions = (id: string, search?: string) =>
  api.get<ManagedUserDeletionOptions>(`/admin/users/${encodeURIComponent(id)}/deletion-options`, {
    params: search?.trim() ? { search: search.trim() } : undefined,
  }).then(r => r.data);

export const deleteManagedUser = (id: string, transferToUserId?: string) => {
  const path = `/admin/users/${encodeURIComponent(id)}`;
  type Result = { success: true; username: string; retainedImages: number };
  return (transferToUserId
    ? api.delete<Result>(path, { params: { transferToUserId } })
    : api.delete<Result>(path)).then(r => r.data);
};

export const getLogs = (params?: {
  page?: number;
  limit?: number;
  kind?: 'all' | 'image' | 'video';
  status?: 'all' | 'completed' | 'failed' | 'pending';
  q?: string;
}) =>
  api.get('/admin/logs', { params }).then(r => r.data);

export interface ModelRankUser {
  userId: string | null;
  username: string | null;
  count: number;
  completed: number;
  failed: number;
}

export interface ModelUsageRanking {
  provider: string;
  model: string;
  providerLabel?: string;
  total: number;
  users: ModelRankUser[];
}

export interface ModelUsageResponse {
  models: Array<{ provider: string; model: string; providerLabel?: string }>;
  rankings: ModelUsageRanking[];
  filter: string | null;
  range?: StatsRange;
}

export const getModelUsageRankings = (params?: { model?: string; limit?: number; start?: string; end?: string }) =>
  api.get<ModelUsageResponse>('/admin/usage/models', { params }).then(r => r.data);



export interface StorageInfo {
  uploadDir: string;
  imageCount: number;
  completedCount: number;
  keptCount?: number;
  unkeptActiveCount?: number;
  imageFileCount?: number;
  imageDiskBytes?: number;
  videoUploadDir: string;
  videoCount: number;
  completedVideoCount: number;
  localVideoCount: number;
  videoFileCount?: number;
  videoDiskBytes?: number;
  processMemory?: {
    rssBytes: number;
    heapUsedBytes: number;
    externalBytes: number;
  };
  retention?: {
    autoEnabled: boolean;
    schedulerActive: boolean;
    intervalMinutes: number;
    imageRetentionHours: number;
    logRetentionHours: number;
    lastRunAt: string | null;
    lastTrigger: 'auto' | 'manual' | null;
    lastDiscardedImages: number;
    lastPrunedLogs: number;
    lastFreedBytes: number;
  };
}
export const getStorageInfo = () =>
  api.get<StorageInfo>('/admin/storage-info').then(r => r.data);



export const deleteImage = (id: string) =>
  api.delete(`/admin/images/${id}`).then(r => r.data);

export const deleteVideo = (id: string) =>
  api.delete(`/admin/videos/${id}`).then(r => r.data);
