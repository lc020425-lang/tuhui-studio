import path from 'path';
import { promises as fs } from 'fs';
import { randomUUID } from 'crypto';
import type { ProviderCredentials } from './aiProviders/types';
import { outboundFetch } from './aiProviders/proxyFetch';
import { CreateVideoOptions, normalizeVideoStatus, RemoteVideoTask, VideoStatus } from './agnesVideo';
import { VideoProviderError, videoProviderResponseError } from './videoProviderError';
import { getVideoUploadDirectory } from './videoStorage';
import { isValidVideoSourceFilename } from './videoAccess';
import { isPublicHttpUrl } from '../modules/video/videoResult.service';

export type GeminiOmniResolution = '360p' | '720p' | '1080p' | '4k';
export type GeminiOmniAspectRatio = '16:9' | '9:16';

const INTERACTION_TIMEOUT_MS = 900_000;
const FILE_UPLOAD_TIMEOUT_MS = 180_000;
const FILE_ACTIVE_POLL_INTERVAL_MS = 2_000;
const FILE_ACTIVE_TIMEOUT_MS = 120_000;
const MAX_UPLOAD_MEDIA_BYTES = 50 * 1024 * 1024;
const LOCAL_COMPLETED_VIDEO_PATTERN = /^[a-zA-Z0-9._-]{4,160}\.(?:mp4|mov|webm)$/i;

export function isGeminiOmniVideoModel(model: string): boolean {
  return /gemini[-_.]?omni|genie[-_.]?\d/i.test((model || '').trim());
}

export function geminiOmniApiRoot(baseUrl: string | null | undefined): string {
  const trimmed = baseUrl?.trim();
  if (!trimmed) {
    throw new VideoProviderError('Gemini Omni 视频协议需要配置 Base URL', { statusCode: 400, retryable: false });
  }
  try {
    const parsed = new URL(trimmed);
    parsed.pathname = parsed.pathname.replace(/\/+$/, '').replace(/\/(v1beta|v1)$/i, '');
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    throw new VideoProviderError('Gemini Omni 视频协议 Base URL 格式无效', { statusCode: 400, retryable: false });
  }
}

function authHeaders(credentials: ProviderCredentials): Record<string, string> {
  const key = credentials.apiKey.trim();
  const base = credentials.baseUrl || '';
  if (/^AIza[0-9A-Za-z_-]{20,}$/.test(key) && /generativelanguage\.googleapis\.com/i.test(base)) {
    return { 'x-goog-api-key': key };
  }
  return { Authorization: `Bearer ${key}` };
}

export function geminiOmniResolution(options: Pick<CreateVideoOptions, 'width' | 'height' | 'resolution'>): GeminiOmniResolution {
  const explicit = options.resolution?.trim().toLowerCase();
  if (explicit === '4k') return '4k';
  if (explicit === '1080p') return '1080p';
  if (explicit === '720p') return '720p';
  if (explicit === '360p' || explicit === '480p') return '360p';
  const shortEdge = Math.min(options.width || 0, options.height || 0);
  const longEdge = Math.max(options.width || 0, options.height || 0);
  if (shortEdge >= 2000) return '4k';
  if (shortEdge >= 900) return '1080p';
  if (shortEdge >= 720 || (shortEdge >= 600 && longEdge >= 768)) return '720p';
  return '360p';
}

export function geminiOmniAspectRatio(width: number, height: number, explicit?: string): GeminiOmniAspectRatio {
  const trimmed = explicit?.trim();
  if (trimmed === '9:16' || trimmed === '3:4' || trimmed === '2:3') return '9:16';
  if (trimmed === '16:9' || trimmed === '4:3' || trimmed === '3:2' || trimmed === '21:9' || trimmed === '5:2' || trimmed === '1:1') {
    return '16:9';
  }
  return height > width ? '9:16' : '16:9';
}

