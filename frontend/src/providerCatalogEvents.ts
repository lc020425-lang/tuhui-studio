const PROVIDER_CATALOG_EVENT = 'ai-drawing:provider-catalog-updated';
const PROVIDER_CATALOG_STORAGE_KEY = 'ai-drawing:provider-catalog-version';

export function notifyProviderCatalogUpdated(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(PROVIDER_CATALOG_EVENT));
  try {
    window.localStorage.setItem(
      PROVIDER_CATALOG_STORAGE_KEY,
      `${Date.now()}:${Math.random().toString(36).slice(2)}`,
    );
  } catch {
    // The current tab still receives the in-page event when storage is unavailable.
  }
}

export function subscribeProviderCatalogUpdates(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;

  const handleStorage = (event: StorageEvent) => {
    if (event.key === PROVIDER_CATALOG_STORAGE_KEY) callback();
  };
  window.addEventListener(PROVIDER_CATALOG_EVENT, callback);
  window.addEventListener('storage', handleStorage);
  window.addEventListener('focus', callback);

  return () => {
    window.removeEventListener(PROVIDER_CATALOG_EVENT, callback);
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener('focus', callback);
  };
}
