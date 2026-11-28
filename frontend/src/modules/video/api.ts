import { apiClient as api } from '../../core/http/client';

export type VideoAcceptanceState = 'not_submitted' | 'submitting' | 'accepted' | 'unknown_acceptance' | 'reconciled' | 'rejected';
export type VideoGenerationMode = 'text' | 'image' | 'first_last' | 'reference' | 'edit' | 'extend' | 'keyframes';
export type VideoGenerationStatus = 'queued' | 'in_progress' | 'completed' | 'failed';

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
  sourceVideoUrl?: string;
  keyframeUrls?: string[];
  width?: number;
  height?: number;
  duration?: number;
  aspectRatio?: string;
  resolution?: '360p' | '480p' | '720p' | '1080p' | '4k';
  generateAudio?: boolean;
  cameraFixed?: boolean;
  previousInteractionId?: string;
  stripAudio?: boolean;
  numFrames?: number;
  frameRate?: number;
  numInferenceSteps?: number;
  seed?: number;
}

export const createVideoGeneration = (data: CreateVideoGenerationPayload) =>
  api.post<VideoGeneration>('/videos', data).then(r => r.data);

export const getVideoGenerations = (limit = 30) =>
  api.get<{ items: VideoGeneration[] }>('/videos', { params: { limit } }).then(r => r.data);

export const getVideoGeneration = (id: string) =>
  api.get<VideoGeneration>(`/videos/${encodeURIComponent(id)}`).then(r => r.data);

export const deleteVideoGeneration = (id: string) =>
  api.delete<{ success: boolean }>(`/videos/${encodeURIComponent(id)}`).then(r => r.data);

export interface HostedVideoImage {
  url: string;
  width: number | null;
  height: number | null;
}

export const uploadVideoImage = (data: { image: string; name?: string }) =>
  api.post<HostedVideoImage>('/videos/images', data).then(r => r.data);

export interface HostedVideoSource {
  url: string;
  mimeType: string;
  sizeBytes: number;
}

export const uploadVideoSource = (data: { video: string; name?: string }) =>
  api.post<HostedVideoSource>('/videos/source-video', data).then(r => r.data);
