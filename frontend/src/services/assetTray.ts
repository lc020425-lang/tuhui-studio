import { useCallback, useSyncExternalStore } from 'react';
import { useUserStore } from '../store';

export interface TrayAssetItem {
  id: string;
  kind: 'image' | 'video';
  url: string;
  thumbnailUrl?: string;
  prompt: string;
  sourceStudio: string;
  width?: number;
  height?: number;
  createdAt: string;
}

const MAX_TRAY_ITEMS = 24;
const listeners = new Set<() => void>();

function storageKey(userId: string | null): string {
  return `tuhui:asset-tray:v1:${userId || 'guest'}`;
}

export function readTrayItems(userId: string | null = useUserStore.getState().userId): TrayAssetItem[] {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is TrayAssetItem =>
        Boolean(item && typeof item === 'object' && typeof (item as TrayAssetItem).url === 'string'),
    );
  } catch {
    return [];
  }
}

function writeTrayItems(items: TrayAssetItem[], userId: string | null = useUserStore.getState().userId): void {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(items.slice(0, MAX_TRAY_ITEMS)));
  } catch {
    // Ignore storage quota overflow for large inline data URLs
  }
  listeners.forEach(fn => fn());
}

export function pinAssetToTray(
  input: Omit<TrayAssetItem, 'id' | 'createdAt'> & { id?: string },
  userId: string | null = useUserStore.getState().userId,
): { added: boolean; item: TrayAssetItem } {
  const current = readTrayItems(userId);
  const existing = current.find(entry => entry.url === input.url);
  if (existing) {
    return { added: false, item: existing };
  }
  const item: TrayAssetItem = {
    id: input.id || `tray-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind: input.kind,
    url: input.url,
    thumbnailUrl: input.thumbnailUrl || (input.kind === 'image' ? input.url : undefined),
    prompt: input.prompt || '',
    sourceStudio: input.sourceStudio,
    width: input.width,
    height: input.height,
    createdAt: new Date().toISOString(),
  };
  writeTrayItems([item, ...current], userId);
  return { added: true, item };
}

export function unpinAssetFromTray(idOrUrl: string, userId: string | null = useUserStore.getState().userId): void {
  const current = readTrayItems(userId);
  writeTrayItems(
    current.filter(entry => entry.id !== idOrUrl && entry.url !== idOrUrl),
    userId,
  );
}

export function clearAssetTray(userId: string | null = useUserStore.getState().userId): void {
  writeTrayItems([], userId);
}

export interface TrayInjectEventDetail {
  items: TrayAssetItem[];
}

const TRAY_INJECT_EVENT = 'tuhui:tray-inject';
const TRAY_OPEN_EVENT = 'tuhui:tray-open';

export function dispatchTrayInject(items: TrayAssetItem[]): void {
  if (typeof window === 'undefined' || !items.length) return;
  window.dispatchEvent(new CustomEvent<TrayInjectEventDetail>(TRAY_INJECT_EVENT, { detail: { items } }));
}

export function subscribeTrayInject(handler: (items: TrayAssetItem[]) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<TrayInjectEventDetail>).detail;
    if (detail?.items?.length) handler(detail.items);
  };
  window.addEventListener(TRAY_INJECT_EVENT, listener);
  return () => window.removeEventListener(TRAY_INJECT_EVENT, listener);
}

export function requestOpenAssetTray(open = true): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<{ open: boolean }>(TRAY_OPEN_EVENT, { detail: { open } }));
}

export function subscribeAssetTrayOpen(handler: (open: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ open: boolean }>).detail;
    handler(Boolean(detail?.open));
  };
  window.addEventListener(TRAY_OPEN_EVENT, listener);
  return () => window.removeEventListener(TRAY_OPEN_EVENT, listener);
}

const EMPTY_TRAY: TrayAssetItem[] = [];
let traySnapshotCache: { key: string; raw: string | null; items: TrayAssetItem[] } = {
  key: '',
  raw: null,
  items: EMPTY_TRAY,
};

function getTraySnapshot(userId: string | null): TrayAssetItem[] {
  const key = storageKey(userId);
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return EMPTY_TRAY;
  }
  if (traySnapshotCache.key === key && traySnapshotCache.raw === raw) {
    return traySnapshotCache.items;
  }
  const parsed = raw ? readTrayItems(userId) : EMPTY_TRAY;
  traySnapshotCache = { key, raw, items: parsed };
  return parsed;
}

function subscribeTrayStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAssetTray() {
  const userId = useUserStore(state => state.userId);
  const items = useSyncExternalStore(
    subscribeTrayStore,
    () => getTraySnapshot(userId),
    () => EMPTY_TRAY,
  );

  const pin = useCallback(
    (input: Omit<TrayAssetItem, 'id' | 'createdAt'> & { id?: string }) => pinAssetToTray(input, userId),
    [userId],
  );
  const unpin = useCallback((idOrUrl: string) => unpinAssetFromTray(idOrUrl, userId), [userId]);
  const clear = useCallback(() => clearAssetTray(userId), [userId]);
  const isPinned = useCallback((url: string) => items.some(entry => entry.url === url), [items]);

  return { items, pin, unpin, clear, isPinned };
}
