export function getUserScopedStorageKey(baseName: string, userId: string | null): string | null {
  const owner = userId?.trim();
  return owner ? `${baseName}:account:${encodeURIComponent(owner)}` : null;
}
