import { CreateVideoOptions, RemoteVideoTask, VideoStatus } from './agnesVideo';

interface ProviderCredentials {
  apiKey: string;
  baseUrl: string;
  proxyUrl?: string | null;
}
import { VideoProviderError, videoProviderResponseError } from './videoProviderError';
import { outboundFetch } from './aiProviders/proxyFetch';

const REQUEST_TIMEOUT_MS = 60_000;
const SUPPORTED_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9', '5:2'] as const;

function normalizeApiV1BaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed);
    if (!parsed.pathname || parsed.pathname === '/') {
      return `${trimmed}/v1`;
    }
  } catch {
    // keep raw trimmed value
  }
  return trimmed;
}

function endpoint(baseUrl: string, path: string): string {
  return `${normalizeApiV1BaseUrl(baseUrl)}/${path.replace(/^\/+/, '')}`;
}

function aspectRatioForSize(width: number, height: number): string {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const target = safeW / safeH;
  let best: string = '16:9';
  let bestDist = Infinity;
  for (const ratio of SUPPORTED_RATIOS) {
    const [rw, rh] = ratio.split(':').map(Number);
    const dist = Math.abs(Math.log(target) - Math.log(rw / rh));
    if (dist < bestDist) {
      bestDist = dist;
      best = ratio;
    }
  }
  return best;
}

function openAIVideoMaxDuration(model: string): number {
  const normalized = model.trim().toLowerCase();
  if (/30s/.test(normalized)) return 30;
  if (/seedance-2\.5/.test(normalized)) return 15;
  if (/seedance-2\.0/.test(normalized)) return 12;
  if (/wan-3\.0/.test(normalized)) return 15;
  return 15;
}

function openAIVideoDuration(options: CreateVideoOptions): number {
  const maxSec = openAIVideoMaxDuration(options.model);
  if (typeof options.duration === 'number' && Number.isFinite(options.duration)) {
    return Math.min(maxSec, Math.max(1, Math.round(options.duration)));
  }
  const fps = options.frameRate > 0 ? options.frameRate : 24;
  const seconds = Math.round((options.numFrames - 1) / fps);
  return Math.min(maxSec, Math.max(1, seconds));
}

export function openAIVideoResolution(options: CreateVideoOptions): '480p' | '720p' | '1080p' {
  const normalized = options.model.trim().toLowerCase();
  const explicitRaw = options.resolution?.trim().toLowerCase();
  const explicit: '480p' | '720p' | '1080p' | undefined = explicitRaw === '480p' || explicitRaw === '720p' || explicitRaw === '1080p'
    ? explicitRaw
    : explicitRaw === '360p'
      ? '480p'
      : undefined;
  const shortEdge = Math.min(options.width, options.height);
  const longEdge = Math.max(options.width, options.height);
  const inferred: '480p' | '720p' | '1080p' = explicit
    || (shortEdge >= 900
      ? '1080p'
      : shortEdge >= 720 || (shortEdge >= 600 && longEdge >= 768)
        ? '720p'
        : '480p');
  if (options.mode === 'reference' && inferred === '1080p') return '720p';
  if (/480p/.test(normalized)) return '480p';
  if (/720p/.test(normalized) && inferred === '1080p') return '720p';
  return inferred;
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
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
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
  const record = asRecord(value);
  return textValue(record.message, record.error, record.detail);
}

function normalizeStatus(value: unknown): VideoStatus {
  const status = String(value || '').trim().toLowerCase();
  if (['completed', 'complete', 'done', 'succeeded', 'success', 'finished'].includes(status)) return 'completed';
  if (['failed', 'error', 'cancelled', 'canceled', 'expired', 'rejected'].includes(status)) return 'failed';
  if (['in_progress', 'processing', 'running', 'generating', 'rendering'].includes(status)) return 'in_progress';
  return 'queued';
}

function progressValue(value: unknown, status: VideoStatus): number {
  if (status === 'completed') return 100;
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(parsed)) return 0;
  const percent = parsed > 0 && parsed < 1 ? Math.round(parsed * 100) : Math.round(parsed);
  return Math.min(99, Math.max(0, percent));
}

