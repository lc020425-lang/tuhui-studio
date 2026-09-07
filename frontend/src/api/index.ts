import axios, { AxiosHeaders } from 'axios';
import { useAdminStore, useUserStore } from '../store';
import type { GeneratedImageSize } from '../features/generation/GenerationResultSize';

export const api = axios.create({ baseURL: '/api', timeout: 120_000, withCredentials: true });

const requestSessions = new WeakMap<object, { userToken: string | null; adminToken: string | null }>();
function authorizationMatches(headers: unknown, token: string | null): boolean {
  if (!token || !headers || typeof headers !== 'object') return false;
  const sent = headers instanceof AxiosHeaders ? headers.get('Authorization')
    : Reflect.get(headers, 'Authorization') ?? Reflect.get(headers, 'authorization');
  return typeof sent === 'string' && sent === 'Bearer ' + token;
}

api.interceptors.request.use(cfg => {
  requestSessions.set(cfg, { userToken: useUserStore.getState().token, adminToken: useAdminStore.getState().token });
  const path = cfg.url || '';
  const isAdminRequest = path.startsWith('/admin/')
    || path.startsWith('/config/admin/')
    || path.startsWith('/prompt-library/admin/')
    || path.startsWith('/agent/admin/')
    || path.startsWith('/platforms/admin')
    || path.startsWith('/projects/admin')
    || path.startsWith('/schemes/admin')
    || path === '/auth/change-password';
  const token = isAdminRequest
    ? useAdminStore.getState().token
    : useUserStore.getState().token;
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  return cfg;
});

// 响应拦截器：
// 1) 把后端的 { error } 文案覆盖到 err.message，让所有调用点的 err.message 显示真实原因
// 2) 401（token 过期/无效）时自动登出，交由路由跳回登录页
api.interceptors.response.use(
  res => res,
  (error) => {
    const backendMsg = error?.response?.data?.error;
    const validationDetails = error?.response?.data?.details;
    const requestPath = error?.config?.url || '';
    const isLoginRequest = requestPath === '/auth/login' || requestPath === '/user-auth/login';
    if (typeof backendMsg === 'string' && backendMsg) {
      const firstDetail = Array.isArray(validationDetails) ? validationDetails[0] : undefined;
      error.message = backendMsg === 'Invalid request'
        && firstDetail
        && typeof firstDetail.field === 'string'
        && typeof firstDetail.message === 'string'
        ? `Invalid request: ${firstDetail.field} ${firstDetail.message}`
        : backendMsg;
    }
    if (error?.response?.status === 401 && !isLoginRequest) {
      const isAdminRequest = requestPath.startsWith('/admin/')
        || requestPath.startsWith('/config/admin/')
        || requestPath.startsWith('/prompt-library/admin/')
        || requestPath.startsWith('/agent/admin/')
        || requestPath.startsWith('/platforms/admin')
        || requestPath.startsWith('/projects/admin')
        || requestPath.startsWith('/schemes/admin')
        || requestPath === '/auth/change-password';
      const submitted = error.config && typeof error.config === 'object' ? requestSessions.get(error.config) : undefined;
      const currentUser = useUserStore.getState().token;
      const currentAdmin = useAdminStore.getState().token;
      const currentToken = isAdminRequest ? currentAdmin : currentUser;
      // A late response from a previous account must not invalidate the account now using the page.
      if (authorizationMatches(error.config?.headers, currentToken)) {
        if (isAdminRequest) {
          useAdminStore.getState().logout();
          if (submitted && currentUser === submitted.userToken) useUserStore.getState().logout();
        } else {
          useUserStore.getState().logout();
          if (submitted && currentAdmin === submitted.adminToken) useAdminStore.getState().logout();
        }
        // UserRoute/AdminRoute own navigation in response to these store changes.
        // Do not force a browser reload from a transport callback.
      }
    }
    return Promise.reject(error);
  }
);

// ─── Auth ─────────────────────────────────────────────────────────────────────
export const login = (username: string, password: string) =>
  api.post<{ token: string; username: string }>('/auth/login', { username, password }).then(r => r.data);

export const changeAdminPassword = (oldPassword: string, newPassword: string) =>
  api.post<{ success: true }>('/auth/change-password', { oldPassword, newPassword }).then(r => r.data);

export type AccountRole = 'operator'|'designer'|'reviewer'|'admin';
export interface UserSession {
  roles: AccountRole[];
  userId: string;
  token: string;
  username: string;
  isAdmin: boolean;
  adminToken?: string;
}
export const userLogin = (username: string, password: string) =>
  api.post<UserSession>('/user-auth/login', { username, password }).then(r => r.data);

export interface UserPermissions {
  canUseWorkspace: boolean;
  canUseProductTools: boolean;
  canUseProductSuite: boolean;
  canUseGallery: boolean;
  canUseSharedPresets: boolean;
}

export interface CurrentUserProfile {
  roles: AccountRole[];
  isAdmin: boolean;
  id: string;
  username: string;
  dailyGenerationQuota: number;
  createdAt: string;
  permissions: UserPermissions;
  quota: {
    used: number;
    limit: number;
    remaining: number;
  };
}

export const getCurrentUser = () =>
  api.get<CurrentUserProfile>('/user-auth/me').then(r => r.data);

export const changeUserPassword = (currentPassword: string, newPassword: string) =>
  api.post<{ success: true }>('/user-auth/change-password', { currentPassword, newPassword }).then(r => r.data);

