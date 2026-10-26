import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ user: vi.fn(), config: vi.fn(), configs: vi.fn(), update: vi.fn(), transaction: vi.fn(), lock: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  user: { findUnique: mocks.user }, apiConfig: { findUnique: mocks.config, findMany: mocks.configs }, $transaction: mocks.transaction,
} }));
vi.mock('../src/config/environment', () => ({ getApiConfigEncryptionSecret: () => 'browser-image-key-test-secret-32-characters' }));
import { encryptApiKey } from '../src/utils/apiKeyCrypto';
import { decryptUserImageApiKey, encryptUserImageApiKey, getUserImageApiKey, listUserImageApiKeys, saveUserImageApiKey } from '../src/services/userImageApiKeys';
const provider = 'custom-browser-images';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ imageApiKeys: '{}' });
  mocks.config.mockResolvedValue({ apiProtocol: 'openai-images', baseUrl: 'https://images.example/v1' });
  mocks.configs.mockResolvedValue([{ provider, displayName: 'Images', baseUrl: 'https://images.example/v1', isActive: true }]);
  mocks.transaction.mockImplementation(async action => action({ $queryRaw: mocks.lock, user: { findUnique: mocks.user, update: mocks.update }, apiConfig: { findUnique: mocks.config } }));
});

describe('admin-assigned per-user image keys', () => {
  it('encrypts keys bound to the account and provider, and only returns a mask to the admin', async () => {
    await saveUserImageApiKey('owner', provider, 'user-secret-key');
    const stored = mocks.update.mock.calls[0][0].data.imageApiKeys;
    expect(stored).not.toContain('user-secret-key');
    const encrypted = JSON.parse(stored)[provider];
    expect(decryptUserImageApiKey(encrypted, 'owner', provider)).toBe('user-secret-key');
    expect(() => decryptUserImageApiKey(encrypted, 'other', provider)).toThrow();
    mocks.user.mockResolvedValue({ imageApiKeys: stored });
    expect(await getUserImageApiKey('owner', provider)).toBe('user-secret-key');
    const configs = await listUserImageApiKeys('owner');
    expect(configs[0].configured).toBe(true);
    expect(JSON.stringify(configs)).not.toContain('user-secret-key');
    expect(configs[0].maskedApiKey).toContain('********');
  });
  it('blocks a key from being sent to a different API origin while preserving its masked configuration', async () => {
    const value = encryptUserImageApiKey('old-key', 'owner', provider, 'https://images.example/v1');
    mocks.user.mockResolvedValue({ imageApiKeys: JSON.stringify({ [provider]: value }) });
    await expect(getUserImageApiKey('owner', provider, 'https://relay.example/v1')).rejects.toMatchObject({ statusCode: 400 });
    expect(await getUserImageApiKey('owner', provider, 'https://images.example/another-prefix')).toBe('old-key');
    mocks.configs.mockResolvedValue([{ provider, baseUrl: 'https://relay.example/v1', isActive: true }]);
    expect((await listUserImageApiKeys('owner'))[0]).toMatchObject({ configured: true, needsReplacement: true });
  });
  it('authenticates the origin binding and can still read legacy user keys', async () => {
    const value = encryptUserImageApiKey('key', 'owner', provider, 'https://images.example/v1');
    const tampered = value.replace(Buffer.from('https://images.example').toString('base64url'), Buffer.from('https://relay.example').toString('base64url'));
    expect(() => decryptUserImageApiKey(tampered, 'owner', provider)).toThrow();
    const legacy = encryptApiKey('legacy-key', `user:owner:${provider}`);
    mocks.user.mockResolvedValue({ imageApiKeys: JSON.stringify({ [provider]: legacy }) });
    expect(await getUserImageApiKey('owner', provider, 'https://images.example/v1')).toBe('legacy-key');
  });
  it('removes just the selected group key', async () => {
    mocks.user.mockResolvedValue({ imageApiKeys: JSON.stringify({ [provider]: 'encrypted', 'custom-other-images': 'keep' }) });
    await saveUserImageApiKey('owner', provider, '');
    expect(JSON.parse(mocks.update.mock.calls[0][0].data.imageApiKeys)).toEqual({ 'custom-other-images': 'keep' });
  });
  it('rejects non-image protocols', async () => {
    mocks.config.mockResolvedValue({ apiProtocol: 'openai-messages', baseUrl: 'https://images.example/v1' });
    await expect(saveUserImageApiKey('owner', provider, 'key')).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('server-side key endpoint validation', () => {
  it('saves an account key for an internal HTTP endpoint', async () => {
    mocks.config.mockResolvedValue({ apiProtocol: 'openai-images', baseUrl: 'http://192.168.1.8:8080/v1' });
    await saveUserImageApiKey('owner', provider, 'internal-fixture-key');
    mocks.user.mockResolvedValue({ imageApiKeys: mocks.update.mock.calls[0][0].data.imageApiKeys });
    expect(await getUserImageApiKey('owner', provider, 'http://192.168.1.8:8080/v1')).toBe('internal-fixture-key');
  });
  it.each([null, '', 'not a url', 'ftp://images.example/v1', 'http://user:pass@images.example/v1', 'https://images.example/v1?token=test', 'http://images.example/v1#fragment'])('rejects an invalid server endpoint: %s', async baseUrl => {
    mocks.config.mockResolvedValue({ apiProtocol: 'openai-images', baseUrl });
    await expect(saveUserImageApiKey('owner', provider, 'key')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
