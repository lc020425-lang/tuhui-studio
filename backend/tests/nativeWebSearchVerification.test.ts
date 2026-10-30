import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ find: vi.fn(), update: vi.fn(), chat: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: { apiConfig: { findUnique: mocks.find, updateMany: mocks.update } } }));
vi.mock('../src/utils/apiKeyCrypto', () => ({ decryptApiKey: () => 'fixture-key' }));
vi.mock('../src/services/languageClient', () => ({ requestLanguageChat: mocks.chat }));
import { completedNativeSearch, verifyNativeWebSearch } from '../src/services/nativeWebSearchVerification';
const evidence = { status: 'completed', output: [{ type: 'web_search_call', status: 'completed', action: { type: 'search' } }] };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.find.mockResolvedValue({ provider: 'custom-test', isActive: true, models: '["grok-test"]',
    apiProtocol: 'openai-responses', apiKey: 'encrypted', baseUrl: 'https://provider.invalid/v1',
    capabilities: JSON.stringify({ 'grok-test': { text: true, nativeWebSearch: true } }),
    capabilityVerification: '{}', updatedAt: new Date('2026-10-30T00:00:00Z') });
  mocks.chat.mockResolvedValue({ ok: true, status: 200, content: 'W3C', payload: evidence });
  mocks.update.mockResolvedValue({ count: 1 });
});
describe('explicit native search verification', () => {
  it('does not accept citations, failed responses or unfinished calls as search evidence', () => {
    for (const payload of [null, { output: [] }, { status: 'completed', output: [{ type: 'url_citation', url: 'https://w3.org' }] },
      { ...evidence, status: 'incomplete' }, { status: 'completed', output: [{ type: 'web_search_call', status: 'in_progress', action: { type: 'search' } }] }]) {
      expect(completedNativeSearch(payload)).toBe(false);
    }
    expect(completedNativeSearch(evidence)).toBe(true);
  });
  it('records actual successful evidence only for the unchanged saved configuration', async () => {
    expect(await verifyNativeWebSearch('custom-test', 'grok-test')).toMatchObject({ status: 'verified', checkedActions: ['web_search'] });
    expect(mocks.chat).toHaveBeenCalledWith(expect.objectContaining({ webSearch: 'required' }));
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ where: { provider: 'custom-test', updatedAt: new Date('2026-10-30T00:00:00Z') } }));
  });
  it('retains the previous verification when the provider returns no search proof', async () => {
    mocks.chat.mockResolvedValue({ ok: true, status: 200, content: 'just text', payload: { status: 'completed', output: [] } });
    await expect(verifyNativeWebSearch('custom-test', 'grok-test')).rejects.toThrow('未收到已完成');
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it('rejects a configuration changed during the paid request without overwriting it', async () => {
    mocks.update.mockResolvedValue({ count: 0 });
    await expect(verifyNativeWebSearch('custom-test', 'grok-test')).rejects.toThrow('配置已改变');
  });
  it('does not probe an unknown model', async () => {
    await expect(verifyNativeWebSearch('custom-test', 'not-saved')).rejects.toThrow('请先保存该模型');
    expect(mocks.chat).not.toHaveBeenCalled();
  });
});