export interface RuntimeStatus {
  images?: {generating:number;queued:number;saving:number;unknown:number;mine:number;updatedAt:string};
  active: number;
  limit: number;
  queued: number;
}

export const getRuntimeStatus = () =>
  api.get<RuntimeStatus>('/runtime-status', { timeout: 5_000 }).then(r => r.data);

export interface NetworkEntryPointsResponse {
  port: number;
  urls: string[];
}

export const getNetworkEntryPoints = () =>
  api.get<NetworkEntryPointsResponse>('/network/entry-points', { timeout: 5_000 }).then(r => r.data);

// ─── Project creation foundation ──────────────────────────────────────────────
export interface CommercePlatform {
  id: string; name: string; description: string; rules: Record<string, unknown>;
  rulesVersion: number; sortOrder: number; isActive: boolean; createdAt: string; updatedAt: string;
}
export const getCommercePlatforms = () => api.get<{ items: CommercePlatform[] }>('/platforms').then(r => r.data.items);
export const getAdminCommercePlatforms = () => api.get<{ items: CommercePlatform[] }>('/platforms/admin').then(r => r.data.items);
export const createCommercePlatform = (data: { name: string; description?: string; rules?: Record<string, unknown>; sortOrder?: number; isActive?: boolean }) => api.post<CommercePlatform>('/platforms/admin', data).then(r => r.data);
export const updateCommercePlatform = (id: string, data: { name: string; description?: string; rules?: Record<string, unknown>; sortOrder?: number; isActive?: boolean; rulesVersion: number }) => api.put<CommercePlatform>(`/platforms/admin/${encodeURIComponent(id)}`, data).then(r => r.data);

export interface ProductProject {
  id: string; sku: string; name: string; description: string; productRules: Record<string, unknown>;
  visibility: 'internal' | 'private'; ownerId: string; createdById: string; revision: number; createdAt: string; updatedAt: string;
}
export const getProductProjects = (page = 1, pageSize = 100) => api.get<{ items: ProductProject[]; hasMore: boolean }>('/projects', { params: { page, pageSize } }).then(r => r.data);
export const createProductProject = (data: { sku: string; name: string; description?: string; productRules?: Record<string, unknown>; visibility?: 'internal' | 'private' }) => api.post<ProductProject>('/projects', data).then(r => r.data);
export const updateProductProject = (id: string, data: { sku: string; name: string; description?: string; productRules?: Record<string, unknown>; visibility?: 'internal' | 'private'; revision: number }) => api.put<ProductProject>(`/projects/${encodeURIComponent(id)}`, data).then(r => r.data);

export type CreationStage = 'requirements' | 'directions' | 'samples' | 'configuration' | 'results';
export interface CreationScheme {
  id: string; projectId: string; platformId: string; name: string; ownerId: string; createdById: string;
  visibility: 'inherit' | 'internal' | 'private'; stage: CreationStage; revision: number;
  managed: boolean; archivedAt: string | null; createdAt: string; updatedAt: string;
}
export const getCreationSchemes = (projectId: string) => api.get<{ items: CreationScheme[] }>('/schemes', { params: { projectId } }).then(r => r.data.items);
export const createCreationScheme = (data: { projectId: string; platformId: string; name: string; visibility?: CreationScheme['visibility']; stage?: 'requirements'; requirements?: string; draft?: Record<string, unknown> }) => api.post<CreationScheme>('/schemes', data).then(r => r.data);
/** Legacy metadata/draft edits only. Managed workspaces use /creation; stage changes are rejected. */
export const updateCreationScheme = (id: string, data: { name?: string; visibility?: CreationScheme['visibility']; stage?: CreationStage; requirements?: string; draft?: Record<string, unknown>; revision: number }) => api.put<CreationScheme>(`/schemes/${encodeURIComponent(id)}`, data).then(r => r.data);

// ─── Generate ─────────────────────────────────────────────────────────────────
export interface GeneratePayload {
  prompt: string; negPrompt?: string; provider: string; model: string;
  style?: string; productCategory?: string; width?: number; height?: number; quality?: string;
  sourceImage?: string; mask?: string; strength?: number; seed?: number;
}

const GENERATION_SIZES = new Set(['256x256', '512x512', '1024x1024', '2048x2048', '1792x1024', '1024x1792', '4096x4096']);

