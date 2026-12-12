import { apiClient as api } from '../../core/http/client';
import { IMAGE_ASPECT_RATIOS, isCustomImageAspectRatio, type GeneratePayload } from './contracts';
export * from './contracts';

const GENERATION_SIZES = new Set([
  '256x256', '512x512',
  // 1K & legacy defaults + ChatGPT2API 1K presets
  '1024x1024', '912x1136', '1024x1280', '768x1024', '1024x1365', '1024x1536', '864x1536', '1088x1920', '1008x1792', '1024x1792',
  '1024x768', '1365x1024', '1536x1024', '1536x864', '1920x1088', '1792x1008', '1792x1024',
  // 2K presets + ChatGPT2API 2K presets
  '2048x2048', '1824x2288', '1536x2048', '1360x2048', '1152x2048', '1440x2560', '2048x1536', '2048x1360', '2048x1152', '2560x1440',
  // 4K presets
  '2880x2880', '2576x3216', '2480x3312', '2336x3520', '2160x3840', '3312x2480', '3520x2336', '3840x2160', '4096x4096',
]);

function normalizedGeneratePayload(data: GeneratePayload): GeneratePayload {
  const prompt = data.prompt.trim();
  const negPrompt = data.negPrompt?.trim() || '';
  const provider = data.provider.trim().toLowerCase();
  const model = data.model.trim();
  if (!prompt) throw new Error('Prompt is required');
  if (prompt.length > 32_000) throw new Error('Prompt must contain at most 32000 characters');
  if (negPrompt.length > 2_000) throw new Error('Negative prompt must contain at most 2000 characters');
  if (!provider) throw new Error('Image provider is required');
  if (!model) throw new Error('Image model is required');
  if (model.length > 128) throw new Error('Image model name must contain at most 128 characters');

  const width = Number.isInteger(data.width) ? data.width! : 1024;
  const height = Number.isInteger(data.height) ? data.height! : 1024;
  const ratioMode = data.aspectRatio !== undefined || data.customAspectRatio !== undefined
    || (data.resolution !== undefined && data.width === undefined && data.height === undefined);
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
  if (data.outputFormat !== undefined && !['png', 'jpeg', 'webp', 'gif'].includes(data.outputFormat)) throw new Error('输出格式只能是 png、jpeg、webp 或 gif');
  if (data.outputCompression !== undefined && (!Number.isInteger(data.outputCompression) || data.outputCompression < 0 || data.outputCompression > 100)) {
    throw new Error('压缩率必须是 0 到 100 之间的整数');
  }
  if (data.frameCount !== undefined) {
    if (data.outputFormat !== 'gif') throw new Error('帧数仅在 GIF 输出格式下生效');
    if (!Number.isInteger(data.frameCount) || data.frameCount < 1 || data.frameCount > 120) {
      throw new Error('帧数必须是 1 到 120 之间的整数');
    }
  }
  if (data.frameDurationMs !== undefined) {
    if (data.outputFormat !== 'gif') throw new Error('帧间隔仅在 GIF 输出格式下生效');
    if (!Number.isInteger(data.frameDurationMs) || data.frameDurationMs < 10 || data.frameDurationMs > 10_000) {
      throw new Error('帧间隔必须是 10 到 10000 之间的整数');
    }
  }
  if (data.background !== undefined && !['auto', 'opaque', 'transparent'].includes(data.background)) {
    throw new Error('背景模式只能是 auto、opaque 或 transparent');
  }
  if (data.background === 'transparent' && data.outputFormat === 'jpeg') {
    throw new Error('透明背景仅支持 PNG 或 WebP 输出格式，不支持 JPEG');
  }
  if (data.inputFidelity !== undefined && !['low', 'high'].includes(data.inputFidelity)) {
    throw new Error('参考保真度只能是 low 或 high');
  }
  if (data.moderation !== undefined && !['auto', 'low'].includes(data.moderation)) {
    throw new Error('审核档位只能是 auto 或 low');
  }
  if (data.seed !== undefined && (!Number.isInteger(data.seed) || data.seed < 0 || data.seed > 2_147_483_647)) {
    throw new Error('种子必须是 0 到 2147483647 之间的整数');
  }

  const sourceImages = Array.isArray(data.sourceImages)
    ? data.sourceImages
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      .map(item => item.replace(/^data:image\/jpg;/i, 'data:image/jpeg;'))
    : undefined;
  if (sourceImages) {
    for (const item of sourceImages) {
      if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(item)) {
        throw new Error('Product image must be PNG, JPEG, WebP, or GIF');
      }
    }
  }
  const sourceImage = (data.sourceImage?.replace(/^data:image\/jpg;/i, 'data:image/jpeg;')) || sourceImages?.[0];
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
    ...(data.outputFormat !== 'gif' && Number.isInteger(data.outputCompression) ? { outputCompression: data.outputCompression } : {}),
    ...(data.outputFormat === 'gif' && Number.isInteger(data.frameCount) ? { frameCount: data.frameCount } : {}),
    ...(data.outputFormat === 'gif' && Number.isInteger(data.frameDurationMs) ? { frameDurationMs: data.frameDurationMs } : {}),
    ...(data.background ? { background: data.background } : {}),
    ...(data.inputFidelity ? { inputFidelity: data.inputFidelity } : {}),
    ...(data.moderation ? { moderation: data.moderation } : {}),
    ...(data.resolution ? { resolution: data.resolution } : {}),
    ...(ratioMode && data.quality !== undefined ? { quality: data.quality } : {}),
    ...(data.keepMaster === true && data.outputFormat !== 'gif' ? { keepMaster: true } : {}),
    ...(data.limitFileSize === true ? { limitFileSize: true } : {}),
    ...(data.referenceIds?.length ? { referenceIds:data.referenceIds } : {}),
    ...(sourceImage ? { sourceImage } : {}),
    ...(sourceImages && sourceImages.length > 0 ? { sourceImages } : {}),
    ...(mask ? { mask, ...(data.maskMode ? { maskMode: data.maskMode } : {}) } : {}),
    ...(data.idempotencyKey?.trim() ? { idempotencyKey: data.idempotencyKey.trim() } : {}),
    ...(data.action ? { action: data.action } : {}),
  };
}

export const generate = (data: GeneratePayload) =>
  api.post<{ id: string; imageUrl: string; duration: number; pending: boolean; status?: 'pending' | 'running' | 'completed' | 'failed'; execution?: 'server' }>(
    '/generate', normalizedGeneratePayload(data), { timeout: 30_000 },
  ).then(r => r.data);

/** 轮询生成状态，直到 completed/failed 或超时 */
export interface GenerateStatus {
  id: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  execution?: 'server';
  imageUrl: string | null;
  error: string | null;
  duration: number;
  errorType?: string | null;
  failureCode?: string | null;
  failureScope?: string | null;
  publicError?: string | null;
  statusCode?: number | null;
  retryable?: boolean;
  width?: number | null;
  height?: number | null;
  requestedWidth?: number | null;
  requestedHeight?: number | null;
  originalWidth?: number | null;
  originalHeight?: number | null;
  masterAvailable?: boolean;
  upscaled?: boolean;
  cropped?: boolean;
  padded?: boolean;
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

export const uploadWorkspaceReference = (image: string) => api.post<{id:string}>('/generate/references', { image }, { timeout:30_000 }).then(r=>r.data);