export function geminiOmniDuration(options: Pick<CreateVideoOptions, 'duration' | 'numFrames' | 'frameRate'>): number {
  const raw = typeof options.duration === 'number' && Number.isFinite(options.duration)
    ? Math.round(options.duration)
    : Math.round(((options.numFrames || 121) - 1) / Math.max(1, options.frameRate || 24));
  return Math.max(3, Math.min(10, raw));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function textValue(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function normalizeGoogleFileUri(uriOrName: string): string {
  const trimmed = uriOrName.trim();
  const match = /\/files\/([A-Za-z0-9._-]+)|^files\/([A-Za-z0-9._-]+)$/.exec(trimmed);
  const fileId = match?.[1] || match?.[2];
  if (fileId) return `https://generativelanguage.googleapis.com/files/${fileId}`;
  return trimmed;
}

export function extractGeminiFileId(uriOrName: string): string {
  const trimmed = uriOrName.trim().split('?', 1)[0];
  const match = /\/files\/([A-Za-z0-9._-]+?)(?::download)?$|^files\/([A-Za-z0-9._-]+)$/.exec(trimmed);
  return match?.[1] || match?.[2] || '';
}

export function geminiDownloadUrlForFileUri(fileUri: string, baseUrl: string): string {
  const trimmed = fileUri.trim();
  if (!trimmed) return '';
  const fileId = extractGeminiFileId(trimmed);
  if (!fileId) return trimmed;
  const root = geminiOmniApiRoot(baseUrl);
  return `${root}/v1beta/files/${encodeURIComponent(fileId)}:download?alt=media`;
}

function inferMimeType(filename: string, declared?: string | null, buffer?: Buffer): string {
  const cleanDeclared = (declared || '').split(';', 1)[0].trim().toLowerCase();
  if (cleanDeclared && (cleanDeclared.startsWith('image/') || cleanDeclared.startsWith('video/'))) {
    return cleanDeclared;
  }
  if (buffer && buffer.length >= 12) {
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
    if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
    if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = buffer.subarray(8, 12).toString('ascii');
      return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
    }
    if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return 'video/webm';
  }
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.webm') return 'video/webm';
  return 'video/mp4';
}

function resolveLocalVideoAssetPath(sourceUrl: string): { filePath: string; filename: string } | null {
  let pathname = sourceUrl.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      return null;
    }
  } else {
    pathname = pathname.split('?', 1)[0];
  }

  const rootDir = path.resolve(getVideoUploadDirectory());
  const sourceMatch = /^\/(?:api\/)?videos\/sources\/([^/]+)$/.exec(pathname);
  if (sourceMatch) {
    const filename = decodeURIComponent(sourceMatch[1]);
    if (!isValidVideoSourceFilename(filename)) return null;
    const sourcesRoot = path.resolve(rootDir, 'sources');
    const resolved = path.resolve(sourcesRoot, filename);
    if (!resolved.startsWith(`${sourcesRoot}${path.sep}`)) return null;
    return { filePath: resolved, filename };
  }

  const completedMatch = /^\/(?:api\/)?videos\/([^/]+)$/.exec(pathname);
  if (completedMatch) {
    const filename = decodeURIComponent(completedMatch[1]);
    if (!LOCAL_COMPLETED_VIDEO_PATTERN.test(filename)) return null;
    const resolved = path.resolve(rootDir, filename);
    if (!resolved.startsWith(`${rootDir}${path.sep}`)) return null;
    return { filePath: resolved, filename };
  }

  return null;
}

async function readMediaForGeminiUpload(
  sourceUrl: string,
  proxyUrl?: string | null,
): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
  const local = resolveLocalVideoAssetPath(sourceUrl);
  if (local) {
    try {
      const buffer = await fs.readFile(local.filePath);
      if (!buffer.length || buffer.length > MAX_UPLOAD_MEDIA_BYTES) {
        throw new VideoProviderError('待上传素材体积超出限制（最大 50MB）', { statusCode: 400, retryable: false });
      }
      return { buffer, mimeType: inferMimeType(local.filename, null, buffer), filename: local.filename };
    } catch (error) {
      if (error instanceof VideoProviderError) throw error;
      if (!isPublicHttpUrl(sourceUrl)) {
        throw new VideoProviderError('本地视频或参考图素材不存在或已过期，请重新上传', { statusCode: 400, retryable: false });
      }
    }
  }

  if (!isPublicHttpUrl(sourceUrl)) {
    throw new VideoProviderError('素材 URL 不可访问，请重新上传本地文件或提供公开链接', { statusCode: 400, retryable: false });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await outboundFetch(sourceUrl, { method: 'GET', signal: controller.signal }, proxyUrl);
    if (!response.ok) {
      throw new VideoProviderError(`无法读取参考素材（HTTP ${response.status}）`, { statusCode: 400, retryable: false });
    }
    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > MAX_UPLOAD_MEDIA_BYTES) {
      throw new VideoProviderError('参考素材体积超过 50MB 上限', { statusCode: 400, retryable: false });
    }
    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (!buffer.length || buffer.length > MAX_UPLOAD_MEDIA_BYTES) {
      throw new VideoProviderError('参考素材内容为空或超过 50MB 上限', { statusCode: 400, retryable: false });
    }
    const parsed = new URL(sourceUrl);
    const filename = path.basename(parsed.pathname) || `asset-${randomUUID().slice(0, 8)}`;
    const mimeType = inferMimeType(filename, response.headers.get('content-type'), buffer);
    return { buffer, mimeType, filename };
  } catch (error) {
    if (error instanceof VideoProviderError) throw error;
    throw new VideoProviderError(
      `读取参考素材失败: ${error instanceof Error ? error.message : String(error)}`,
      { statusCode: 400, retryable: false, cause: error },
    );
  } finally {
    clearTimeout(timer);
  }
}

