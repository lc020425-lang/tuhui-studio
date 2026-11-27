import { apiClient as api } from '../../core/http/client';
import type {
  GeminiAspectRatio,
  GeminiImageSize,
  GeminiStudioModelOption,
  GeminiStudioSessionDetail,
  GeminiStudioSessionView,
  GeminiStudioTurnView,
  SubmitGeminiStudioTurnPayload,
} from './types';

export async function getGeminiStudioModels(): Promise<GeminiStudioModelOption[]> {
  const { data } = await api.get<{ models: GeminiStudioModelOption[] }>('/gemini-studio/models');
  return data.models || [];
}

export async function listGeminiStudioSessions(): Promise<GeminiStudioSessionView[]> {
  const { data } = await api.get<{ sessions: GeminiStudioSessionView[] }>('/gemini-studio/sessions');
  return data.sessions || [];
}

export async function createGeminiStudioSession(payload: {
  provider: string;
  model: string;
  title?: string;
  aspectRatio?: GeminiAspectRatio;
  imageSize?: GeminiImageSize;
}): Promise<GeminiStudioSessionView> {
  const { data } = await api.post<{ session: GeminiStudioSessionView }>('/gemini-studio/sessions', payload);
  return data.session;
}

export async function getGeminiStudioSession(sessionId: string): Promise<GeminiStudioSessionDetail> {
  const { data } = await api.get<GeminiStudioSessionDetail>(`/gemini-studio/sessions/${sessionId}`);
  return data;
}

export async function updateGeminiStudioSession(
  sessionId: string,
  payload: {
    title?: string;
    provider?: string;
    model?: string;
    aspectRatio?: GeminiAspectRatio;
    imageSize?: GeminiImageSize;
  },
): Promise<GeminiStudioSessionView> {
  const { data } = await api.patch<{ session: GeminiStudioSessionView }>(`/gemini-studio/sessions/${sessionId}`, payload);
  return data.session;
}

export async function deleteGeminiStudioSession(sessionId: string): Promise<void> {
  await api.delete(`/gemini-studio/sessions/${sessionId}`);
}

export async function stageGeminiStudioReference(imageDataUrl: string): Promise<{ id: string }> {
  const { data } = await api.post<{ id: string }>('/gemini-studio/references', { image: imageDataUrl });
  return data;
}

export async function submitGeminiStudioTurn(
  sessionId: string,
  payload: SubmitGeminiStudioTurnPayload,
): Promise<GeminiStudioTurnView> {
  const { data } = await api.post<{ turn: GeminiStudioTurnView }>(
    `/gemini-studio/sessions/${sessionId}/turns`,
    payload,
  );
  return data.turn;
}

export async function getGeminiStudioTurn(
  sessionId: string,
  turnId: string,
): Promise<GeminiStudioTurnView> {
  const { data } = await api.get<{ turn: GeminiStudioTurnView }>(
    `/gemini-studio/sessions/${sessionId}/turns/${turnId}`,
  );
  return data.turn;
}
