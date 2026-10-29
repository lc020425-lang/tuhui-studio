import { useUserStore } from '../store';
import type { TaskView } from '../api/tasks';

export interface AssetDraft {
  imageDataUrl: string;
  prompt: string;
  model?: string;
  width?: number;
  height?: number;
  sourceRef?: TaskView['sourceRef'];
}
let pending: { owner: string; target: 'mask' | 'video'; draft: AssetDraft } | null = null;
export function handOffAsset(owner: string, target: 'mask' | 'video', draft: AssetDraft): void { pending = { owner, target, draft }; }
export function takeAssetDraft(owner: string, target: 'mask' | 'video'): AssetDraft | null {
  if (!pending || pending.owner !== owner || pending.target !== target) return null;
  const draft = pending.draft; pending = null;
  return draft;
}
useUserStore.subscribe((state, previous) => { if (state.userId !== previous.userId || state.token !== previous.token) pending = null; });