export function parseOpenAIVideoTask(payload: unknown): RemoteVideoTask {
  const root = asRecord(payload);
  const task = firstRecord(root.data, root.result, root.response, root);
  const output = firstRecord(task.output, task.result, root.output);
  const video = firstRecord(task.video, task.videos, output.video, output.videos, root.video, root.videos);
  const rawVideo = typeof task.video === 'string'
    ? task.video
    : typeof root.video === 'string'
      ? root.video
      : undefined;
  const taskId = identifierValue(task.request_id, task.requestId, task.task_id, task.taskId, task.id, root.request_id, root.requestId, root.id);
  const videoId = identifierValue(task.video_id, task.videoId, video.id, root.video_id, root.videoId);
  if (video.respect_moderation === false) {
    return { taskId, videoId, status: 'failed', progress: 0, videoUrl: '', error: '生成的视频被上游安全审核拦截，请调整提示词后重试' };
  }
  const videoUrl = textValue(
    video.url, video.video_url, video.videoUrl, video.download_url, video.downloadUrl, video.content, video.content_url,
    output.url, output.video_url, output.videoUrl, output.content,
    task.video_url, task.videoUrl, task.download_url, task.downloadUrl, task.content, task.content_url,
    rawVideo, task.url, root.url, root.video_url,
  );
  const rawStatus = task.status ?? task.state ?? root.status ?? root.state;
  const normalizedStatus = videoUrl && rawStatus === undefined ? 'completed' : normalizeStatus(rawStatus);
  const parsedProgress = progressValue(task.progress ?? task.percentage ?? output.progress, normalizedStatus);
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

function resolveAssetUrl(assetUrl: string, baseUrl: string): string {
  const trimmed = assetUrl.trim();
  if (!trimmed) return '';
  const normalizedBase = normalizeApiV1BaseUrl(baseUrl);
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname.toLowerCase())) {
        const provider = new URL(normalizedBase);
        parsed.protocol = provider.protocol;
        parsed.host = provider.host;
        return parsed.toString();
      }
      return trimmed;
    } catch {
      return trimmed;
    }
  }
  try {
    const provider = new URL(normalizedBase.endsWith('/') ? normalizedBase : `${normalizedBase}/`);
    return new URL(trimmed, provider).toString();
  } catch {
    return trimmed;
  }
}

function withResolvedVideoUrl(task: RemoteVideoTask, baseUrl: string): RemoteVideoTask {
  const videoUrl = task.videoUrl
    ? resolveAssetUrl(task.videoUrl, baseUrl)
    : task.status === 'completed' && (task.taskId || task.videoId)
      ? endpoint(baseUrl, `videos/${encodeURIComponent(task.taskId || task.videoId)}/content`)
      : '';
  return { ...task, videoUrl };
}

export function createOpenAIVideoPayload(options: CreateVideoOptions): Record<string, unknown> {
  if (options.mode === 'edit') {
    throw new VideoProviderError(
      'OpenAI / 通用视频协议不支持视频编辑，请改用 Gemini Omni 视频或 Grok Video 协议',
      { statusCode: 400, retryable: false },
    );
  }
  if (options.mode === 'extend') {
    throw new VideoProviderError(
      'OpenAI / 通用视频协议暂不支持原生视频续写，请改用 Gemini Omni 视频或使用播放器「尾帧续拍」',
      { statusCode: 400, retryable: false },
    );
  }
  if (options.mode === 'keyframes') {
    throw new VideoProviderError(
      'OpenAI / 通用视频协议不支持多关键帧插值，请改用首尾帧模式或 Agnes 开源视频协议',
      { statusCode: 400, retryable: false },
    );
  }

  const aspectRatio = options.aspectRatio || aspectRatioForSize(options.width, options.height);
  const resolution = openAIVideoResolution(options);
  const prompt = options.negativePrompt
    ? `${options.prompt}\nAvoid these elements: ${options.negativePrompt}`
    : options.prompt;
  const payload: Record<string, unknown> = {
    model: options.model,
    prompt,
    duration: openAIVideoDuration(options),
    aspect_ratio: aspectRatio,
    resolution,
  };
  if (typeof options.generateAudio === 'boolean') {
    payload.generate_audio = options.generateAudio;
  }
  if (options.cameraFixed === true) {
    payload.camera_fixed = true;
  }
  if (typeof options.seed === 'number' && Number.isFinite(options.seed)) {
    payload.seed = Math.trunc(options.seed);
  }

  if (options.mode === 'image' && options.sourceImageUrl) {
    payload.image_url = options.sourceImageUrl;
    payload.image = { url: options.sourceImageUrl };
  } else if (options.mode === 'first_last') {
    const frames = (options.keyframeUrls || []).map(u => u.trim()).filter(Boolean);
    if (frames.length < 2) {
      throw new VideoProviderError('首尾帧模式需要同时提供首帧和尾帧图片链接', { statusCode: 400, retryable: false });
    }
    payload.image_url = frames[0];
    payload.image = { url: frames[0] };
    payload.last_frame = { url: frames[1] };
  } else if (options.mode === 'reference') {
    const refs = (options.keyframeUrls || []).map(u => u.trim()).filter(Boolean).slice(0, 14);
    if (!refs.length) {
      throw new VideoProviderError('多图参考模式至少需要 1 张参考图片', { statusCode: 400, retryable: false });
    }
    payload.reference_images = refs.map(url => ({ url }));
  }

  return payload;
}

