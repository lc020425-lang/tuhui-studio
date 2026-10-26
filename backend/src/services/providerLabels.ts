const BUILTIN_PROVIDER_NAMES: Record<string, string> = {
  openai: 'OpenAI', gemini: 'Google Gemini', grok: 'Grok', doubao: '豆包', aicat: 'AICat',
};

/** Public labels only: never include provider credentials or connection settings. */
export function readableProviderName(provider: string, displayName?: string | null): string {
  const name = displayName?.trim();
  if (name && name !== provider) return name;
  if (BUILTIN_PROVIDER_NAMES[provider]) return BUILTIN_PROVIDER_NAMES[provider];
  if (provider.startsWith('custom-')) return '自定义供应商 · ' + provider.slice(-6);
  return provider || '未知供应商';
}
