export type GeminiAspectRatio =
  | '1:1' | '4:5' | '5:4' | '3:4' | '4:3' | '2:3' | '3:2' | '9:16' | '16:9' | '21:9'
  | '1:4' | '4:1' | '1:8' | '8:1';

export type GeminiImageSize = '1K' | '2K' | '4K';

export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export type GeminiReferenceRole = 'reference' | 'subject' | 'character' | 'style' | 'scene' | 'layout';

export interface GeminiGroundingSource {
  title: string;
  uri: string;
}

export interface GeminiGroundingMetadata {
  webSearchQueries: string[];
  sources: GeminiGroundingSource[];
}

export interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
}

export interface GeminiStudioModelOption {
  provider: string;
  providerLabel: string;
  model: string;
  badge: string;
  maxReferences: number;
  supportedRatios: GeminiAspectRatio[];
  supportedSizes: GeminiImageSize[];
  supportsThinking: boolean;
  supportsGoogleSearch: boolean;
  supportsMultiTurn: boolean;
  deprecated: boolean;
  recommendedReplacement?: string;
}

export interface GeminiStudioSessionView {
  id: string;
  title: string;
  provider: string;
  providerLabel: string;
  model: string;
  modelBadge: string;
  aspectRatio: GeminiAspectRatio;
  imageSize: GeminiImageSize;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  coverUrl: string | null;
}

export interface GeminiStudioReferenceView {
  url: string;
  role: GeminiReferenceRole;
  label?: string;
}

export interface GeminiStudioTurnView {
  id: string;
  parentTurnId: string | null;
  position: number;
  userText: string;
  references: GeminiStudioReferenceView[];
  generationId: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed';
  phase: 'request' | 'generate' | 'download' | null;
  timings: Partial<Record<'request' | 'generate' | 'download', number>> | null;
  imageUrl: string | null;
  thumbnailUrl: string | null;
  outputWidth: number | null;
  outputHeight: number | null;
  durationMs: number | null;
  modelText: string;
  thoughtText: string;
  grounding: GeminiGroundingMetadata | null;
  usage: GeminiUsageMetadata | null;
  thinkingLevel: GeminiThinkingLevel | null;
  includeThoughts: boolean;
  googleSearch: boolean;
  systemInstruction: string;
  negativePrompt: string;
  seed: number | null;
  error: string;
  kept?: boolean;
  aspectRatio: GeminiAspectRatio;
  imageSize: GeminiImageSize;
  createdAt: string;
  completedAt: string | null;
}

export interface GeminiStudioSessionDetail {
  session: GeminiStudioSessionView;
  turns: GeminiStudioTurnView[];
}

export interface LocalStudioReference {
  localId: string;
  name: string;
  previewUrl: string;
  dataUrl: string;
  referenceId?: string;
  uploading?: boolean;
  role: GeminiReferenceRole;
  label: string;
}

export interface SubmitGeminiStudioTurnPayload {
  text: string;
  negativePrompt?: string;
  systemInstruction?: string;
  parentTurnId?: string | null;
  references?: Array<{
    referenceId?: string;
    dataUrl?: string;
    role?: GeminiReferenceRole;
    label?: string;
  }>;
  aspectRatio?: GeminiAspectRatio;
  imageSize?: GeminiImageSize;
  thinkingLevel?: GeminiThinkingLevel;
  includeThoughts?: boolean;
  googleSearch?: boolean;
  seed?: number | null;
  idempotencyKey?: string;
}
