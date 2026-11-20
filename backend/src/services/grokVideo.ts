import { ProviderCredentials } from './aiProviders/types';
import { outboundFetch } from './aiProviders/proxyFetch';
import {
  CreateVideoOptions,
  normalizeVideoStatus,
  RemoteVideoTask,
} from './agnesVideo';
import { VideoProviderError, videoProviderResponseError } from './videoProviderError';

function endpoint(baseUrl: string | null | undefined, path: string): URL {
  const trimmed = baseUrl?.trim();
  if (!trimmed) throw new VideoProviderError('A Base URL is required for Grok video generation', { statusCode: 400, retryable: false });
  try {
    return new URL(`${trimmed.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`);
  } catch {
    throw new VideoProviderError('Invalid Base URL for Grok video generation', { statusCode: 400, retryable: false });
  }
}

export function resolveGrokVideoAssetUrl(assetUrl: string, baseUrl: string | null | undefined): string {
  const trimmed = assetUrl.trim();
  if (!trimmed) return '';

  let resolved: URL;
  try {
    resolved = new URL(trimmed);
  } catch {
    if (!baseUrl?.trim()) return trimmed;
    try {
      resolved = new URL(trimmed, `${baseUrl.replace(/\/+$/, '')}/`);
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

function progressValue(value: unknown, status: RemoteVideoTask['status']): number {
  const parsed = typeof value === 'string'
    ? Number.parseFloat(value.replace('%', ''))
    : typeof value === 'number' ? value : Number.NaN;
  if (status === 'completed') return 100;
  if (!Number.isFinite(parsed)) return status === 'in_progress' ? 1 : 0;
  const normalized = parsed > 0 && parsed < 1 ? parsed * 100 : parsed;
  return Math.max(0, Math.min(100, Math.round(normalized)));
}

export function isGrokVideoModel(model: string | undefined): boolean {
  return /grok[-_.]?imagine[-_.]?video/i.test(model || '');
}

export function grokVideoAspectRatio(width: number, height: number): '1:1' | '16:9' | '9:16' {
  if (Math.abs(width - height) / Math.max(width, height) < 0.08) return '1:1';
  return width > height ? '16:9' : '9:16';
}

/** Grok accepts a small set of resolution tiers rather than arbitrary pixel sizes. */
export function grokVideoResolution(width: number, height: number): '480p' | '720p' {
  return Math.max(width, height) >= 768 ? '720p' : '480p';
}

function durationSeconds(options: CreateVideoOptions): number {
  return Math.max(1, Math.min(15, Math.round((options.numFrames - 1) / options.frameRate)));
}

export function createGrokVideoPayload(options: CreateVideoOptions): Record<string, unknown> {
  if (options.mode === 'keyframes') {
    throw new VideoProviderError('The Grok video protocol does not support keyframe generation', { statusCode: 400, retryable: false });
  }
  const prompt = options.negativePrompt
    ? `${options.prompt}\nAvoid these elements: ${options.negativePrompt}`
    : options.prompt;
  const payload: Record<string, unknown> = {
    model: options.model,
    prompt,
    duration: durationSeconds(options),
    aspect_ratio: grokVideoAspectRatio(options.width, options.height),
    resolution: grokVideoResolution(options.width, options.height),
  };
  if (options.mode === 'image' && options.sourceImageUrl) {
    payload.image_url = options.sourceImageUrl;
    payload.image = { url: options.sourceImageUrl };
  }
  return payload;
}

function grokVideoContentPath(taskId: string): string {
  return `videos/${encodeURIComponent(taskId)}/content`;
}

export function withResolvedGrokVideoUrl(task: RemoteVideoTask, baseUrl: string | null | undefined): RemoteVideoTask {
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
  const videoUrl = textValue(
    video.url,
    video.video_url,
    video.videoUrl,
    video.download_url,
    video.downloadUrl,
    video.content,
    video.content_url,
    output.url,
    output.video_url,
    output.videoUrl,
    output.content,
    task.video_url,
    task.videoUrl,
    task.download_url,
    task.downloadUrl,
    task.content,
    task.content_url,
    rawVideo,
    task.url,
    root.url,
    root.video_url,
  );
  const rawStatus = task.status ?? task.state ?? root.status ?? root.state;
  const status = videoUrl && rawStatus === undefined ? 'completed' : normalizeVideoStatus(rawStatus);
  const taskId = identifierValue(
    task.request_id,
    task.requestId,
    task.task_id,
    task.taskId,
    task.job_id,
    task.jobId,
    task.generation_id,
    task.generationId,
    task.id,
    root.request_id,
    root.requestId,
  );
  return {
    taskId,
    videoId: identifierValue(task.video_id, task.videoId, video.id, root.video_id, root.videoId),
    status,
    progress: progressValue(task.progress ?? task.percentage ?? output.progress, status),
    videoUrl,
    error: textValue(
      errorValue(task.error),
      errorValue(output.error),
      errorValue(root.error),
      task.message,
    ),
  };
}

export class GrokVideoProvider {
  async create(options: CreateVideoOptions, credentials: ProviderCredentials): Promise<RemoteVideoTask> {
    const payload = await requestJson(endpoint(credentials.baseUrl, 'videos/generations'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(createGrokVideoPayload(options)),
    }, credentials.proxyUrl);
    const task = parseGrokVideoTask(payload);
    if (!task.taskId && !task.videoId) {
      throw new VideoProviderError('Grok video provider returned no request identifier', { retryable: false });
    }
    return withResolvedGrokVideoUrl(task, credentials.baseUrl);
  }

  async status(
    ids: { videoId: string; taskId: string },
    credentials: ProviderCredentials,
  ): Promise<RemoteVideoTask> {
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
