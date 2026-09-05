import { describe, expect, it } from 'vitest';
import {
  composeProxyUrl,
  isLoopbackUrl,
  isSupportedProxyUrl,
} from '../src/services/aiProviders/proxyFetch';

describe('outbound proxy helpers', () => {
  it('accepts socks5h and http proxy URLs without a path', () => {
    expect(isSupportedProxyUrl('socks5h://45.78.68.251:10808')).toBe(true);
    expect(isSupportedProxyUrl('http://127.0.0.1:7890')).toBe(true);
    expect(isSupportedProxyUrl('socks5h://host:1080/path')).toBe(false);
  });

  it('keeps loopback destinations off the proxy', () => {
    expect(isLoopbackUrl('http://127.0.0.1:8787/proxy/codex/v1')).toBe(true);
    expect(isLoopbackUrl('https://api.ipify.org')).toBe(false);
  });

  it('composes username and password into the proxy URL', () => {
    expect(composeProxyUrl('socks5h://45.78.68.251:10808', 'alice', 'secret'))
      .toBe('socks5h://alice:secret@45.78.68.251:10808');
  });
});
