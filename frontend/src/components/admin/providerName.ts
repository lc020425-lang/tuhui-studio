/** The API supplies configured names; older records still get a readable fallback. */
export function providerName(provider: string, label?: string | null): string {
  if (label?.trim() && label !== provider) return label.trim();
  if (provider.startsWith('custom-')) return '自定义供应商 · ' + provider.slice(-6);
  return provider || '未知供应商';
}
