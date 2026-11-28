import { apiClient } from '../../core/http/client';
import type { VideoGenerationMode } from '../../api';

export interface VideoDirectorPayload {
  idea?: string;
  mode?: VideoGenerationMode;
  model?: string;
  duration?: number;
  aspectRatio?: string;
  generateAudio?: boolean;
  referenceImageUrl?: string;
}

export interface VideoDirectorScript {
  prompt: string;
  negativePrompt: string;
  cameraSummary: string;
  soundDesign: string;
  suggestedDuration: number;
}

export const requestVideoDirectorScript = (payload: VideoDirectorPayload) =>
  apiClient.post<VideoDirectorScript>('/videos/director-script', payload, { timeout: 55_000 }).then(response => response.data);
