import { ProviderCredentials } from './aiProviders/types';
import { outboundFetch } from './aiProviders/proxyFetch';
import {
  CreateVideoOptions,
  normalizeVideoStatus,
  RemoteVideoTask,
  VideoStatus,
} from './agnesVideo';
import { VideoProviderError, videoProviderResponseError } from './videoProviderError';

export const GROK_ASPECT_RATIOS = [
  '16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9', '5:2',
] as const;

export type GrokAspectRatio = (typeof GROK_ASPECT_RATIOS)[number];
export type GrokResolution = '480p' | '720p' | '1080p';

function normalizeApiBase(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (!cleanPath) {
    parsed.pathname = '/v1';
    return parsed.toString().replace(/\/+$/, '');
  }
  return trimmed;
}

function endpoint(baseUrl: string | null | undefined, path: string): URL {
  const trimmed = baseUrl?.trim();
  if (!trimmed) {
    throw new VideoProviderError('A Base URL is required for Grok video generation', { statusCode: 400, retryable: false });
  }
  try {
    const normalized = normalizeApiBase(trimmed);
    return new URL(`${normalized}/${path.replace(/^\/+/, '')}`);
  } catch {
    throw new VideoProviderError('Invalid Base URL for Grok video generation', { statusCode: 400, retryable: false });
  }
}

export function resolveGrokVideoAssetUrl(assetUrl: string, baseUrl?: string | null): string {
  const trimmed = assetUrl.trim();
  if (!trimmed) return '';
  let resolved: URL;
  try {
    resolved = new URL(trimmed);
  } catch {
    if (!baseUrl?.trim()) return trimmed;
    try {
      const normalized = normalizeApiBase(baseUrl);
      resolved = new URL(trimmed, `${normalized}/`);
    } catch {
      return trimmed;
    }
  }
  if (!['http:', 'https:'].includes(resolved.protocol) || resolved.username || resolved.password) {
    return trimmed;
  }
  if (!baseUrl?.trim()) return resolved.toString();
  try {
    const provider = new URL(baseUrl);
    if (['localhost', '127.0.0.1', '[::1]'].includes(resolved.hostname)) {
      resolved.protocol = provider.protocol;
      resolved.hostname = provider.hostname;
      resolved.port = provider.port;
    }
  } catch {
    return resolved.toString();
  }
  return resolved.toString();
}

