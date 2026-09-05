import { describe, expect, it } from 'vitest';
import {
  applyPromptLibraryFetchProxy,
  DEFAULT_PROMPT_LIBRARY_FETCH_PROXY_PREFIX,
  defaultPromptLibraryFetchProxy,
  normalizePromptLibraryFetchProxy,
} from '../src/services/promptLibrary';

const githubRaw = 'https://raw.githubusercontent.com/yukkcat/image-prompts/main/dist/sources/banana-prompt-quicker.json';
const customSource = 'https://example.com/prompts.json';

describe('prompt library GitHub fetch proxy', () => {
  it('defaults to disabled ghfast prefix', () => {
    expect(defaultPromptLibraryFetchProxy()).toEqual({
      enabled: false,
      prefix: DEFAULT_PROMPT_LIBRARY_FETCH_PROXY_PREFIX,
    });
  });

  it('normalizes prefix trailing slash and ignores invalid URLs', () => {
    expect(normalizePromptLibraryFetchProxy({ enabled: true, prefix: 'https://ghfast.top' })).toEqual({
      enabled: true,
      prefix: 'https://ghfast.top/',
    });
    expect(normalizePromptLibraryFetchProxy({ enabled: 'yes', prefix: 'not-a-url' })).toEqual({
      enabled: false,
      prefix: DEFAULT_PROMPT_LIBRARY_FETCH_PROXY_PREFIX,
    });
  });

  it('rewrites GitHub raw URLs when enabled and leaves other hosts unchanged', () => {
    const proxy = { enabled: true, prefix: 'https://ghfast.top/' };
    expect(applyPromptLibraryFetchProxy(githubRaw, proxy)).toBe(`https://ghfast.top/${githubRaw}`);
    expect(applyPromptLibraryFetchProxy(customSource, proxy)).toBe(customSource);
    expect(applyPromptLibraryFetchProxy(githubRaw, { enabled: false, prefix: 'https://ghfast.top/' })).toBe(githubRaw);
  });

  it('does not double-prefix an already proxied URL', () => {
    const proxy = { enabled: true, prefix: 'https://ghfast.top/' };
    const already = `https://ghfast.top/${githubRaw}`;
    expect(applyPromptLibraryFetchProxy(already, proxy)).toBe(already);
  });
});