async function requestJson(url: string, init: RequestInit, proxyUrl?: string | null): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await outboundFetch(url, { ...init, signal: controller.signal }, proxyUrl);
    const text = await response.text();
    if (!response.ok) {
      throw videoProviderResponseError('OpenAI video provider', response, text);
    }
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new VideoProviderError('OpenAI video provider returned non-JSON response', { retryable: false });
    }
  } catch (error) {
    if (error instanceof VideoProviderError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new VideoProviderError('OpenAI video request timed out', { retryable: true, cause: error });
    }
    throw new VideoProviderError(
      error instanceof Error ? error.message : 'OpenAI video request failed',
      { retryable: true, cause: error },
    );
  } finally {
    clearTimeout(timeout);
  }
}

export class OpenAIVideoProvider {
  async create(options: CreateVideoOptions, credentials: ProviderCredentials): Promise<RemoteVideoTask> {
    const bodyPayload = createOpenAIVideoPayload(options);
    const headers = {
      Authorization: `Bearer ${credentials.apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    const paths = ['videos/generations', 'videos'];
    let lastError: unknown;
    for (const path of paths) {
      try {
        const payload = await requestJson(endpoint(credentials.baseUrl, path), {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyPayload),
        }, credentials.proxyUrl);
        const task = parseOpenAIVideoTask(payload);
        if (!task.taskId && !task.videoId) {
          throw new VideoProviderError('OpenAI video provider returned no request identifier', { retryable: false });
        }
        return withResolvedVideoUrl(task, credentials.baseUrl);
      } catch (error) {
        if (!(error instanceof VideoProviderError) || ![404, 405].includes(error.statusCode || 0)) {
          throw error;
        }
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new VideoProviderError('OpenAI video provider endpoint unavailable', { retryable: false });
  }

  async status(ids: { taskId?: string; videoId?: string }, credentials: ProviderCredentials): Promise<RemoteVideoTask> {
    const requestId = ids.taskId || ids.videoId;
    if (!requestId) throw new Error('OpenAI video task has no remote request identifier');
    const headers = { Authorization: `Bearer ${credentials.apiKey}`, Accept: 'application/json' };
    const paths = [
      `videos/${encodeURIComponent(requestId)}`,
      `videos/generations/${encodeURIComponent(requestId)}`,
    ];
    let lastError: unknown;
    for (const path of paths) {
      try {
        const payload = await requestJson(endpoint(credentials.baseUrl, path), { headers }, credentials.proxyUrl);
        const task = parseOpenAIVideoTask(payload);
        return withResolvedVideoUrl({ ...task, taskId: task.taskId || requestId }, credentials.baseUrl);
      } catch (error) {
        if (!(error instanceof VideoProviderError) || ![404, 405].includes(error.statusCode || 0)) {
          throw error;
        }
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new VideoProviderError('OpenAI video provider returned no status for this request', { retryable: false });
  }
}
