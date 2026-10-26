import type { ImageAspectRatio, PublicProvider } from '../api';

export interface MaskEditHandoff { dataUrl: string; title: string; canvasId?: string }
let handoff: { owner: string; image: MaskEditHandoff } | null = null;
export function handOffToMaskEdit(owner: string, image: MaskEditHandoff): void { handoff = { owner, image }; }
export function takeMaskEditHandoff(owner: string): MaskEditHandoff | null {
  if (!handoff) return null;
  const current = handoff;
  handoff = null;
  return current.owner === owner ? current.image : null;
}

export function maskEditingProviders(providers: PublicProvider[]): PublicProvider[] {
  return providers.map(provider => ({ ...provider, models: provider.models.filter(model => provider.capabilities?.[model]?.imageToImage === true) })).filter(provider => provider.models.length > 0);
}
export type ImageAspectRatioRequest = { aspectRatio: ImageAspectRatio; customAspectRatio?: never } | { customAspectRatio: string; aspectRatio?: never };

export function reducedImageAspectRatio(width: number, height: number): string | null {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return null;
  let divisor = width; let remainder = height;
  while (remainder) { const next = divisor % remainder; divisor = remainder; remainder = next; }
  const w = width / divisor; const h = height / divisor;
  return w <= 1000 && h <= 1000 && w / h >= 1 / 3 && w / h <= 3 ? w + ':' + h : null;
}

export function maskEditAspectRatio(width: number, height: number, ratios: readonly ImageAspectRatio[]): ImageAspectRatioRequest {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) throw new Error('无法读取蒙版原图尺寸');
  if (!ratios.length) throw new Error('当前模型没有可用的出图比例');
  const customAspectRatio = reducedImageAspectRatio(width, height);
  if (customAspectRatio) return { customAspectRatio };
  const target = width / height;
  const aspectRatio = ratios.reduce((closest, next) => {
    const difference = (ratio: string) => { const [w, h] = ratio.split(':').map(Number); return Math.abs(Math.log((w / h) / target)); };
    return difference(next) < difference(closest) ? next : closest;
  });
  return { aspectRatio };
}

export interface MaskEditTask {
  id: string;
  prompt: string;
  sourceName: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  imageUrl: string;
  thumbnailUrl?: string;
  error?: string;
  kept?: boolean;
  createdAt: string;
}
const historyKey = (owner: string) => 'tuhui:mask-edit-history:' + encodeURIComponent(owner);
export function readMaskEditHistory(owner: string): MaskEditTask[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(historyKey(owner)) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((task): task is MaskEditTask => Boolean(task) && typeof task === 'object'
      && typeof task.id === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(task.id)
      && typeof task.prompt === 'string' && typeof task.imageUrl === 'string'
      && ['pending', 'running', 'completed', 'failed'].includes(task.status)).slice(0, 20);
  } catch { return []; }
}
export function writeMaskEditHistory(owner: string, tasks: MaskEditTask[]): void {
  try { localStorage.setItem(historyKey(owner), JSON.stringify(tasks.slice(0, 20))); } catch { /* Generated images remain in the server asset history. */ }
}
