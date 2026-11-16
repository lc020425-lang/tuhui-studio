import { GENERATION_SUBMIT_TIMEOUT_MS } from '../lib/generationSubmissionPolicy';
import axios, { AxiosHeaders } from 'axios';
import { useAdminStore, useUserStore } from '../store';

const api = axios.create({ baseURL: '/api', timeout: 120_000, withCredentials: true });

function isAdminApiRequest(url: string): boolean {
  const path = url.split(/[?#]/, 1)[0];
  return ['/admin', '/config/admin', '/prompt-library/admin', '/platforms/admin']
    .some(prefix => path === prefix || path.startsWith(`${prefix}/`))
    || path === '/auth/change-password';
}

/**
 * Turn every expired protected request into one predictable user action.
 * requestToken protects a newly logged-in account from a late 401 belonging to
 * an older in-flight request. A missing request token still expires the current
 * session: that is the broken-session case this handler is meant to recover.
 */
export function forceReLogin(scope: 'user' | 'admin', requestToken?: string): void {
  const store = scope === 'admin' ? useAdminStore : useUserStore;
  const currentToken = store.getState().token;
  if (requestToken && currentToken && requestToken !== currentToken) return;

  store.getState().logout();
  if (typeof window === 'undefined' || window.location.pathname === '/login') return;

  const path = window.location.pathname;
  const onAdminPage = /^\/(?:admin(?:\/|$)|admin-embedded(?:\/|$)|platform-admin(?:\/|$))/.test(path);
  if (scope === 'admin' && useUserStore.getState().token) {
    if (onAdminPage) window.location.href = '/no-access?reason=admin_session_expired';
    return;
  }

  const redirect = path + window.location.search + window.location.hash;
  window.location.href = `/login?reason=session_expired&redirect=${encodeURIComponent(redirect)}`;
}

// Capture credentials in the caller's turn; a queued interceptor could otherwise
// attach a newly logged-in account's token to the previous account's action.
api.interceptors.request.use(cfg => {
  const token = isAdminApiRequest(cfg.url || '')
    ? useAdminStore.getState().token
    : useUserStore.getState().token || ((cfg.url || '').split(/[?#]/, 1)[0] === '/runtime-status' ? useAdminStore.getState().token : null);
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  return cfg;
}, undefined, { synchronous: true });

// 响应拦截器：
// 1) 把后端的 { error } 文案覆盖到 err.message，让所有调用点的 err.message 显示真实原因
// 2) 401 使失效会话退出并回到登录页，不能清除后来登录的新会话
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
      const adminRequest = isAdminApiRequest(requestPath);
      const authorization = AxiosHeaders.from(error?.config?.headers).get('Authorization');
      const requestToken = typeof authorization === 'string'
        ? authorization.replace(/^Bearer\s+/i, '') || undefined
        : undefined;
      forceReLogin(adminRequest ? 'admin' : 'user', requestToken);
    }
    return Promise.reject(error);
  }
);

// ─── Auth ─────────────────────────────────────────────────────────────────────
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

export interface UserPermissions {
  canUseWorkspace: boolean;
  canUseProductTools: boolean;
  canUseProductSuite: boolean;
  canUseGallery: boolean;
  canUseSharedPresets: boolean;
}

export interface CurrentUserProfile {
  id: string;
  username: string;
  displayName?: string | null;
  email?: string | null;
  dailyGenerationQuota: number;
  createdAt: string;
  permissions: UserPermissions;
  quota: {
    used: number;
    limit: number;
    remaining: number;
    site?: { used: number; limit: number; remaining: number };
  };
}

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

export interface RuntimeStatus {
  images?: { active: number; queued: number } | null;
  active: number;
  limit: number;
  queued: number;
  degraded?: boolean;
  redis?: 'ok' | 'unavailable';
  worker?: 'ok' | 'unavailable';
  workers?: number;
  failure?: 'redis_unavailable' | 'worker_unavailable';
  limitScope?: 'image-queue-global;other-ai-per-api-process';
}

export interface ServiceHealth extends RuntimeStatus {
  version: string;
  revision?: string;
}

export const getRuntimeStatus = (signal?: AbortSignal) =>
  api.get<RuntimeStatus>('/runtime-status', { timeout: 5_000, signal }).then(r => r.data);

export const getServiceHealth = (signal?: AbortSignal) =>
  api.get<ServiceHealth>('/health', { timeout: 5_000, signal }).then(r => r.data);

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

export type SuiteExpandStage = 'samples' | 'results';
export interface SuiteShotTask {
  taskId: string; slotId: string; kind: 'main' | 'scene' | 'detail' | 'selling-point' | 'custom';
  title: string; index: number; count: number; prompt: string; dependsOn: string[];
  source: 'product'; styleRef: 'sample' | 'none';
}
export interface SuitePlan {
  packId: string; packVersion: number; skillId?: string; stage: SuiteExpandStage; tasks: SuiteShotTask[];
}
export const expandSuitePack = (data: {
  packId?: string; packVersion?: number; stage: SuiteExpandStage;
  requirement: string; directionPrompt: string; counts?: Record<string, number>; skillId?: string;
}) => api.post<SuitePlan>('/suite-packs/expand', data).then(r => r.data);

// ─── Generate ─────────────────────────────────────────────────────────────────
export const IMAGE_ASPECT_RATIOS = ['1:1', '4:5', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9'] as const;
export type ImageAspectRatio = typeof IMAGE_ASPECT_RATIOS[number];
export function isCustomImageAspectRatio(value: unknown): value is string {
  if (typeof value !== 'string' || value !== value.trim() || !/^\d{1,4}:\d{1,4}$/.test(value)) return false;
  const [width, height] = value.split(':').map(Number);
  return width > 0 && height > 0 && width <= 1000 && height <= 1000
    && Math.max(width / height, height / width) <= 3;
}
export interface ImageModelPreset {
  resolution?: '1k' | '2k' | '4k';
  resolutions?: ImageOutputResolution[];
  qualities?: ImageQualityToken[];
  applyQuality?: boolean;
  sizes: Partial<Record<ImageAspectRatio, { width: number; height: number }>>;
  quality: ImageQualityToken;
  strength?: number;
}

export type ImageOutputResolution = '1k' | '2k' | '4k';
/** Legacy tokens administrators can publish; `standard`/`hd` are aliases of medium/high. */
export type ImageOutputQuality = 'low' | 'medium' | 'high' | 'standard' | 'hd';
/** Every quality token the server accepts, including the OpenAI Images native ones. */
export type ImageQualityToken = ImageOutputQuality | 'auto' | 'xhigh' | 'max';
export type ImageOutputFormat = 'png' | 'jpeg' | 'webp';

export interface GeneratePayload {
  resolution?: ImageOutputResolution;
  prompt: string; negPrompt?: string; provider: string; model: string;
  style?: string; productCategory?: string; width?: number; height?: number; quality?: string;
  aspectRatio?: ImageAspectRatio;
  customAspectRatio?: string;
  limitFileSize?: boolean;
  sourceImage?: string; mask?: string; maskMode?: 'guided' | 'native'; strength?: number; seed?: number;
  outputFormat?: ImageOutputFormat;
  outputCompression?: number;
  idempotencyKey?: string;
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
  const ratioMode = data.aspectRatio !== undefined || data.customAspectRatio !== undefined;
  if (data.customAspectRatio !== undefined) {
    if (data.aspectRatio !== undefined) throw new Error('请选择固定比例或自定义比例');
    if (!isCustomImageAspectRatio(data.customAspectRatio)) {
      throw new Error('自定义比例需填写 1–1000 的正整数，比例范围为 1:3 至 3:1');
    }
  }
  if (data.aspectRatio !== undefined && !IMAGE_ASPECT_RATIOS.includes(data.aspectRatio)) {
    throw new Error('Unsupported image aspect ratio');
  }
  if (!ratioMode && !GENERATION_SIZES.has(`${width}x${height}`)) {
    throw new Error(`Unsupported image size: ${width}x${height}`);
  }

  if (data.resolution !== undefined && !['1k', '2k', '4k'].includes(data.resolution)) throw new Error('请选择 1K、2K 或 4K 清晰度');
  if (ratioMode && data.quality !== undefined && !['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'standard', 'hd'].includes(data.quality)) throw new Error('请选择有效画质');
  if (data.outputFormat !== undefined && !['png', 'jpeg', 'webp'].includes(data.outputFormat)) throw new Error('输出格式只能是 png、jpeg 或 webp');
  if (data.outputCompression !== undefined && (!Number.isInteger(data.outputCompression) || data.outputCompression < 0 || data.outputCompression > 100)) {
    throw new Error('压缩率必须是 0 到 100 之间的整数');
  }
  if (data.seed !== undefined && (!Number.isInteger(data.seed) || data.seed < 0 || data.seed > 2_147_483_647)) {
    throw new Error('种子必须是 0 到 2147483647 之间的整数');
  }

  const sourceImage = data.sourceImage?.replace(/^data:image\/jpg;/i, 'data:image/jpeg;');
  if (sourceImage && !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(sourceImage)) {
    throw new Error('Product image must be PNG, JPEG, WebP, or GIF');
  }

  const mask = data.mask;
  if (mask && !/^data:image\/png;base64,/i.test(mask)) throw new Error('Mask must be a PNG data URI');
  if (mask && !sourceImage) throw new Error('Mask requires a source image');
  if (data.maskMode && (!mask || !sourceImage)) throw new Error('Mask editing requires a source image and mask');
  if (data.maskMode && !['guided', 'native'].includes(data.maskMode)) throw new Error('Unsupported mask edit mode');

  if (!ratioMode && data.strength !== undefined && (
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
    ...(ratioMode ? (data.customAspectRatio !== undefined
      ? { customAspectRatio: data.customAspectRatio }
      : { aspectRatio: data.aspectRatio }) : {
      width,
      height,
      quality: data.quality === 'hd' || data.quality === 'high' ? 'high' : data.quality === 'low' ? 'low' : 'medium',
      ...(data.strength !== undefined ? { strength: data.strength } : {}),
    }),
    ...(Number.isInteger(data.seed) ? { seed: data.seed } : {}),
    ...(data.outputFormat ? { outputFormat: data.outputFormat } : {}),
    ...(Number.isInteger(data.outputCompression) ? { outputCompression: data.outputCompression } : {}),
    ...(data.resolution ? { resolution: data.resolution } : {}),
    ...(ratioMode && data.quality !== undefined ? { quality: data.quality } : {}),
    ...(data.limitFileSize === true ? { limitFileSize: true } : {}),
    ...(sourceImage ? { sourceImage } : {}),
    ...(mask ? { mask, ...(data.maskMode ? { maskMode: data.maskMode } : {}) } : {}),
    ...(data.idempotencyKey?.trim() ? { idempotencyKey: data.idempotencyKey.trim() } : {}),
  };
}

export const generate = (data: GeneratePayload) =>
  api.post<{ id: string; imageUrl: string; duration: number; pending: boolean; execution?: 'server' }>(
    '/generate', normalizedGeneratePayload(data), { timeout: GENERATION_SUBMIT_TIMEOUT_MS },
  ).then(r => r.data);

/** 轮询生成状态，直到 completed/failed 或超时 */
export interface GenerateStatus {
  id: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'needs_review';
  execution?: 'server';
  imageUrl: string | null;
  error: string | null;
  duration: number;
  errorType?: string | null;
  statusCode?: number | null;
  retryable?: boolean;
  phase?: 'request' | 'generate' | 'download' | null;
  attempt?: number | null;
  timings?: Partial<Record<'request' | 'generate' | 'download', number>> | null;
  phaseStartedAt?: number | null;
  /** Small preview of a completed result, shown while the original loads. */
  thumbnailUrl?: string;
  /** Typical submit-to-visible time of similar recent tasks, while in flight. */
  expectedMs?: number;
}
export const getGenerateStatus = (id: string) =>
  api.get<GenerateStatus>(`/generate/status/${id}`, { timeout: 10_000 }).then(r => r.data);

export const getGenerationByIdempotencyKey = (key: string) =>
  api.get<{ id: string }>(`/generate/by-idempotency/${encodeURIComponent(key)}`, { timeout: 10_000 }).then(r => r.data);

/** Reports once how long the user waited from submitting until the image was visible. */
export const reportGenerationViewed = (id: string, firstViewMs: number) =>
  api.post<{ success: true }>(`/generate/${encodeURIComponent(id)}/viewed`, { firstViewMs: Math.max(0, Math.round(firstViewMs)) }, { timeout: 10_000 })
    .then(r => r.data);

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
export interface GalleryStudy {
  prompt: string;
  negPrompt: string;
  provider: string;
  model: string;
  mode: string;
  quality: string;
  style: string;
  width: number;
  height: number;
  referenceUrl: string;
  referenceAvailable: boolean;
  referenceShared: boolean;
  retained: boolean;
}

export const getGalleryStudy = (id: string) => api.get<GalleryStudy>(`/gallery/${encodeURIComponent(id)}/study`).then(r => r.data);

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

export interface GalleryFolder {
  ownerId: string | null;
  ownerName: string;
  imageCount: number;
  isMine: boolean;
}

export interface GalleryVideo {
  id: string;
  userId: string;
  prompt: string;
  provider: string;
  model: string;
  width: number;
  height: number;
  numFrames: number;
  frameRate: number;
  videoUrl: string;
  createdAt: string;
  ownerName: string;
  isMine: boolean;
}

export interface GalleryQuery {
  mediaType?: 'image' | 'video';
  ownerId?: string;
  limit?: number;
  search?: string;
  favorite?: boolean;
  mine?: boolean;
  cursor?: string;
  tag?: string;
  model?: string;
  prompt?: string;
  createdFrom?: string;
  createdTo?: string;
  lifecycle?: 'active' | 'discarded';
}

export const getGallery = (params?: GalleryQuery) =>
  api.get<{ items: GalleryImage[]; total: number; nextCursor: string | null }>('/gallery', { params }).then(r => r.data);

export const getGalleryVideos = (params?: GalleryQuery) =>
  api.get<{ items: GalleryVideo[]; total: number; nextCursor: string | null }>('/gallery/videos', { params }).then(r => r.data);

export const getMyAssets = (params?: GalleryQuery) =>
  api.get<{ items: GalleryImage[]; total: number; nextCursor: string | null }>('/gallery/assets', { params }).then(r => r.data);

export const getGalleryFolders = (params?: GalleryQuery) =>
  api.get<{ folders: GalleryFolder[]; total: number }>('/gallery/folders', { params }).then(r => r.data);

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
  mask?: boolean;
  streaming?: boolean;
  structuredOutput?: boolean;
  nativeWebSearch?: boolean;
  maxToolCalls?: number | null;
}
export interface CapabilityVerification {
  status: 'verified' | 'unsupported' | 'unverified';
  verifiedAt: string | null;
  checkedActions: string[];
  protocol: string;
  errorCode: string | null;
}

export interface VideoOutputOption {
  kind: 'grok' | 'agnes';
  sizes: Array<{ label: string; width: number; height: number; aspectRatio: string; resolution?: '480p' | '720p' }>;
}
export interface PublicProvider {
  provider: string;
  label?: string;
  models: string[];
  /** Display names; set for 推荐模型 (logical models) whose ids are routing slugs. */
  modelLabels?: Record<string, string>;
  modelDescriptions?: Record<string, string>;
  videoOptions?: Record<string, VideoOutputOption>;
  capabilities?: Record<string, ModelCapabilities>;
  capabilityVerification?: Record<string, CapabilityVerification>;
  aspectRatios?: Record<string, ImageAspectRatio[]>;
  imageOptions?: Record<string, { resolutions: ImageOutputResolution[]; qualities: ImageQualityToken[] }>;
}

/** Legacy tokens stay available for every non-OpenAI-Images model. */
const LEGACY_QUALITY_TOKENS: ImageQualityToken[] = ['low', 'medium', 'high', 'standard', 'hd'];
/** OpenAI Images native tokens; `xhigh`/`max` exist only on gpt-image-2.5. */
export const GPT_IMAGE_QUALITY_TOKENS: ImageQualityToken[] = ['auto', 'low', 'medium', 'high'];
export const GPT_IMAGE_25_QUALITY_TOKENS: ImageQualityToken[] = [...GPT_IMAGE_QUALITY_TOKENS, 'xhigh', 'max'];

/** Tokens this model family can send at all; mirrors the provider-side enum check. */
export function modelQualityTokens(model: string): ImageQualityToken[] {
  const id = model.trim().toLowerCase();
  if (/^gpt-image-2\.5(?:-|$)/.test(id)) return GPT_IMAGE_25_QUALITY_TOKENS;
  if (/^gpt-image(?:-|$)/.test(id)) return GPT_IMAGE_QUALITY_TOKENS;
  return LEGACY_QUALITY_TOKENS;
}

/** OpenAI Images models follow their own capability table instead of an administrator list. */
export function isOpenAIImageModel(model: string): boolean {
  return /^gpt-image(?:-|$)|^chatgpt-image-latest$/.test(model.trim().toLowerCase());
}

/**
 * Options offered to the user. An empty administrator list means "no restriction"
 * for OpenAI Images models — they fall back to the model capability set — while
 * every other model keeps the historical rule that nothing published means nothing offered.
 */
export function imageQualityOptions(provider: PublicProvider | undefined, model: string): ImageQualityToken[] {
  const published = provider?.imageOptions?.[model]?.qualities ?? [];
  const native = modelQualityTokens(model);
  if (!published.length) return isOpenAIImageModel(model) ? native : [];
  return published.filter(token => native.includes(token));
}

export interface ImageAdvancedParams {
  outputFormat?: ImageOutputFormat;
  outputCompression?: number;
}

/** 只发送输出格式与有效压缩率，忽略历史任务残留的背景和固定种子偏好。 */
export function imageAdvancedChoices(params: ImageAdvancedParams): Pick<GeneratePayload, 'outputFormat' | 'outputCompression'> {
  const format = params.outputFormat && ['png', 'jpeg', 'webp'].includes(params.outputFormat) ? params.outputFormat : undefined;
  const compression = format === 'jpeg' || format === 'webp' ? params.outputCompression : undefined;
  return {
    ...(format ? { outputFormat: format } : {}),
    ...(typeof compression === 'number' && Number.isInteger(compression) && compression >= 0 && compression <= 100 ? { outputCompression: compression } : {}),
  };
}

/**
 * Drop stale task preferences that are no longer enabled for the selected model.
 */
export function imageOutputChoices(
  provider: PublicProvider | undefined,
  model: string,
  params: { outputResolution?: ImageOutputResolution; outputQuality?: ImageQualityToken } & ImageAdvancedParams,
): Pick<GeneratePayload, 'resolution' | 'quality' | 'outputFormat' | 'outputCompression'> {
  const allowed = provider?.imageOptions?.[model];
  const qualities = imageQualityOptions(provider, model);
  return {
    ...(params.outputResolution && allowed?.resolutions.includes(params.outputResolution) ? { resolution: params.outputResolution } : {}),
    ...(params.outputQuality && qualities.includes(params.outputQuality) ? { quality: params.outputQuality } : {}),
    ...imageAdvancedChoices(params),
  };
}

/** Reserved provider id of 推荐模型; the server routes it across channels. */
export const LOGICAL_PROVIDER = 'logical';

export function providerModelLabel(provider: Pick<PublicProvider, 'modelLabels'> | undefined, model: string): string {
  return provider?.modelLabels?.[model] || model;
}

export const getImageModelProviders = () =>
  api.get<PublicProvider[]>('/config/providers/image').then(r => r.data);

export const getVideoModelProviders = () =>
  api.get<PublicProvider[]>('/config/providers/video').then(r => r.data);

export type VideoAcceptanceState = 'not_submitted' | 'submitting' | 'accepted' | 'unknown_acceptance' | 'reconciled' | 'rejected';
export type VideoGenerationMode = 'text' | 'image' | 'keyframes';
type VideoGenerationStatus = 'queued' | 'in_progress' | 'completed' | 'failed';

export interface VideoGeneration {
  /** Media availability is independent of the generation/billing result. */
  mediaState?: import('../lib/videoMedia').VideoMediaState;
  reviewRequired?: boolean;
  archiveNextAttemptAt?: string | null;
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
  requestKey?: string;
  acceptanceState?: VideoAcceptanceState;
}

export interface CreateVideoGenerationPayload {
  requestKey?: string;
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
  api.get('/config/site', { timeout: 10_000 }).then(r => r.data as Record<string, string>);

export interface AdminProvider extends PublicProvider {
  apiKey: string;
  apiKeyConfigured: boolean;
  apiKeyHint: string;
  isActive: boolean;
  baseUrl?: string;
  apiProtocol?: CustomApiProtocol;
  proxyUrl?: string;
  proxyConfigured?: boolean;
  displayName: string;
  kind: 'built-in' | 'custom';
  imagePresets?: Record<string, ImageModelPreset>;
}

export type LanguageApiProtocol = 'openai-completions' | 'openai-messages' | 'openai-responses' | 'anthropic-messages' | 'google-gemini';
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
  keyName: string;
  model: string;
  suggestedGroup: Sub2ApiModelGroup;
}

export interface Sub2ApiSyncConfig {
  baseUrl: string;
  adminKey: string;
  adminKeyConfigured: boolean;
  userId: number;
  models: string[];
  catalog: Sub2ApiCatalogItem[];
}

export interface Sub2ApiSyncResult {
  success: true;
  models: string[];
  catalog: Sub2ApiCatalogItem[];
  activeKeyCount: number;
  failedKeyCount: number;
  warnings: string[];
}

export const getSub2ApiSyncConfig = () =>
  api.get<Sub2ApiSyncConfig>('/config/admin/sub2api').then(r => r.data);

export const syncSub2ApiModels = (data: { baseUrl: string; apiKey: string; userId: number }) =>
  api.post<Sub2ApiSyncResult>('/config/admin/sub2api/sync', data).then(r => r.data);

export interface ImportSub2ApiModelPayload {
  bindingId: string;
  maskEditing?: boolean;
  group: Sub2ApiModelGroup;
  apiProtocol: LanguageApiProtocol | 'openai-images' | 'openai-chat' | 'agnes-video' | 'grok-video';
  textToImage?: boolean;
  imageToImage?: boolean;
  strength?: boolean;
  textToVideo?: boolean;
  imageToVideo?: boolean;
  keyframes?: boolean;
}

export const importSub2ApiModel = (data: ImportSub2ApiModelPayload) =>
  api.post<{ success: true; group: Sub2ApiModelGroup; model: string; provider: string }>(
    '/config/admin/sub2api/import', data,
  ).then(r => r.data);

export interface CustomProviderPayload {
  displayName: string;
  apiKey: string;
  clearApiKey?: boolean;
  isActive: boolean;
  models: string[];
  capabilities: Record<string, ModelCapabilities>;
  capabilityVerification?: Record<string, CapabilityVerification>;
  imagePresets?: Record<string, ImageModelPreset>;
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

export const verifyProviderWebSearch = (provider: string, model: string) =>
  api.post<{ success: true; model: string; verification: CapabilityVerification }>(
    `/config/admin/custom/${encodeURIComponent(provider)}/verify-web-search`, { model }, { timeout: 100_000 }).then(r => r.data);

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
  todayImages?: number;
  range?: StatsRange;
  rangeSummary?: { total: number; imageSuccess: number; kept: number; failed: number; pending: number; keepRate: number };
  keepRate?: KeepRateStats;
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

export type ImageExecution = 'server';

interface AccountUsageItem {
  id: string;
  username: string;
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
  range?: StatsRange;
}

export const getAccountUsage = (params?: { page?: number; limit?: number; search?: string; start?: string; end?: string }) =>
  api.get<AccountUsagePage>('/admin/users/usage', { params }).then(r => r.data);

export interface ManagedUser {
  id: string;
  username: string;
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

export const getPaidImageReviews = () => api.get<{items:Array<{id:string;model:string;requestId:string|null}>;enabled:boolean}>('/admin/paid-image-reviews').then(r=>r.data);
export const resolvePaidImageReview = (id:string,data:{decision:'confirmed_no_charge'|'confirmed_charged_unrecoverable';evidence:string}) => api.post(`/admin/paid-image-reviews/${id}/resolve`,data).then(r=>r.data);

export const getPendingAccountCleanups = () => api.get<{items:Array<{id:string;username:string;message:string;retryable:boolean}>;hasMore:boolean}>('/admin/account-cleanups').then(r=>r.data);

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
  productUnderstanding?: { enabled: boolean; available: boolean };
}
export const getPromptOptions = () =>
  api.get<PromptDropdownOptions>('/prompt/options', { timeout: 5_000 }).then(r => r.data);

// 商品需求识别：一张商品图 + 文字需求 → 结构化理解 + 可直接生图的提示词
export interface ProductUnderstandingOptions {
  productImage: string;
  requirement: string;
  scene?: string;
  category?: string;
  style?: string;
}
export interface ProductUnderstandingResult {
  understanding: {
    productName: string;
    category: string;
    materials: string[];
    colors: string[];
    sellingPoints: string[];
    targetAudience: string;
    scene: string;
    mustKeep: string[];
  };
  prompt: string;
  negativePrompt: string;
}
export const understandProductRequest = (data: ProductUnderstandingOptions) =>
  api.post<ProductUnderstandingResult>('/prompt/product-understanding', data, { timeout: 70_000 }).then(r => r.data);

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
  | 'amazon' | 'shopify' | 'ebay' | 'etsy' | 'tiktok' | 'shopee'
  | 'temu' | 'shein' | 'aliexpress' | 'walmart' | 'lazada';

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
  webSearch?: boolean;
}

export interface ProductSuitePromptItem {
  imageType: 'main' | 'sub';
  scene: string;
  goal: string;
  prompt: string;
  negativePrompt: string;
  size: '1024x1024' | '1792x1024' | '1024x1792';
  aspectRatio?: ImageAspectRatio;
  conversionDriver?: 'visual' | 'pain' | 'emotion';
  onImageHeadline?: string;
  supportLabels?: string[];
  styleLock?: string;
}

export interface TrendSearchHit {
  title: string;
  url: string;
  snippet: string;
  imageUrl?: string;
}

export interface TrendReferenceImage {
  url: string;
  title: string;
  sourceUrl: string;
}

export interface TrendStyle {
  id: string;
  name: string;
  cues: string;
  avoid: string;
  sourceTitles: string[];
}

export interface TrendBrief {
  platform: string;
  category: string;
  queriedAt: string;
  query: string;
  skipped?: boolean;
  reason?: string;
  styles: TrendStyle[];
  hits: TrendSearchHit[];
  images: TrendReferenceImage[];
}

export interface ProductSuitePromptResult {
  platform: string;
  prompts: ProductSuitePromptItem[];
  trendBrief?: TrendBrief;
  categoryBoard?: string;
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

// ─── Agent Skill 库 ───────────────────────────────────────────────────────────
export type SkillWorkspace = 'agent' | 'workspace' | 'canvas' | 'video' | 'suite';
export const SKILL_WORKSPACE_LABELS: Record<SkillWorkspace, string> = {
  agent: '创作 Agent', workspace: '对话生图', canvas: '画布', video: 'AI 视频', suite: '电商套图',
};

export interface SkillDefaultConfig {
  ratio?: ImageAspectRatio;
  quality?: 'low' | 'medium' | 'high' | 'standard' | 'hd';
  count?: number;
}

export interface AgentSkillSummary {
  id: string;
  name: string;
  description: string;
  keywords: string[];
  workspaces: SkillWorkspace[];
  action: 'generate' | 'edit';
  requiresReference: boolean;
  defaultConfig: SkillDefaultConfig;
  promptSuffix: string;
}

export interface AgentSkill extends AgentSkillSummary {
  plannerSummary: string;
  instructions: string;
  enabled: boolean;
  analysisFocus: string[];
  taskPlan: string[];
  qualityRules: string[];
  source: 'builtin' | 'custom' | 'json' | 'github';
  sourceUrl: string;
  sourceRepository: string;
  sourcePath: string;
  sourceCommit: string;
  sourceContentHash: string;
  license: string;
  sortOrder: number;
  updatedAt?: string;
}

export interface AdminSkillsView {
  skills: AgentSkill[];
  builtinIds: string[];
  workspaces: SkillWorkspace[];
  imported?: number;
}

export interface SkillImportPreview {
  repository: string;
  ref: string;
  candidates: Array<{ path: string; name: string }>;
  draft?: AgentSkill;
  refined?: boolean;
  refineError?: string;
}

export const getAgentSkills = (workspace: SkillWorkspace = 'workspace') =>
  api.get<{ skills: AgentSkillSummary[] }>('/skills', { params: { workspace } }).then(r => r.data.skills);

export const getAdminSkills = () =>
  api.get<AdminSkillsView>('/admin/skills').then(r => r.data);

export const createAdminSkill = (skill: Partial<AgentSkill>) =>
  api.post<AdminSkillsView>('/admin/skills', skill).then(r => r.data);

export const updateAdminSkill = (id: string, skill: Partial<AgentSkill>) =>
  api.put<AdminSkillsView>(`/admin/skills/${encodeURIComponent(id)}`, skill).then(r => r.data);

export const setAdminSkillEnabled = (id: string, enabled: boolean) =>
  api.patch<AdminSkillsView>(`/admin/skills/${encodeURIComponent(id)}`, { enabled }).then(r => r.data);

export const deleteAdminSkill = (id: string) =>
  api.delete<AdminSkillsView>(`/admin/skills/${encodeURIComponent(id)}`).then(r => r.data);

export const resetAdminSkill = (id: string) =>
  api.post<AdminSkillsView>(`/admin/skills/${encodeURIComponent(id)}/reset`).then(r => r.data);

export const reorderAdminSkills = (ids: string[]) =>
  api.put<AdminSkillsView>('/admin/skills/order', { ids }).then(r => r.data);

export const downloadAdminSkills = (id?: string) =>
  api.get<Blob>(id
    ? `/admin/skills/${encodeURIComponent(id)}/download`
    : '/admin/skills/download', { responseType: 'blob' }).then(r => r.data);

export const importAdminSkillsFile = (content: unknown) =>
  api.post<AdminSkillsView>('/admin/skills/import', Array.isArray(content) ? { skills: content } : content, { timeout: 60_000 }).then(r => r.data);

export const importAdminSkillFromUrl = (url: string) =>
  api.post<AdminSkillsView>('/admin/skills/import-url', { url }, { timeout: 60_000 }).then(r => r.data);

export const previewGitHubSkill = (data: { url: string; path?: string; refine?: boolean }) =>
  api.post<SkillImportPreview>('/admin/skills/github/preview', data, { timeout: 180_000 }).then(r => r.data);

export const generateProductSuitePromptsWithMultimodal = (data: ProductSuitePromptOptions & { skillId?: string }) =>
  api.post<ProductSuitePromptResult>('/prompt/product-suite', data, { timeout: 120_000 }).then(r => r.data);

export const getPublicProductSuitePresets = () =>
  api.get<ProductSuitePreset[]>('/prompt/product-suite/presets').then(r => r.data);

export const getPublicProductCategoryPresets = () =>
  api.get<ProductCategoryPreset[]>('/prompt/product-suite/category-presets').then(r => r.data);

// 共享 axios 实例：Agent 等增量模块复用它，不再各自 create（token 与错误处理只有一处）。
// 注意：不要在这里 re-export 使用本实例的模块，否则会形成循环依赖。
export { api as apiClient };