export interface UploadedGeminiMedia {
  name: string;
  uri: string;
  mimeType: string;
}

async function uploadMediaToGeminiFiles(
  sourceUrl: string,
  credentials: ProviderCredentials,
): Promise<UploadedGeminiMedia> {
  const media = await readMediaForGeminiUpload(sourceUrl, credentials.proxyUrl);
  const root = geminiOmniApiRoot(credentials.baseUrl);
  const boundary = `tuhui_omni_${randomUUID().replace(/-/g, '')}`;
  const metadataJson = JSON.stringify({ file: { display_name: media.filename } });
  const multipartBody = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n`
      + `--${boundary}\r\nContent-Type: ${media.mimeType}\r\n\r\n`,
      'utf8',
    ),
    media.buffer,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FILE_UPLOAD_TIMEOUT_MS);
  let payload: unknown;
  try {
    const response = await outboundFetch(
      `${root}/upload/v1beta/files`,
      {
        method: 'POST',
        headers: {
          ...authHeaders(credentials),
          'X-Goog-Upload-Protocol': 'multipart',
          'Content-Type': `multipart/related; boundary=${boundary}`,
          Accept: 'application/json',
        },
        body: multipartBody,
        signal: controller.signal,
      },
      credentials.proxyUrl,
    );
    const text = await response.text();
    if (!response.ok) {
      throw videoProviderResponseError('Gemini Omni Files API', response, text);
    }
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      throw new VideoProviderError('Gemini Omni Files API returned invalid JSON', { retryable: false });
    }
  } catch (error) {
    if (error instanceof VideoProviderError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new VideoProviderError('上传素材到 Gemini Files API 超时', { retryable: true, cause: error });
    }
    throw new VideoProviderError(
      error instanceof Error ? error.message : '上传素材到 Gemini Files API 失败',
      { retryable: true, cause: error },
    );
  } finally {
    clearTimeout(timer);
  }

  const rootObj = asRecord(payload);
  const fileObj = Object.keys(asRecord(rootObj.file)).length > 0 ? asRecord(rootObj.file) : rootObj;
  const name = textValue(fileObj.name);
  const rawUri = textValue(fileObj.uri, name);
  const mimeType = textValue(fileObj.mimeType, fileObj.mime_type) || media.mimeType;
  let state = textValue(fileObj.state).toUpperCase();

  if (!rawUri) {
    throw new VideoProviderError('Gemini Omni Files API 未返回文件 URI', { retryable: false });
  }

  if (state === 'PROCESSING' && name) {
    const deadline = Date.now() + FILE_ACTIVE_TIMEOUT_MS;
    const filePath = name.startsWith('files/') ? name : `files/${name}`;
    while (state === 'PROCESSING' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, FILE_ACTIVE_POLL_INTERVAL_MS));
      const pollResp = await outboundFetch(
        `${root}/v1beta/${filePath}`,
        { method: 'GET', headers: { ...authHeaders(credentials), Accept: 'application/json' } },
        credentials.proxyUrl,
      );
      const pollText = await pollResp.text();
      if (!pollResp.ok) {
        throw videoProviderResponseError('Gemini Omni Files status', pollResp, pollText);
      }
      const pollObj = asRecord(pollText ? JSON.parse(pollText) : {});
      const pollFile = Object.keys(asRecord(pollObj.file)).length > 0 ? asRecord(pollObj.file) : pollObj;
      state = textValue(pollFile.state).toUpperCase();
      if (state === 'FAILED') {
        throw new VideoProviderError('Gemini 服务端媒体预处理失败，请检查视频编码或素材格式', { statusCode: 400, retryable: false });
      }
    }
    if (state === 'PROCESSING') {
      throw new VideoProviderError('Gemini 服务端处理上传素材超时', { retryable: true });
    }
  }

  return {
    name,
    uri: normalizeGoogleFileUri(rawUri),
    mimeType,
  };
}

export interface GeminiOmniMediaInputs {
  firstFrame?: UploadedGeminiMedia;
  lastFrame?: UploadedGeminiMedia;
  references?: UploadedGeminiMedia[];
  sourceVideo?: UploadedGeminiMedia;
}

export function createGeminiOmniVideoPayload(
  options: CreateVideoOptions,
  media: GeminiOmniMediaInputs = {},
): Record<string, unknown> {
  if (options.mode === 'keyframes') {
    throw new VideoProviderError('Gemini Omni 视频协议不支持多关键帧插值，请改用首尾帧或多图参考模式', { statusCode: 400, retryable: false });
  }

  const basePrompt = options.negativePrompt
    ? `${options.prompt}\nAvoid these elements: ${options.negativePrompt}`
    : options.prompt;
  const input: Array<Record<string, unknown>> = [];
  let task: 'text_to_video' | 'image_to_video' | 'reference_to_video' | 'edit' | 'extend' = 'text_to_video';
  let promptText = basePrompt.trim();

  if (options.mode === 'image') {
    if (!media.firstFrame) {
      throw new VideoProviderError('图生视频模式需要上传首帧图片', { statusCode: 400, retryable: false });
    }
    input.push({ type: 'image', uri: media.firstFrame.uri, mime_type: media.firstFrame.mimeType });
    task = 'image_to_video';
    if (!promptText) {
      promptText = '<FIRST_FRAME> Animate this image smoothly with realistic motion and cinematic lighting.';
    } else if (!promptText.includes('<FIRST_FRAME>')) {
      promptText = `<FIRST_FRAME> ${promptText}`;
    }
  } else if (options.mode === 'first_last') {
    if (!media.firstFrame || !media.lastFrame) {
      throw new VideoProviderError('首尾帧模式需要提供首帧和尾帧两张图片', { statusCode: 400, retryable: false });
    }
    input.push({ type: 'image', uri: media.firstFrame.uri, mime_type: media.firstFrame.mimeType });
    input.push({ type: 'image', uri: media.lastFrame.uri, mime_type: media.lastFrame.mimeType });
    task = 'image_to_video';
    if (!promptText.includes('<FIRST_FRAME>') && !promptText.includes('<LAST_FRAME>')) {
      promptText = `<FIRST_FRAME> <LAST_FRAME> ${promptText}`;
    }
  } else if (options.mode === 'reference') {
    const refs = media.references || [];
    if (!refs.length) {
      throw new VideoProviderError('多图参考模式至少需要一张参考图片', { statusCode: 400, retryable: false });
    }
    for (const ref of refs.slice(0, 14)) {
      input.push({ type: 'image', uri: ref.uri, mime_type: ref.mimeType });
    }
    task = 'reference_to_video';
    if (!/<IMAGE_REF_\d+>/i.test(promptText)) {
      const refTags = refs.slice(0, 14).map((_item, idx) => `<IMAGE_REF_${idx}>`).join(' ');
      promptText = `${refTags} ${promptText}`;
    }
  } else if (options.mode === 'edit') {
    task = 'edit';
    if (!options.previousInteractionId) {
      if (!media.sourceVideo) {
        throw new VideoProviderError('视频编辑模式需要提供源视频或上一轮 Gemini 视频任务', { statusCode: 400, retryable: false });
      }
      input.push({ type: 'video', uri: media.sourceVideo.uri, mime_type: media.sourceVideo.mimeType });
    }
    for (const ref of (media.references || []).slice(0, 14)) {
      input.push({ type: 'image', uri: ref.uri, mime_type: ref.mimeType });
    }
    if (options.stripAudio) {
      promptText = `${promptText}\nRegenerate all audio, ambient sound, music, and dialogue from scratch to match the edited scene.`;
    }
  } else if (options.mode === 'extend') {
    task = 'extend';
    if (!options.previousInteractionId) {
      if (!media.sourceVideo) {
        throw new VideoProviderError('视频续写模式需要提供源视频或上一轮 Gemini 视频任务', { statusCode: 400, retryable: false });
      }
      input.push({ type: 'video', uri: media.sourceVideo.uri, mime_type: media.sourceVideo.mimeType });
      if (!promptText.includes('<VIDEO_0>')) {
        promptText = `[# Sources <VIDEO_0>@Video1] ${promptText}`;
      }
    }
    for (const ref of (media.references || []).slice(0, 14)) {
      input.push({ type: 'image', uri: ref.uri, mime_type: ref.mimeType });
    }
  }

  input.push({ type: 'text', text: promptText });

  const responseFormat: Record<string, unknown> = {
    type: 'video',
    delivery: 'uri',
    resolution: geminiOmniResolution(options),
  };
  if (options.mode !== 'edit') {
    responseFormat.duration = `${geminiOmniDuration(options)}s`;
  }
  if (options.mode !== 'edit' && options.mode !== 'extend') {
    responseFormat.aspect_ratio = geminiOmniAspectRatio(options.width, options.height, options.aspectRatio);
  }

  const payload: Record<string, unknown> = {
    model: options.model,
    input,
    response_format: responseFormat,
  };

  if (options.previousInteractionId && (options.mode === 'edit' || options.mode === 'extend')) {
    payload.previous_interaction_id = options.previousInteractionId;
    if (options.mode === 'extend') {
      payload.generation_config = { video_config: { task: 'extend' } };
    }
  } else {
    payload.generation_config = { video_config: { task } };
  }

  return payload;
}

