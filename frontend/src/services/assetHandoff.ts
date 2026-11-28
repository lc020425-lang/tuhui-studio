import { useUserStore } from '../store';
import type { TaskView } from '../api/tasks';

export type AssetHandoffTarget = 'mask' | 'video' | 'workspace' | 'gemini-studio' | 'compress';
export type AssetVideoHandoffMode = 'image' | 'first_last' | 'reference' | 'edit' | 'extend';

export interface AssetDraft {
  imageDataUrl: string;
  imageDataUrls?: string[];
  videoUrl?: string;
  videoMode?: AssetVideoHandoffMode;
  preferredGeminiRole?: 'subject' | 'character' | 'style' | 'scene' | 'layout';
  prompt: string;
  model?: string;
  width?: number;
  height?: number;
  sourceRef?: TaskView['sourceRef'];
}
let pending: { owner: string; target: AssetHandoffTarget; draft: AssetDraft } | null = null;
export function handOffAsset(owner: string, target: AssetHandoffTarget, draft: AssetDraft): void { pending = { owner, target, draft }; }
export function takeAssetDraft(owner: string, target: AssetHandoffTarget): AssetDraft | null {
  if (!pending || pending.owner !== owner || pending.target !== target) return null;
  const draft = pending.draft; pending = null;
  return draft;
}
useUserStore.subscribe?.((state, previous) => { if (state.userId !== previous.userId || state.token !== previous.token) pending = null; });