function normalizedGeneratePayload(data: GeneratePayload): GeneratePayload {
  const prompt = data.prompt.trim();
  const negPrompt = data.negPrompt?.trim() || '';
  const provider = data.provider.trim().toLowerCase();
  const model = data.model.trim();
  if (!prompt) throw new Error('Prompt is required');
  if (prompt.length > 4_000) throw new Error('Prompt must contain at most 4000 characters');
  if (negPrompt.length > 2_000) throw new Error('Negative prompt must contain at most 2000 characters');
  if (!provider) throw new Error('Image provider is required');
  if (!model) throw new Error('Image model is required');
  if (model.length > 128) throw new Error('Image model name must contain at most 128 characters');

  const width = Number.isInteger(data.width) ? data.width! : 1024;
  const height = Number.isInteger(data.height) ? data.height! : 1024;
  if (!GENERATION_SIZES.has(`${width}x${height}`)) {
    throw new Error(`Unsupported image size: ${width}x${height}`);
  }

  const sourceImage = data.sourceImage?.replace(/^data:image\/jpg;/i, 'data:image/jpeg;');
  if (sourceImage && !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(sourceImage)) {
    throw new Error('Product image must be PNG, JPEG, WebP, or GIF');
  }

  const mask = data.mask;
  if (mask && !/^data:image\/png;base64,/i.test(mask)) throw new Error('Mask must be a PNG data URI');
  if (mask && !sourceImage) throw new Error('Mask requires a source image');

  if (data.strength !== undefined && (
    !Number.isFinite(data.strength)
    || data.strength < 0.01
    || data.strength > 1
  )) {
    throw new Error('Image transformation strength must be between 0.01 and 1');
  }

  return {
    prompt,
    negPrompt,
    provider: provider === 'xai' ? 'grok' : provider,
    model,
    style: data.style?.trim() || 'default',
    productCategory: data.productCategory,
    width,
    height,
    quality: data.quality === 'hd' || data.quality === 'high' ? 'high' : data.quality === 'low' ? 'low' : 'medium',
    ...(sourceImage ? { sourceImage } : {}),
    ...(mask ? { mask } : {}),
    ...(data.strength !== undefined ? { strength: data.strength } : {}),
    ...(Number.isInteger(data.seed) ? { seed: data.seed } : {}),
  };
}

export const generate = (data: GeneratePayload) =>
  api.post<{ id: string; imageUrl: string; duration: number; pending: boolean }>(
    '/generate', normalizedGeneratePayload(data), { timeout: 30_000 },  // 只等前置校验，30s 足够；实际生成异步进行
  ).then(r => r.data);

/** 轮询生成状态，直到 completed/failed 或超时 */
export interface GenerateStatus {
  id: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  imageUrl: string | null;
  error: string | null;
  duration: number;
  errorType?: string | null;
  statusCode?: number | null;
  retryable?: boolean;
  imageSize?: GeneratedImageSize | null;
}
export const getGenerateStatus = (id: string) =>
  api.get<GenerateStatus>(`/generate/status/${id}`, { timeout: 10_000 }).then(r => r.data);

export interface KeepImageResult {
  id: string;
  kept: boolean;
  lifecycle: 'active' | 'kept' | 'discarded';
  keptAt: string | null;
}

export const keepGeneratedImage = (id: string, keep = true) =>
  api.post<KeepImageResult>(`/generate/${id}/keep`, { keep }).then(r => r.data);

export const keepGeneratedImages = (ids: string[], keep = true) =>
  api.post<{ items: KeepImageResult[] }>('/generate/keep', { ids, keep }).then(r => r.data);

// ─── Gallery ──────────────────────────────────────────────────────────────────
export interface GalleryImage {
  id: string;
  prompt: string;
  style: string;
  tags?: string;
  width: number;
  height: number;
  imageUrl: string;
  thumbnailUrl: string;
  provider: string;
  createdAt: string;
  lifecycle: string;
  kept: boolean;
  keptAt: string | null;
  galleryGroupId: string | null;
  ownerName?: string;
  isMine?: boolean;
  isFavorite: boolean;
}

export interface GalleryGroup {
  id: string;
  name: string;
  coverImageId: string;
  createdAt: string;
  updatedAt: string;
  imageCount: number;
  isMine?: boolean;
  cover: GalleryImage;
  images: GalleryImage[];
}

export interface GalleryQuery {
  limit?: number;
  search?: string;
  favorite?: boolean;
  mine?: boolean;
  cursor?: string;
}

export const getGallery = (params?: {
  limit?: number; search?: string;
  favorite?: boolean; mine?: boolean; cursor?: string;
}) =>
  api.get<{ items: GalleryImage[]; total: number; nextCursor: string | null }>('/gallery', { params }).then(r => r.data);

export const getGalleryGroups = (params?: GalleryQuery) =>
  api.get<GalleryGroup[]>('/gallery/groups', { params }).then(r => r.data);

export const createGalleryGroup = (data: { name?: string; imageIds: string[]; coverImageId?: string }) =>
  api.post<GalleryGroup>('/gallery/groups', data).then(r => r.data);

export const updateGalleryGroup = (id: string, data: { name?: string; coverImageId?: string }) =>
  api.patch<GalleryGroup>(`/gallery/groups/${id}`, data).then(r => r.data);

export const dissolveGalleryGroup = (id: string) =>
  api.delete(`/gallery/groups/${id}`).then(r => r.data as { success: true });

export const toggleFavorite = (id: string) =>
  api.patch(`/gallery/${id}/favorite`).then(r => r.data);

// ─── Config / Providers ───────────────────────────────────────────────────────
export interface ModelCapabilities {
  textToImage: boolean;
  imageToImage: boolean;
  strength: boolean;
  textToVideo?: boolean;
  imageToVideo?: boolean;
  keyframes?: boolean;
  text?: boolean;
  multimodal?: boolean;
  maskEditing?: boolean;
}

export interface PublicProvider {
  provider: string;
  label?: string;
  models: string[];
  capabilities?: Record<string, ModelCapabilities>;
}

export const getImageModelProviders = () =>
  api.get<PublicProvider[]>('/config/providers/image').then(r => r.data);

export const getVideoModelProviders = () =>
  api.get<PublicProvider[]>('/config/providers/video').then(r => r.data);