export function parseGeminiOmniInteraction(payload: unknown, baseUrl: string): RemoteVideoTask {
  const root = asRecord(payload);
  const taskId = textValue(root.id, root.interaction_id, root.name);
  const outputs = Array.isArray(root.outputs) ? root.outputs : [];
  let rawVideoUri = '';
  for (const item of outputs) {
    const rec = asRecord(item);
    const type = textValue(rec.type).toLowerCase();
    const mime = textValue(rec.mime_type, rec.mimeType).toLowerCase();
    if (type === 'video' || mime.startsWith('video/')) {
      const videoObj = asRecord(rec.video);
      rawVideoUri = textValue(rec.uri, rec.file_uri, rec.fileUri, videoObj.uri, videoObj.url, rec.url);
      if (rawVideoUri) break;
    }
  }
  if (!rawVideoUri) {
    const outputVideo = asRecord(root.output_video);
    const output = asRecord(root.output);
    rawVideoUri = textValue(outputVideo.uri, outputVideo.url, output.uri, output.url, root.video_uri);
  }

  const errObj = asRecord(root.error);
  const errorMessage = textValue(
    typeof root.error === 'string' ? root.error : '',
    errObj.message,
    errObj.detail,
    root.failure_reason,
  );
  const rawStatus = textValue(root.status, root.state);
  let status: VideoStatus;
  if (errorMessage || ['failed', 'error', 'cancelled', 'canceled'].includes(rawStatus.toLowerCase())) {
    status = 'failed';
  } else if (rawVideoUri || ['completed', 'succeeded', 'done'].includes(rawStatus.toLowerCase())) {
    status = 'completed';
  } else if (rawStatus) {
    status = normalizeVideoStatus(rawStatus);
  } else {
    status = 'in_progress';
  }

  return {
    taskId,
    videoId: taskId,
    status,
    progress: status === 'completed' ? 100 : status === 'in_progress' ? 50 : 0,
    videoUrl: rawVideoUri ? geminiDownloadUrlForFileUri(rawVideoUri, baseUrl) : '',
    error: errorMessage,
  };
}

