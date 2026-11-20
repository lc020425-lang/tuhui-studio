import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/environment', () => ({
  getApiConfigEncryptionSecret: () => 'synthetic-encryption-fixture-not-a-deployment-key',
}));

import { decryptApiKey, decryptProxyUrl, encryptApiKey, encryptProxyUrl, maskApiKey } from '../src/utils/apiKeyCrypto';

describe('API configuration AES-GCM authentication', () => {
  it.each([
    ['API key', encryptApiKey, decryptApiKey],
    ['proxy URL', encryptProxyUrl, decryptProxyUrl],
  ] as const)('round trips %s with a 16 byte authentication tag', (_name, encrypt, decrypt) => {
    const encrypted = encrypt('noncredential-test-value', 'fixture-provider');
    expect(Buffer.from(encrypted.split(':')[3], 'base64url')).toHaveLength(16);
    expect(decrypt(encrypted, 'fixture-provider')).toBe('noncredential-test-value');
    expect(() => decrypt(encrypted, 'another-provider')).toThrow(/Unable to decrypt/);
  });

  it.each([4, 8, 12, 15])('rejects a valid tag truncated to %i bytes', length => {
    const parts = encryptApiKey('noncredential-test-value', 'fixture-provider').split(':');
    parts[3] = Buffer.from(parts[3], 'base64url').subarray(0, length).toString('base64url');
    expect(() => decryptApiKey(parts.join(':'), 'fixture-provider')).toThrow(/Unable to decrypt/);
  });

  it('binds API key and proxy ciphertext to different fields', () => {
    const encrypted = encryptProxyUrl('noncredential-test-value', 'fixture-provider');
    expect(() => decryptApiKey(encrypted, 'fixture-provider')).toThrow(/Unable to decrypt/);
  });

  it('never leaks full short API keys (5-8 chars) when masking', () => {
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('1234')).toBe('********');
    expect(maskApiKey('12345')).toBe('********');
    expect(maskApiKey('abcdefgh')).toBe('********');
    expect(maskApiKey('abcdefghi')).toBe('ab********hi');
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-1********abcd');
  });
});