export type VideoGenerationMode = 'text' | 'image' | 'keyframes';
type VideoGenerationStatus = 'queued' | 'in_progress' | 'completed' | 'failed';

export interface VideoGeneration {
  id: string;
  userId: string;
  provider: string;
  model: string;
  prompt: string;
  negativePrompt: string;
  mode: VideoGenerationMode;
  sourceImageUrl: string;
  keyframeUrls: string[];
  remoteTaskId: string;
  remoteVideoId: string;
  status: VideoGenerationStatus;
  progress: number;
  videoUrl: string;
  storageDir: string;
  error: string | null;
  width: number;
  height: number;
  numFrames: number;
  frameRate: number;
  numInferenceSteps: number | null;
  seed: number | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  pollWarning?: string;
}

export interface CreateVideoGenerationPayload {
  provider: string;
  model: string;
  prompt: string;
  negativePrompt?: string;
  mode: VideoGenerationMode;
  sourceImageUrl?: string;
  keyframeUrls?: string[];
  width: number;
  height: number;
  numFrames: number;
  frameRate: number;
  numInferenceSteps?: number;
  seed?: number;
}

export const createVideoGeneration = (data: CreateVideoGenerationPayload) =>
  api.post<VideoGeneration>('/videos', data).then(r => r.data);

export const getVideoGenerations = (limit = 30) =>
  api.get<{ items: VideoGeneration[] }>('/videos', { params: { limit } }).then(r => r.data);

export const getVideoGeneration = (id: string) =>
  api.get<VideoGeneration>(`/videos/${encodeURIComponent(id)}`).then(r => r.data);

export interface HostedVideoImage {
  url: string;
  width: number | null;
  height: number | null;
}

export const uploadVideoImage = (data: { image: string; name?: string }) =>
  api.post<HostedVideoImage>('/videos/images', data).then(r => r.data);

export const getPublicSiteConfig = () =>
  api.get('/config/site').then(r => r.data as Record<string, string>);

export interface AdminProvider extends PublicProvider {
  apiKey: string;
  isActive: boolean;
  baseUrl?: string;
  apiProtocol?: CustomApiProtocol;
  proxyUrl?: string;
  proxyConfigured?: boolean;
  displayName: string;
  kind: 'built-in' | 'custom';
}

export type LanguageApiProtocol = 'openai-completions' | 'openai-messages' | 'anthropic-messages' | 'google-gemini';
export type CustomApiProtocol = 'openai-images' | 'openai-chat' | 'gemini' | 'agnes-video' | 'grok-video' | LanguageApiProtocol;

export interface AdminLanguageModelConfig {
  group: 'language' | 'text' | 'multimodal';
  apiKey: string;
  apiKeyConfigured: boolean;
  clearApiKey?: boolean;
  model: string;
  models: string[];
  baseUrl: string;
  apiProtocol: LanguageApiProtocol;
  protocols: Record<string, LanguageApiProtocol>;
}

export interface UpdateLanguageModelConfig {
  apiKey: string;
  clearApiKey?: boolean;
  model: string;
  models: string[];
  baseUrl: string;
  apiProtocol: LanguageApiProtocol;
  protocols: Record<string, LanguageApiProtocol>;
}

export const getAdminLanguageModel = (group: AdminLanguageModelConfig['group'] = 'language') =>
  api.get<AdminLanguageModelConfig>(`/config/admin/language/${group}`).then(r => r.data);

export const discoverAdminLanguageModels = (
  group: AdminLanguageModelConfig['group'],
  data: { apiKey: string; baseUrl: string; apiProtocol?: LanguageApiProtocol },
) => api.post<ProviderConnectionTestResult>(
  `/config/admin/language/${group}/models`,
  data,
).then(r => r.data);

export const updateAdminLanguageModel = (
  group: AdminLanguageModelConfig['group'],
  data: UpdateLanguageModelConfig,
) => api.put<{ success: true; group: AdminLanguageModelConfig['group'] }>(
  `/config/admin/language/${group}`,
  data,
).then(r => r.data);

export interface AdminLanguageProviderCatalog {
  providers: AdminProvider[];
  defaultModel: string;
  models: string[];
  labels: Record<string, string>;
}

export const getAdminLanguageProviders = () =>
  api.get<AdminLanguageProviderCatalog>('/config/admin/language-providers').then(r => r.data);

export const updateAdminLanguageDefault = (model: string) =>
  api.put<{ success: true; model: string }>('/config/admin/language-default', { model }).then(r => r.data);

export type Sub2ApiModelGroup = 'language' | 'text' | 'multimodal' | 'image' | 'video';

export interface Sub2ApiCatalogItem {
  id: string;
  groupId: number;
  groupName: string;
  model: string;
  suggestedGroup: Sub2ApiModelGroup;
  source: 'admin-group-candidates';
  availability: 'unverified';
}

export interface Sub2ApiSyncConfig {
  baseUrl: string;
  adminKey: '';
  adminKeyConfigured: boolean;
  revision: string;
  models: string[];
  catalog: Sub2ApiCatalogItem[];
  lastSyncedAt: string | null;
  warnings: string[];
  catalogCurrent: boolean;
}

export interface Sub2ApiSyncResult extends Sub2ApiSyncConfig {
  success: true;
  activeGroupCount: number;
  failedGroupCount: number;
}

export const getSub2ApiSyncConfig = (signal?: AbortSignal) =>
  api.get<Sub2ApiSyncConfig>('/config/admin/sub2api', { signal }).then(r => r.data);