async function requestInteractionJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  proxyUrl?: string | null,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await outboundFetch(url, { ...init, signal: controller.signal }, proxyUrl);
    const text = await response.text();
    if (!response.ok) {
      throw videoProviderResponseError('Gemini Omni video provider', response, text);
    }
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new VideoProviderError('Gemini Omni video provider returned non-JSON response', { retryable: false });
    }
  } catch (error) {
    if (error instanceof VideoProviderError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new VideoProviderError('Gemini Omni 视频生成请求超时，请稍后刷新任务状态', { retryable: true, cause: error });
    }
    throw new VideoProviderError(
      error instanceof Error ? error.message : 'Gemini Omni 视频请求失败',
      { retryable: true, cause: error },
    );
  } finally {
    clearTimeout(timer);
  }
}

export class GeminiOmniVideoProvider {
  async create(options: CreateVideoOptions, credentials: ProviderCredentials): Promise<RemoteVideoTask> {
    const root = geminiOmniApiRoot(credentials.baseUrl);
    const media: GeminiOmniMediaInputs = {};

    if (options.mode === 'image' && options.sourceImageUrl) {
      media.firstFrame = await uploadMediaToGeminiFiles(options.sourceImageUrl, credentials);
    } else if (options.mode === 'first_last') {
      const urls = (options.keyframeUrls || []).map(u => u.trim()).filter(Boolean);
      if (urls.length < 2) {
        throw new VideoProviderError('首尾帧模式需要提供首帧和尾帧两张图片', { statusCode: 400, retryable: false });
      }
      const [firstFrame, lastFrame] = await Promise.all([
        uploadMediaToGeminiFiles(urls[0], credentials),
        uploadMediaToGeminiFiles(urls[1], credentials),
      ]);
      media.firstFrame = firstFrame;
      media.lastFrame = lastFrame;
    } else if (options.mode === 'reference') {
      const urls = (options.keyframeUrls || []).map(u => u.trim()).filter(Boolean).slice(0, 14);
      if (!urls.length) {
        throw new VideoProviderError('多图参考模式至少需要 1 张参考图片', { statusCode: 400, retryable: false });
      }
      media.references = await Promise.all(urls.map(url => uploadMediaToGeminiFiles(url, credentials)));
    } else if (options.mode === 'edit' || options.mode === 'extend') {
      if (!options.previousInteractionId) {
        const videoUrl = (options.sourceVideoUrl || options.sourceImageUrl || '').trim();
        if (!videoUrl) {
          throw new VideoProviderError(
            options.mode === 'extend' ? '视频续写模式需要提供源视频' : '视频编辑模式需要提供源视频',
            { statusCode: 400, retryable: false },
          );
        }
        media.sourceVideo = await uploadMediaToGeminiFiles(videoUrl, credentials);
      }
      const extraRefs = (options.keyframeUrls || []).map(u => u.trim()).filter(Boolean).slice(0, 14);
      if (extraRefs.length > 0) {
        media.references = await Promise.all(extraRefs.map(url => uploadMediaToGeminiFiles(url, credentials)));
      }
    }

    const bodyPayload = createGeminiOmniVideoPayload(options, media);
    const responsePayload = await requestInteractionJson(
      `${root}/v1beta/interactions`,
      {
        method: 'POST',
        headers: {
          ...authHeaders(credentials),
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      },
      INTERACTION_TIMEOUT_MS,
      credentials.proxyUrl,
    );

    const task = parseGeminiOmniInteraction(responsePayload, root);
    if (!task.taskId && !task.videoUrl && task.status !== 'failed') {
      throw new VideoProviderError('Gemini Omni 未返回有效的视频结果或交互 ID', { retryable: false });
    }
    return {
      ...task,
      taskId: task.taskId || `gemini-omni-${randomUUID()}`,
      videoId: task.videoId || task.taskId || '',
    };
  }

  async status(ids: { taskId?: string; videoId?: string }, credentials: ProviderCredentials): Promise<RemoteVideoTask> {
    const interactionId = ids.taskId || ids.videoId;
    if (!interactionId) {
      throw new VideoProviderError('Gemini Omni 视频任务缺少交互 ID', { statusCode: 400, retryable: false });
    }
    const root = geminiOmniApiRoot(credentials.baseUrl);
    const responsePayload = await requestInteractionJson(
      `${root}/v1beta/interactions/${encodeURIComponent(interactionId)}`,
      {
        method: 'GET',
        headers: {
          ...authHeaders(credentials),
          Accept: 'application/json',
        },
      },
      60_000,
      credentials.proxyUrl,
    );
    const task = parseGeminiOmniInteraction(responsePayload, root);
    return { ...task, taskId: task.taskId || interactionId, videoId: task.videoId || interactionId };
  }
}