async function requestJson(url: URL, init: RequestInit, proxyUrl?: string | null): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await outboundFetch(url, { ...init, signal: controller.signal }, proxyUrl);
    const text = await response.text();
    if (!response.ok) {
      throw videoProviderResponseError('Grok video provider', response, text);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new VideoProviderError('Grok video provider returned an invalid JSON response', { retryable: false });
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new VideoProviderError('Grok video provider request timed out after 120 seconds', { retryable: true });
    }
    if (!(error instanceof VideoProviderError)) {
      throw new VideoProviderError(
        error instanceof Error ? error.message : 'Grok video provider request failed',
        { retryable: true, cause: error },
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function firstRecord(...values: unknown[]): Record<string, unknown> {
  for (const value of values) {
    if (Array.isArray(value)) {
      const entry = value.find(candidate => Object.keys(asRecord(candidate)).length > 0);
      if (entry) return asRecord(entry);
    }
    const record = asRecord(value);
    if (Object.keys(record).length > 0) return record;
  }
  return {};
}

function textValue(...values: unknown[]): string {
  const value = values.find(candidate => typeof candidate === 'string' && candidate.trim());
  return typeof value === 'string' ? value.trim() : '';
}

function identifierValue(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function errorValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  const error = asRecord(value);
  return textValue(error.message, error.detail, error.error);
}

function progressValue(value: unknown, status: VideoStatus): number {
  const parsed = typeof value === 'string'
    ? Number.parseFloat(value.replace('%', ''))
    : typeof value === 'number' ? value : Number.NaN;
  if (status === 'completed') return 100;
  if (!Number.isFinite(parsed)) return status === 'in_progress' ? 1 : 0;
  const normalized = parsed > 0 && parsed < 1 ? parsed * 100 : parsed;
  return Math.max(0, Math.min(100, Math.round(normalized)));
}

export function isGrokVideoModel(model: string): boolean {
  return /grok[-_.]?imagine[-_.]?video/i.test(model || '');
}

export function isGrokVideoEditModel(model: string): boolean {
  return /^grok[-_.]?imagine[-_.]?video$/i.test((model || '').trim());
}

export function supports1080pVideoModel(model: string): boolean {
  const normalized = (model || '').trim().toLowerCase();
  if (/^grok[-_.]?imagine[-_.]?video$/.test(normalized)) return false;
  if (/grok[-_.]?imagine[-_.]?video[-_.]?1\.5/.test(normalized)) return true;
  if (/1080/.test(normalized) || /^wan-3\.0$/.test(normalized)) return true;
  if (/seedance-2\.[05]-480p|seedance-2\.[05]-720p/.test(normalized)) return false;
  return true;
}

export function maxDurationForVideoModel(model: string): number {
  const normalized = (model || '').trim().toLowerCase();
  if (/30s/.test(normalized)) return 30;
  if (isGrokVideoModel(normalized)) return 15;
  if (/seedance-2\.5/.test(normalized)) return 15;
  if (/seedance-2\.0/.test(normalized)) return 12;
  return 15;
}

export function grokVideoAspectRatio(width: number, height: number, explicit?: string): GrokAspectRatio {
  if (explicit && (GROK_ASPECT_RATIOS as readonly string[]).includes(explicit.trim())) {
    return explicit.trim() as GrokAspectRatio;
  }
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const target = safeW / safeH;
  let best: GrokAspectRatio = '16:9';
  let bestDist = Infinity;
  for (const ratio of GROK_ASPECT_RATIOS) {
    const [rw, rh] = ratio.split(':').map(Number);
    const dist = Math.abs(Math.log(target) - Math.log(rw / rh));
    if (dist < bestDist) {
      bestDist = dist;
      best = ratio;
    }
  }
  return best;
}

export function grokVideoResolution(
  width: number,
  height: number,
  options?: { model?: string; mode?: string; explicit?: string },
): GrokResolution {
  const explicit = options?.explicit?.trim().toLowerCase();
  const shortEdge = Math.min(width, height);
  const longEdge = Math.max(width, height);
  let tier: GrokResolution;
  if (explicit === '480p' || explicit === '720p' || explicit === '1080p') {
    tier = explicit;
  } else if (explicit === '360p') {
    tier = '480p';
  } else if (shortEdge >= 900) {
    tier = '1080p';
  } else if (shortEdge >= 720 || (shortEdge >= 600 && longEdge >= 768)) {
    tier = '720p';
  } else {
    tier = '480p';
  }
  if (tier === '1080p') {
    if (options?.mode === 'reference') return '720p';
    if (options?.model && !supports1080pVideoModel(options.model)) return '720p';
  }
  return tier;
}

function durationSeconds(options: CreateVideoOptions): number {
  const maxDur = maxDurationForVideoModel(options.model);
  const raw = typeof options.duration === 'number' && Number.isFinite(options.duration)
    ? Math.round(options.duration)
    : Math.round((options.numFrames - 1) / Math.max(1, options.frameRate));
  return Math.max(1, Math.min(maxDur, raw));
}

export function createGrokVideoEditPayload(options: CreateVideoOptions): Record<string, unknown> {
  if (!isGrokVideoEditModel(options.model)) {
    throw new VideoProviderError('视频编辑模式仅支持 grok-imagine-video 模型', { statusCode: 400, retryable: false });
  }
  const videoUrl = (options.sourceVideoUrl || options.sourceImageUrl || '').trim();
  if (!videoUrl) {
    throw new VideoProviderError('视频编辑模式需要提供源视频 URL', { statusCode: 400, retryable: false });
  }
  const prompt = options.negativePrompt
    ? `${options.prompt}\nAvoid these elements: ${options.negativePrompt}`
    : options.prompt;
  return {
    model: options.model,
    prompt,
    video: { url: videoUrl },
  };
}

export function createGrokVideoExtendPayload(options: CreateVideoOptions): Record<string, unknown> {
  if (!isGrokVideoEditModel(options.model)) {
    throw new VideoProviderError('Grok 视频续写模式仅支持 grok-imagine-video 模型', { statusCode: 400, retryable: false });
  }
  const videoUrl = (options.sourceVideoUrl || options.sourceImageUrl || '').trim();
  if (!videoUrl) {
    throw new VideoProviderError('视频续写模式需要提供源视频 URL', { statusCode: 400, retryable: false });
  }
  const prompt = options.negativePrompt
    ? `${options.prompt}\nAvoid these elements: ${options.negativePrompt}`
    : options.prompt;
  const rawDuration = typeof options.duration === 'number' && Number.isFinite(options.duration)
    ? Math.round(options.duration)
    : 5;
  return {
    model: options.model,
    prompt,
    video: { url: videoUrl },
    duration: Math.max(2, Math.min(10, rawDuration)),
  };
}

export function createGrokVideoPayload(options: CreateVideoOptions): Record<string, unknown> {
  if (options.mode === 'keyframes') {
    throw new VideoProviderError('The Grok video protocol does not support keyframe generation', { statusCode: 400, retryable: false });
  }
  if (options.mode === 'edit') {
    return createGrokVideoEditPayload(options);
  }
  if (options.mode === 'extend') {
    return createGrokVideoExtendPayload(options);
  }
  const prompt = options.negativePrompt
    ? `${options.prompt}\nAvoid these elements: ${options.negativePrompt}`
    : options.prompt;
  const payload: Record<string, unknown> = {
    model: options.model,
    duration: durationSeconds(options),
    aspect_ratio: grokVideoAspectRatio(options.width, options.height, options.aspectRatio),
    resolution: grokVideoResolution(options.width, options.height, {
      model: options.model,
      mode: options.mode,
      explicit: options.resolution,
    }),
  };
  if (prompt) {
    payload.prompt = prompt;
  }
  if (typeof options.generateAudio === 'boolean') {
    payload.generate_audio = options.generateAudio;
  }
  if (options.mode === 'image' && options.sourceImageUrl) {
    payload.image = { url: options.sourceImageUrl };
  } else if (options.mode === 'first_last') {
    const urls = (options.keyframeUrls || []).map(u => u.trim()).filter(Boolean);
    if (urls.length < 2) {
      throw new VideoProviderError('首尾帧模式需要提供首帧和尾帧两张图片', { statusCode: 400, retryable: false });
    }
    payload.image = { url: urls[0] };
    payload.last_frame = { url: urls[1] };
  } else if (options.mode === 'reference') {
    const urls = (options.keyframeUrls || []).map(u => u.trim()).filter(Boolean);
    if (urls.length === 0) {
      throw new VideoProviderError('多图参考模式至少需要一张参考图片', { statusCode: 400, retryable: false });
    }
    const maxRefs = /1\.5/.test(options.model || '') ? 14 : 4;
    payload.reference_images = urls.slice(0, maxRefs).map(url => ({ url }));
  }
  return payload;
}

function grokVideoContentPath(taskId: string): string {
  return `videos/${encodeURIComponent(taskId)}/content`;
}

export function withResolvedGrokVideoUrl(task: RemoteVideoTask, baseUrl?: string | null): RemoteVideoTask {
  const requestId = task.taskId || task.videoId;
  const asset = task.videoUrl || (task.status === 'completed' && requestId ? grokVideoContentPath(requestId) : '');
  return {
    ...task,
    videoUrl: resolveGrokVideoAssetUrl(asset, baseUrl),
  };
}

export function parseGrokVideoTask(payload: unknown): RemoteVideoTask {
  const root = asRecord(payload);
  const task = firstRecord(root.data, root.result, root.response, root);
  const output = firstRecord(task.output, task.result, root.output);
  const video = firstRecord(task.video, task.videos, output.video, output.videos, root.video, root.videos);
  const rawVideo = typeof task.video === 'string' ? task.video : undefined;

  const taskId = identifierValue(
    task.request_id, task.requestId,
    task.task_id, task.taskId,
    task.job_id, task.jobId,
    task.generation_id, task.generationId,
    task.id,
    root.request_id, root.requestId,
  );
  const videoId = identifierValue(task.video_id, task.videoId, video.id, root.video_id, root.videoId);

  if (video.respect_moderation === false) {
    return {
      taskId,
      videoId,
      status: 'failed',
      progress: 0,
      videoUrl: '',
      error: '生成的视频被内容安全审核拦截，请调整提示词后重试',
    };
  }

  const videoUrl = textValue(
    video.url, video.video_url, video.videoUrl, video.download_url, video.downloadUrl, video.content, video.content_url,
    output.url, output.video_url, output.videoUrl, output.content,
    task.video_url, task.videoUrl, task.download_url, task.downloadUrl, task.content, task.content_url,
    rawVideo, task.url, root.url, root.video_url,
  );
  const rawStatus = task.status ?? task.state ?? root.status ?? root.state;
  const normalizedStatus = videoUrl && rawStatus === undefined ? 'completed' : normalizeVideoStatus(rawStatus);
  const rawProgress = task.progress ?? task.percentage ?? output.progress;
  const parsedProgress = progressValue(rawProgress, normalizedStatus);
  const status: VideoStatus = normalizedStatus === 'queued' && parsedProgress > 0 ? 'in_progress' : normalizedStatus;

  return {
    taskId,
    videoId,
    status,
    progress: parsedProgress,
    videoUrl,
    error: textValue(errorValue(task.error), errorValue(output.error), errorValue(root.error), task.message),
  };
}

export class GrokVideoProvider {
  async create(options: CreateVideoOptions, credentials: ProviderCredentials): Promise<RemoteVideoTask> {
    const path = options.mode === 'edit'
      ? 'videos/edits'
      : options.mode === 'extend'
        ? 'videos/extensions'
        : 'videos/generations';
    const bodyPayload = createGrokVideoPayload(options);
    const payload = await requestJson(endpoint(credentials.baseUrl, path), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
    }, credentials.proxyUrl);
    const task = parseGrokVideoTask(payload);
    if (!task.taskId && !task.videoId) {
      throw new VideoProviderError('Grok video provider returned no request identifier', { retryable: false });
    }
    return withResolvedGrokVideoUrl(task, credentials.baseUrl);
  }

  async status(ids: { taskId?: string; videoId?: string }, credentials: ProviderCredentials): Promise<RemoteVideoTask> {
    const requestId = ids.taskId || ids.videoId;
    if (!requestId) throw new Error('Grok video task has no remote request identifier');
    const headers = { Authorization: `Bearer ${credentials.apiKey}`, Accept: 'application/json' };
    const paths = [
      `videos/${encodeURIComponent(requestId)}`,
      `videos/generations/${encodeURIComponent(requestId)}`,
    ];
    let lastError: unknown;
    for (const path of paths) {
      try {
        const payload = await requestJson(endpoint(credentials.baseUrl, path), { headers }, credentials.proxyUrl);
        const task = parseGrokVideoTask(payload);
        return withResolvedGrokVideoUrl({ ...task, taskId: task.taskId || requestId }, credentials.baseUrl);
      } catch (error) {
        if (!(error instanceof VideoProviderError) || ![404, 405].includes(error.statusCode || 0)) {
          throw error;
        }
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new VideoProviderError('Grok video provider returned no status for this request', { retryable: false });
  }
}