export const syncSub2ApiModels = (
  { baseUrl, apiKey, revision }: { baseUrl: string; apiKey: string; revision: string },
  signal?: AbortSignal,
) => api.post<Sub2ApiSyncResult>('/config/admin/sub2api/sync', { baseUrl, apiKey, revision }, { signal }).then(r => r.data);

export interface ImportSub2ApiModelPayload {
  bindingId: string;
  revision: string;
  group: Sub2ApiModelGroup;
  apiProtocol: LanguageApiProtocol | 'openai-images' | 'openai-chat' | 'agnes-video' | 'grok-video';
  textToImage?: boolean;
  imageToImage?: boolean;
  strength?: boolean;
  textToVideo?: boolean;
  imageToVideo?: boolean;
  keyframes?: boolean;
}

export interface Sub2ApiImportResult {
  success: true;
  group: Sub2ApiModelGroup;
  model: string;
  provider: string;
  requiresApiKey: boolean;
  isActive: boolean;
  alreadyImported: boolean;
}

export const importSub2ApiModel = (
  { bindingId, revision, group, apiProtocol, textToImage, imageToImage, strength, textToVideo, imageToVideo, keyframes }: ImportSub2ApiModelPayload,
  signal?: AbortSignal,
) => api.post<Sub2ApiImportResult>('/config/admin/sub2api/import', {
  bindingId, revision, group, apiProtocol, textToImage, imageToImage, strength, textToVideo, imageToVideo, keyframes,
}, { signal }).then(r => r.data);

export interface CustomProviderPayload {
  displayName: string;
  apiKey: string;
  isActive: boolean;
  models: string[];
  capabilities: Record<string, ModelCapabilities>;
  baseUrl: string;
  apiProtocol: CustomApiProtocol;
  proxyUrl?: string;
  clearProxyUrl?: boolean;
}

export const getAdminProviders = () =>
  api.get('/config/admin/all').then(r => r.data as AdminProvider[]);

export const upsertProvider = (provider: string, data: Record<string, unknown>) =>
  api.put(`/config/admin/${encodeURIComponent(provider)}`, data).then(r => r.data);

export interface ProviderConnectionTestResult {
  success: true;
  models: string[];
}

export const testProviderConnection = (provider: string, data: {
  apiKey: string;
  baseUrl?: string;
  proxyUrl?: string;
  clearProxyUrl?: boolean;
}) =>
  api.post<ProviderConnectionTestResult>(`/config/admin/${encodeURIComponent(provider)}/test`, data).then(r => r.data);

export const deleteProvider = (provider: string) =>
  api.delete(`/config/admin/${encodeURIComponent(provider)}`).then(r => r.data);

export const createCustomProvider = (data: CustomProviderPayload) =>
  api.post<{ success: true; provider: string; isActive: boolean }>('/config/admin/custom', data).then(r => r.data);

export const updateCustomProvider = (provider: string, data: CustomProviderPayload) =>
  api.put(`/config/admin/custom/${encodeURIComponent(provider)}`, data).then(r => r.data);

export const testCustomProviderConnection = (provider: string, data: {
  apiKey: string;
  baseUrl?: string;
  apiProtocol: CustomApiProtocol;
}) =>
  api.post<ProviderConnectionTestResult>(`/config/admin/custom/${encodeURIComponent(provider)}/test`, data).then(r => r.data);

export const testNewCustomProviderConnection = (data: {
  apiKey: string;
  baseUrl?: string;
  apiProtocol: CustomApiProtocol;
}) =>
  api.post<ProviderConnectionTestResult>('/config/admin/custom/connection-test', data).then(r => r.data);

export const deleteCustomProvider = (provider: string) =>
  api.delete(`/config/admin/custom/${encodeURIComponent(provider)}`).then(r => r.data);

// ─── Admin ────────────────────────────────────────────────────────────────────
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

