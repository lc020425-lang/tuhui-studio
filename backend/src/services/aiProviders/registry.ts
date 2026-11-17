import type { AIProvider } from './types';

export interface ImageProviderRegistration {
  name: string;
  aliases?: readonly string[];
  create: () => AIProvider;
}

/** Build-time registration only. Configuration, credentials and task state live elsewhere. */
export function createImageProviderRegistry(declarations: readonly ImageProviderRegistration[]) {
  const canonicalNames = new Map<string, string>();
  const entries = declarations.map(entry => ({ ...entry, aliases: [...(entry.aliases ?? [])] }));
  for (const entry of entries) {
    if (typeof entry.create !== 'function') throw new Error(`Missing image provider factory: ${entry.name}`);
    for (const key of [entry.name, ...entry.aliases]) {
      if (!/^[a-z][a-z0-9-]*$/.test(key) || canonicalNames.has(key)) {
        throw new Error(`Invalid or duplicate image provider name: ${key}`);
      }
      canonicalNames.set(key, entry.name);
    }
  }
  // Validate every declaration before invoking a factory. Keep one instance per provider.
  const providers = new Map(entries.map(entry => [entry.name, entry.create()]));
  const normalize = (name: string): string => {
    const key = name.trim().toLowerCase();
    return canonicalNames.get(key) ?? key;
  };
  return Object.freeze({
    names: Object.freeze(entries.map(entry => entry.name)),
    normalize,
    has(name: string): boolean {
      return typeof name === 'string' && providers.has(normalize(name));
    },
    get(name: string): AIProvider {
      const provider = providers.get(normalize(name));
      if (!provider) throw new Error(`Unknown AI provider: ${name}`);
      return provider;
    },
  });
}
