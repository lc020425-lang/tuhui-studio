import { afterEach, describe, expect, it, vi } from 'vitest';
import { getProvider, isSupportedProvider, normalizeProviderName, resolveProviderApiKey, supportedProviderNames } from '../src/services/aiProviders';

afterEach(() => vi.unstubAllEnvs());

describe('image provider public registry', () => {
  it('preserves ordered names, singleton instances and the xai alias', () => {
    expect(supportedProviderNames).toEqual(['aicat', 'doubao', 'gemini', 'grok', 'openai']);
    expect(Object.isFrozen(supportedProviderNames)).toBe(true);
    for (const name of supportedProviderNames) {
      expect(getProvider(` ${name.toUpperCase()} `)).toBe(getProvider(name));
      expect(isSupportedProvider(name)).toBe(true);
    }
    expect(getProvider(' XAI ')).toBe(getProvider('grok'));
    expect(normalizeProviderName(' XAI ')).toBe('grok');
  });

  it.each(['constructor', '__proto__', 'toString', 'valueOf', 'missing-provider'])('rejects nonregistered name %s consistently', name => {
    expect(isSupportedProvider(name)).toBe(false);
    expect(() => getProvider(name)).toThrow(`Unknown AI provider: ${name}`);
  });

  it('keeps the Aicat environment override isolated from all other providers', () => {
    vi.stubEnv('AICAT_API_KEY', ' fixture-override ');
    expect(resolveProviderApiKey(' AICAT ', ' configured ')).toBe('fixture-override');
    expect(resolveProviderApiKey('openai', ' configured ')).toBe('configured');
    vi.stubEnv('AICAT_API_KEY', '  ');
    expect(resolveProviderApiKey('aicat', ' configured ')).toBe('configured');
  });
});