export interface DashboardStats {
  totalImages?: number;
  todayImages?: number;
  range?: StatsRange;
  rangeSummary?: { total: number; imageSuccess: number; kept: number; failed: number; pending: number; keepRate: number };
  keepRate?: KeepRateStats;
  providers?: Array<{ isActive: boolean }>;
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

export interface WasteImagePreview {
  eligibleCount: number;
  oldestCreatedAt: string | null;
  newestCreatedAt: string | null;
  minAgeMinutes: number;
}

export interface WasteImageCleanupResult {
  scanned: number;
  discarded: number;
  failed: number;
  skipped: number;
}

export const getWasteImages = () =>
  api.get<WasteImagePreview>('/admin/waste-images').then(r => r.data);

export const cleanupWasteImages = () =>
  api.post<WasteImageCleanupResult>('/admin/waste-images/cleanup').then(r => r.data);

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

interface AccountUsageItem {
  id: string;
  username: string;
  isActive: boolean;
  dailyGenerationQuota: number;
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
  range?: StatsRange;
}

export const getAccountUsage = (params?: { page?: number; limit?: number; search?: string; start?: string; end?: string }) =>
  api.get<AccountUsagePage>('/admin/users/usage', { params }).then(r => r.data);

export interface ManagedUser {
  id: string;
  username: string;
  isActive: boolean;
  dailyGenerationQuota: number;
  createdAt: string;
  permissions: UserPermissions;
}

export const createManagedUser = (data: {
  username: string;
  password: string;
  dailyGenerationQuota: number;
  isActive: boolean;
}) => api.post<ManagedUser>('/admin/users', data).then(r => r.data);

export const updateManagedUser = (id: string, data: {
  dailyGenerationQuota?: number;
  isActive?: boolean;
}) => api.patch<ManagedUser>(`/admin/users/${id}`, data).then(r => r.data);

export const updateManagedUserPermissions = (id: string, permissions: UserPermissions) =>
  api.patch<ManagedUser>(`/admin/users/${id}/permissions`, permissions).then(r => r.data);

export const resetManagedUserPassword = (id: string, newPassword: string) =>
  api.post<{ success: true }>(`/admin/users/${id}/reset-password`, { newPassword }).then(r => r.data);

export const getLogs = (params?: { page?: number; limit?: number }) =>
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

export interface PromptLibrarySourceConfig {
  id: string;
  name: string;
  url: string;
  homepage: string;
  enabled: boolean;
  custom?: boolean;
}

export interface PromptLibraryFetchProxyConfig {
  enabled: boolean;
  prefix: string;
}

export interface PromptLibrarySourceStatus {
  id: string;
  name: string;
  homepage: string;
  count: number;
  lastSuccessAt: string;
  lastError: string;
  stale: boolean;
}

export const getAdminPromptLibrarySources = () =>
  api.get<{
    sources: PromptLibrarySourceConfig[];
    defaults: PromptLibrarySourceConfig[];
    fetchProxy: PromptLibraryFetchProxyConfig;
    fetchProxyDefault: PromptLibraryFetchProxyConfig;
  }>('/prompt-library/admin/sources').then(r => r.data);

export const updateAdminPromptLibrarySources = (sources: PromptLibrarySourceConfig[]) =>
  api.put<{ success: true; sources: PromptLibrarySourceConfig[]; fetchProxy: PromptLibraryFetchProxyConfig }>('/prompt-library/admin/sources', { sources }).then(r => r.data);

export const updateAdminPromptLibraryFetchProxy = (fetchProxy: PromptLibraryFetchProxyConfig) =>
  api.put<{ success: true; fetchProxy: PromptLibraryFetchProxyConfig }>('/prompt-library/admin/fetch-proxy', fetchProxy).then(r => r.data);

export const refreshAdminPromptLibrary = () =>
  api.post<{ success: true; sources: PromptLibrarySourceStatus[]; total: number; partial: boolean }>('/prompt-library/admin/refresh').then(r => r.data);

export const getSiteConfig = () =>
  api.get('/admin/site-config').then(r => r.data as Record<string, string>);

export interface StorageInfo {
  uploadDir: string;
  imageCount: number;
  completedCount: number;
  videoUploadDir: string;
  videoCount: number;
  completedVideoCount: number;
  localVideoCount: number;
}
export const getStorageInfo = () =>
  api.get<StorageInfo>('/admin/storage-info').then(r => r.data);

export const updateSiteConfig = (data: Record<string, string>) =>
  api.put('/admin/site-config', data).then(r => r.data);

export const deleteImage = (id: string) =>
  api.delete(`/admin/images/${id}`).then(r => r.data);

export const deleteVideo = (id: string) =>
  api.delete(`/admin/videos/${id}`).then(r => r.data);

type ProductSuiteRegion = 'domestic' | 'overseas';

export interface ProductSuitePreset {
  id: string;
  name: string;
  region: ProductSuiteRegion;
  platform: ProductSuitePlatform;
  referenceImages: string[];
  templates: ProductSuitePromptItem[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductSuitePresetPayload {
  name: string;
  region: ProductSuiteRegion;
  platform: ProductSuitePlatform;
  referenceImages: string[];
  templates: ProductSuitePromptItem[];
  isActive: boolean;
}

export interface ProductCategoryPreset {
  id: string;
  name: string;
  templates: ProductSuitePromptItem[];
  subcategories: ProductSubcategoryPreset[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductSubcategoryPreset {
  id: string;
  name: string;
  templates: ProductSuitePromptItem[];
}

export interface ProductCategoryPresetPayload {
  name: string;
  templates: ProductSuitePromptItem[];
  subcategories: ProductSubcategoryPreset[];
  isActive: boolean;
}

export const getProductSuitePresets = () =>
  api.get<ProductSuitePreset[]>('/admin/product-suite-presets').then(r => r.data);

export const createProductSuitePreset = (data: ProductSuitePresetPayload) =>
  api.post<ProductSuitePreset>('/admin/product-suite-presets', data, { timeout: 120_000 }).then(r => r.data);

export const updateProductSuitePreset = (id: string, data: ProductSuitePresetPayload) =>
  api.put<ProductSuitePreset>(`/admin/product-suite-presets/${id}`, data, { timeout: 120_000 }).then(r => r.data);

export const deleteProductSuitePreset = (id: string) =>
  api.delete(`/admin/product-suite-presets/${id}`).then(r => r.data);

export const generateProductSuitePresetTemplates = (id: string, count = 10) =>
  api.post<ProductSuitePreset>(`/admin/product-suite-presets/${id}/generate-templates`, { count }, { timeout: 120_000 }).then(r => r.data);

export const getProductCategoryPresets = () =>
  api.get<ProductCategoryPreset[]>('/admin/product-suite-category-presets').then(r => r.data);

export const createProductCategoryPreset = (data: ProductCategoryPresetPayload) =>
  api.post<ProductCategoryPreset>('/admin/product-suite-category-presets', data).then(r => r.data);

export const updateProductCategoryPreset = (id: string, data: ProductCategoryPresetPayload) =>
  api.put<ProductCategoryPreset>(`/admin/product-suite-category-presets/${id}`, data).then(r => r.data);

export const deleteProductCategoryPreset = (id: string) =>
  api.delete(`/admin/product-suite-category-presets/${id}`).then(r => r.data);

// ─── Prompt Generator ─────────────────────────────────────────────────────────
export interface PromptOptions {
  product: string;
  model?: string;
  scene?: string;
  category?: string;
  style?: string;
  extra?: string;
}
export interface PromptDropdownOptions {
  scenes: Record<string, string>;
  categories: Record<string, string>;
  styles: Record<string, string>;
}
export const getPromptOptions = () =>
  api.get<PromptDropdownOptions>('/prompt/options', { timeout: 5_000 }).then(r => r.data);

export interface TextPromptModelOptions {
  defaultModel: string;
  models: string[];
  labels: Record<string, string>;
}

export const getTextPromptModels = () =>
  api.get<TextPromptModelOptions>('/prompt/language-models', { timeout: 5_000 }).then(r => r.data);

export const getMultimodalPromptModels = () =>
  api.get<TextPromptModelOptions>('/prompt/multimodal-models', { timeout: 5_000 }).then(r => r.data);

export const generateTextPrompt = (data: PromptOptions) =>
  api.post<{ prompt: string }>('/prompt/generate', data, { timeout: 35_000 }).then(r => r.data);

export interface PromptLibraryItem {
  id: string;
  sourceId: string;
  category: string;
  title: string;
  prompt: string;
  description: string;
  coverUrl: string;
  referenceImageUrls: string[];
  tags: string[];
  author: string;
  sourceUrl: string;
  createdAt: string;
  imageMode?: string;
  imageModel?: string;
  imageSize?: string;
  imageCount?: number;
}

export interface PromptLibrarySourceStatus {
  id: string;
  name: string;
  homepage: string;
  count: number;
  lastSuccessAt: string;
  lastError: string;
  stale: boolean;
}

export interface PromptLibraryResponse {
  items: PromptLibraryItem[];
  total: number;
  page: number;
  pageSize: number;
  tags: string[];
  sources: PromptLibrarySourceStatus[];
  partial: boolean;
}

export interface PromptLibraryQuery {
  keyword?: string;
  source?: string;
  tags?: string[];
  page?: number;
  pageSize?: number;
}

function promptLibraryParams(query: PromptLibraryQuery) {
  return {
    keyword: query.keyword?.trim() || undefined,
    source: query.source || undefined,
    tags: query.tags?.length ? query.tags.join(',') : undefined,
    page: query.page || 1,
    pageSize: query.pageSize || 20,
  };
}

export const getPromptLibrary = (query: PromptLibraryQuery = {}) =>
  api.get<PromptLibraryResponse>('/prompt-library', {
    params: promptLibraryParams(query),
    timeout: 30_000,
  }).then(r => r.data);

export const refreshPromptLibrary = (query: PromptLibraryQuery = {}) =>
  api.post<PromptLibraryResponse>('/prompt-library/refresh', undefined, {
    params: promptLibraryParams(query),
    timeout: 90_000,
  }).then(r => r.data);

interface ReferenceImageAnalysis {
  composition: string;
  lighting: string;
  palette: string;
  background: string;
  camera: string;
  visualStyle: string;
  transferableElements: string[];
  avoid: string[];
}

export interface Img2ImgPromptResult {
  analysis: ReferenceImageAnalysis;
  prompt: string;
  negativePrompt: string;
}

export interface Img2ImgPromptOptions extends PromptOptions {
  productImage: string;
  referenceImage: string;
}

export const generateMultimodalImg2ImgPrompt = (data: Img2ImgPromptOptions) =>
  api.post<Img2ImgPromptResult>('/prompt/img2img', data, { timeout: 70_000 }).then(r => r.data);

export interface MultiScenePromptItem {
  scene: string;
  goal: string;
  prompt: string;
  negativePrompt: string;
}

export interface MultiScenePromptResult {
  scenes: MultiScenePromptItem[];
}

export const generateMultiScenePrompts = (data: {
  productPrompt: string;
  count: number;
  extra?: string;
  productImages?: string[];
}) => api.post<MultiScenePromptResult>('/prompt/multi-scene', data, { timeout: 90_000 }).then(r => r.data);

type ProductAnalysisDimensionKey =
  | 'subjectClarity'
  | 'composition'
  | 'lighting'
  | 'background'
  | 'commercialReadiness';

interface ProductAnalysisDimension {
  key: ProductAnalysisDimensionKey;
  label: string;
  score: number;
  comment: string;
}

export interface ProductImageAnalysisResult {
  productName: string;
  category: string;
  visualSummary: string;
  overallScore: number;
  dimensions: ProductAnalysisDimension[];
  strengths: string[];
  improvements: string[];
}

export const analyzeProductImageWithMultimodal = (data: { productImage: string; model?: string }) =>
  api.post<ProductImageAnalysisResult>(
    '/prompt/product-analysis',
    data,
    { timeout: 70_000 },
  ).then(r => r.data);

export interface ProductCopyOptions {
  productImage: string;
  productName?: string;
  platform?: 'general' | 'taobao' | 'jd' | 'douyin' | 'xiaohongshu';
  tone?: 'professional' | 'concise' | 'lifestyle';
  extra?: string;
  model?: string;
}

export interface ProductCopyResult {
  titles: string[];
  description: string;
  sellingPoints: string[];
  keywords: string[];
  audience: string;
}

export const generateProductCopyWithMultimodal = (data: ProductCopyOptions) =>
  api.post<ProductCopyResult>('/prompt/product-copy', data, { timeout: 70_000 }).then(r => r.data);

export type ProductSuitePlatform =
  | 'taobao' | 'jd' | 'douyin' | 'xiaohongshu' | 'pinduoduo'
  | 'amazon' | 'shopify' | 'ebay' | 'etsy' | 'tiktok' | 'shopee';

export interface ProductSuitePromptOptions {
  product: string;
  platform: ProductSuitePlatform;
  count: number;
  mainCount?: number;
  detailCount?: number;
  extra?: string;
  productImage: string;
  referenceImages?: string[];
  presetId?: string;
  categoryPresetId?: string;
  subcategoryId?: string;
}

export interface ProductSuitePromptItem {
  imageType: 'main' | 'sub';
  scene: string;
  goal: string;
  prompt: string;
  negativePrompt: string;
  size: '1024x1024' | '1792x1024' | '1024x1792';
  conversionDriver?: 'visual' | 'pain' | 'emotion';
  onImageHeadline?: string;
  supportLabels?: string[];
  styleLock?: string;
}

export interface ProductSuitePromptResult {
  platform: string;
  prompts: ProductSuitePromptItem[];
}

export interface EcommerceSkill {
  id: string;
  name: string;
  description: string;
  analysisFocus: string[];
  taskPlan: string[];
  qualityRules: string[];
}

export const getEcommerceSkills = () =>
  api.get<{ skills: EcommerceSkill[] }>('/prompt/ecommerce-skills').then(r => r.data);

export const getAdminAgentSkills = () =>
  api.get<{ skills: EcommerceSkill[]; defaults: EcommerceSkill[] }>('/agent/admin/skills').then(r => r.data);

export const updateAdminAgentSkills = (skills: EcommerceSkill[]) =>
  api.put<{ success: true; skills: EcommerceSkill[] }>('/agent/admin/skills', { skills }).then(r => r.data);

export const updateAdminAgentSkill = (id: string, skill: EcommerceSkill) =>
  api.put<{ success: true; skills: EcommerceSkill[] }>(`/agent/admin/skills/${encodeURIComponent(id)}`, { skill }).then(r => r.data);

export const downloadAdminAgentSkills = (id?: string) =>
  api.get<Blob>(id
    ? `/agent/admin/skills/${encodeURIComponent(id)}/download`
    : '/agent/admin/skills/download', { responseType: 'blob' }).then(r => r.data);

export const deleteAdminAgentSkill = (id: string) =>
  api.delete<{ success: true; skills: EcommerceSkill[] }>(`/agent/admin/skills/${encodeURIComponent(id)}`).then(r => r.data);

export const importAdminSkillFromUrl = (url: string) =>
  api.post<{ success: true; skills: EcommerceSkill[] }>('/agent/admin/skills/import-url', { url }).then(r => r.data);

export interface EcommerceAgentTaskItem {
  id: string;
  imageType: 'main' | 'detail';
  title: string;
  prompt: string;
  negativePrompt: string;
  size: '1024x1024' | '1024x1792';
  conversionDriver: 'visual' | 'pain' | 'emotion';
  onImageHeadline: string;
  supportLabels: string[];
  styleLock: string;
  status: 'queued' | 'planning' | 'generating' | 'completed' | 'partial' | 'failed';
  imageUrl: string;
  generationId: string;
  error: string;
}

export interface EcommerceAgentTask {
  id: string;
  status: 'queued' | 'planning' | 'generating' | 'completed' | 'partial' | 'failed';
  skill: EcommerceSkill;
  items: EcommerceAgentTaskItem[];
  error: string;
  createdAt: string;
  updatedAt: string;
}

export const createEcommerceAgentTask = (data: {
  product: string;
  productImage: string;
  productImages: string[];
  referenceImages: string[];
  platform: ProductSuitePlatform;
  requirement?: string;
  skillId: string;
  provider: string;
  model: string;
  count: number;
  mainCount: number;
  detailCount: number;
  width: number;
  height: number;
  strength?: number;
}) => api.post<EcommerceAgentTask>('/agent/ecommerce', data, { timeout: 30_000 }).then(r => r.data);

export const getEcommerceAgentTask = (id: string) =>
  api.get<EcommerceAgentTask>(`/agent/ecommerce/${encodeURIComponent(id)}`).then(r => r.data);

export const generateProductSuitePromptsWithMultimodal = (data: ProductSuitePromptOptions & { skillId?: string }) =>
  api.post<ProductSuitePromptResult>('/prompt/product-suite', data, { timeout: 120_000 }).then(r => r.data);

export const getPublicProductSuitePresets = () =>
  api.get<ProductSuitePreset[]>('/prompt/product-suite/presets').then(r => r.data);

export const getPublicProductCategoryPresets = () =>
  api.get<ProductCategoryPreset[]>('/prompt/product-suite/category-presets').then(r => r.data);
