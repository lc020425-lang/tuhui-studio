import { ProviderCredentials } from './aiProviders/types';
import { outboundFetch } from './aiProviders/proxyFetch';
import { VideoProviderError, videoProviderResponseError } from './videoProviderError';

export type VideoMode = 'text' | 'image' | 'first_last' | 'reference' | 'edit' | 'extend' | 'keyframes';
export type VideoStatus = 'queued' | 'in_progress' | 'completed' | 'failed';

export interface CreateVideoOptions {
  model: string;
  prompt: string;
  negativePrompt?: string;
  mode: VideoMode;
  sourceImageUrl?: string;
  sourceVideoUrl?: string;
  keyframeUrls?: string[];
  width: number;
  height: number;
  numFrames: number;
  frameRate: number;
  duration?: number;
  aspectRatio?: string;
  resolution?: string;
  generateAudio?: boolean;
  cameraFixed?: boolean;
  previousInteractionId?: string;
  stripAudio?: boolean;
  numInferenceSteps?: number;
  seed?: number;
}

export interface RemoteVideoTask {
  taskId: string;
  videoId: string;
  status: VideoStatus;
  progress: number;
  videoUrl: string;
  error: string;
}

function endpoint(baseUrl: string | null | undefined, path: string): URL {
  const trimmed = baseUrl?.trim();
  if (!trimmed) throw new VideoProviderError('A Base URL is required for video generation', { statusCode: 400, retryable: false });
  try {
    return new URL(`${trimmed.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`);
  } catch {
    throw new VideoProviderError('Invalid Base URL for video generation', { statusCode: 400, retryable: false });
  }
}

function recommendedStatusEndpoint(baseUrl: string | null | undefined, videoId: string): URL {
  const trimmed = baseUrl?.trim();
  if (!trimmed) throw new VideoProviderError('A Base URL is required for video generation', { statusCode: 400, retryable: false });
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new VideoProviderError('Invalid Base URL for video generation', { statusCode: 400, retryable: false });
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '')}/agnesapi`;
  url.search = '';
  url.searchParams.set('video_id', videoId);
  return url;
}

async function requestJson(url: URL, init: RequestInit, proxyUrl?: string | null): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await outboundFetch(url, { ...init, signal: controller.signal }, proxyUrl);
    const payload = await response.text();
    if (!response.ok) {
      throw videoProviderResponseError('Video provider', response, payload);
    }
    try {
      return JSON.parse(payload) as unknown;
    } catch {
      throw new VideoProviderError('Video provider returned an invalid JSON response', { retryable: false });
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new VideoProviderError('Video provider request timed out after 120 seconds', { retryable: true });
    }
    if (!(error instanceof VideoProviderError)) {
      throw new VideoProviderError(
        error instanceof Error ? error.message : 'Video provider request failed',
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

function taskRecord(payload: unknown): Record<string, unknown> {
  const root = asRecord(payload);
  const data = asRecord(root.data);
  const result = asRecord(root.result);
  return Object.keys(data).length > 0 ? data : Object.keys(result).length > 0 ? result : root;
}

function textValue(...values: unknown[]): string {
  const value = values.find(candidate => typeof candidate === 'string' && candidate.trim());
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeVideoStatus(value: unknown): VideoStatus {
  const status = typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  if (['completed', 'complete', 'succeeded', 'success', 'done'].includes(status)) return 'completed';
  if (['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired', 'rejected', 'timed_out'].includes(status)) return 'failed';
  if (['in_progress', 'processing', 'running', 'generating'].includes(status)) return 'in_progress';
  return 'queued';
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

export function parseRemoteVideoTask(payload: unknown): RemoteVideoTask {
  const task = taskRecord(payload);
  const metadata = asRecord(task.metadata);
  const output = asRecord(task.output);
  const status = normalizeVideoStatus(task.status ?? task.state);
  return {
    taskId: textValue(task.task_id, task.taskId, task.id),
    videoId: textValue(task.video_id, task.videoId, task.id),
    status,
    progress: progressValue(task.progress ?? task.percentage, status),
    videoUrl: textValue(metadata.url, task.video_url, task.videoUrl, output.url, task.url),
    error: textValue(task.error, metadata.error, task.message),
  };
}

export function createVideoPayload(options: CreateVideoOptions): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: options.model,
    prompt: options.prompt,
    width: options.width,
    height: options.height,
    num_frames: options.numFrames,
    frame_rate: options.frameRate,
  };
  if (options.negativePrompt) payload.negative_prompt = options.negativePrompt;
  if (options.numInferenceSteps !== undefined) payload.num_inference_steps = options.numInferenceSteps;
  if (options.seed !== undefined) payload.seed = options.seed;

  if (options.mode === 'image' && options.sourceImageUrl) {
    payload.mode = 'ti2vid';
    payload.image = options.sourceImageUrl;
  } else if ((options.mode === 'keyframes' || options.mode === 'first_last') && (options.keyframeUrls?.length || 0) >= 2) {
    payload.mode = 'keyframes';
    payload.extra_body = {
      mode: 'keyframes',
      image: options.keyframeUrls || [],
    };
  } else if (options.mode === 'reference' && (options.keyframeUrls?.length || 0) > 0) {
    payload.mode = 'ti2vid';
    payload.image = options.keyframeUrls![0];
  } else {
    payload.mode = 'ti2vid';
  }
  return payload;
}

export class AgnesVideoProvider {
  async create(options: CreateVideoOptions, credentials: ProviderCredentials): Promise<RemoteVideoTask> {
    const payload = await requestJson(endpoint(credentials.baseUrl, 'videos'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(createVideoPayload(options)),
    }, credentials.proxyUrl);
    const task = parseRemoteVideoTask(payload);
    if (!task.taskId && !task.videoId) {
      throw new VideoProviderError('Video provider returned no task identifier', { retryable: false });
    }
    return task;
  }

  async status(
    ids: { videoId: string; taskId: string },
    credentials: ProviderCredentials,
  ): Promise<RemoteVideoTask> {
    const headers = { Authorization: `Bearer ${credentials.apiKey}`, Accept: 'application/json' };
    let recommendedError: unknown;
    if (ids.videoId) {
      try {
        const payload = await requestJson(recommendedStatusEndpoint(credentials.baseUrl, ids.videoId), { headers }, credentials.proxyUrl);
        return parseRemoteVideoTask(payload);
      } catch (error) {
        if (!(error instanceof VideoProviderError) || ![404, 405].includes(error.statusCode || 0)) {
          throw error;
        }
        recommendedError = error;
      }
    }

    const legacyId = ids.taskId || ids.videoId;
    if (!legacyId) throw new Error('Video task has no remote identifier');
    try {
      const payload = await requestJson(endpoint(credentials.baseUrl, `videos/${encodeURIComponent(legacyId)}`), { headers }, credentials.proxyUrl);
      return parseRemoteVideoTask(payload);
    } catch (legacyError) {
      if (recommendedError instanceof Error && legacyError instanceof Error) {
        if (legacyError instanceof VideoProviderError) {
          throw new VideoProviderError(
            `${recommendedError.message}; legacy status check failed: ${legacyError.message}`,
            {
              statusCode: legacyError.statusCode,
              retryAfter: legacyError.retryAfter,
              retryable: legacyError.retryable,
            },
          );
        }
        throw legacyError;
      }
      throw legacyError;
    }
  }
}
