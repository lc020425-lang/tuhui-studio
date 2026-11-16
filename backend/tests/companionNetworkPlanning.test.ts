import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ config: vi.fn(), resolve: vi.fn(), stream: vi.fn(), research: vi.fn(), hydrate: vi.fn() }));
vi.mock('../src/services/languageModelConfig', () => ({ loadLanguageModelConfig: mocks.config, resolveLanguageModel: mocks.resolve, languageModelLabel: () => 'fixture' }));
vi.mock('../src/services/agent/provider-stream', () => ({ streamLanguageChat: mocks.stream }));
vi.mock('../src/services/agent/web-research', () => ({ researchWebForAgent: mocks.research }));
vi.mock('../src/services/chatAttachments', () => ({ hydrateAttachmentMessages: mocks.hydrate, parseAttachmentIds: (ids: string[]) => ids || [] }));
import { answerCompanion, companionWebQuery } from '../src/services/companionChat';

const image = 'data:image/png;base64,AA==';
const provider = { provider: 'fixture', selection: 'fixture', model: 'vision', apiProtocol: 'openai-responses', multimodal: true, baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture-only', capabilities: { nativeWebSearch: true, maxToolCalls: 3 }, capabilityVerification: { status: 'verified', protocol: 'openai-responses', verifiedAt: '2026-11-03T00:00:00Z', checkedActions: ['web_search'] } };
const searchMarker = '<<<WEB_SEARCH\n{"query":"最新杯子设计资料"}\n>>>';
const result = (content: string) => ({ ok: true, status: 200, content, degraded: false });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.config.mockResolvedValue({ model: 'fixture', bindings: {} });
  mocks.resolve.mockReturnValue(provider);
  mocks.hydrate.mockImplementation(async (_owner, messages) => messages.map(message => message.role === 'user' && message.attachmentIds?.length ? { ...message, content: [{ type: 'text', text: message.content }, { type: 'image_url', image_url: { url: image } }] } : message));
});

describe('companion decides before searching', () => {
  it.each(['根据这张参考图生成商品图', '这张商品图有什么问题', '不要联网，帮我写商品图文案', '解释一下联网是什么意思'])('does not treat the words in %s as a search command', text => {
    expect(companionWebQuery(text)).toBe('');
  });
  it('answers an image message in one non-search request', async () => {
    mocks.stream.mockImplementation(async input => { input.onDelta('这是针织包。'); return result('这是针织包。'); });
    const onChunk = vi.fn();
    await answerCompanion({ messages: [{ role: 'user', content: '分析这个商品图', attachmentIds: ['fixture-image'] }] }, new AbortController().signal, onChunk, 'owner');
    expect(mocks.research).not.toHaveBeenCalled();
    expect(mocks.stream).toHaveBeenCalledOnce();
    expect(mocks.stream.mock.calls[0][0].webSearch).toBe('off');
    expect(JSON.stringify(mocks.stream.mock.calls[0][0].messages)).toContain(image);
    expect(onChunk).toHaveBeenCalledWith('这是针织包。');
  });
  it('plans with the image, performs one text-only native search, then answers with the image', async () => {
    mocks.stream.mockImplementationOnce(async input => { input.onDelta(searchMarker); return result(searchMarker); });
    mocks.stream.mockImplementationOnce(async input => {
      expect(input.webSearch).toBe('required');
      expect(JSON.stringify(input.messages)).not.toContain(image);
      expect(input.resolved.capabilities.maxToolCalls).toBe(1);
      input.onActivity?.({ phase: 'searching', label: '正在联网搜索' });
      input.onSource?.({ title: '来源', url: 'https://example.com/source', type: 'provider_search' });
      return result('检索到最新设计资料。');
    });
    mocks.stream.mockImplementationOnce(async input => {
      expect(input.webSearch).toBe('off');
      expect(JSON.stringify(input.messages)).toContain(image);
      expect(JSON.stringify(input.messages)).toContain('https://example.com/source');
      input.onDelta('结合图片与检索结果，建议保留包型。');
      return result('结合图片与检索结果，建议保留包型。');
    });
    const chunks: string[] = [];
    await answerCompanion({ messages: [{ role: 'user', content: '联网查一下这种包的最新设计，结合图片给建议', attachmentIds: ['fixture-image'] }] }, new AbortController().signal, text => chunks.push(text), 'owner');
    expect(mocks.stream).toHaveBeenCalledTimes(3);
    expect(mocks.stream.mock.calls[0][0].webSearch).toBe('off');
    expect(mocks.research).not.toHaveBeenCalled();
    expect(chunks.join('')).not.toContain('WEB_SEARCH');
    expect(chunks.join('')).toContain('保留包型');
  });
  it('respects an explicit no-network instruction even if the model emits a search marker', async () => {
    mocks.stream.mockImplementation(async input => { const text = '可以直接根据图片分析。' + searchMarker; input.onDelta(text); return result(text); });
    const chunks: string[] = [];
    await answerCompanion({ messages: [{ role: 'user', content: '不要联网搜索，只根据图片分析', attachmentIds: ['fixture-image'] }] }, new AbortController().signal, text => chunks.push(text), 'owner');
    expect(mocks.stream).toHaveBeenCalledOnce();
    expect(mocks.research).not.toHaveBeenCalled();
    expect(chunks.join('')).not.toContain('WEB_SEARCH');
  });
  it('does not invent a max_tool_calls capability on a compatible gateway', async () => {
    mocks.resolve.mockReturnValue({ ...provider, capabilities: { nativeWebSearch: true } });
    mocks.stream.mockImplementationOnce(async input => { input.onDelta(searchMarker); return result(searchMarker); });
    mocks.stream.mockImplementationOnce(async input => {
      expect(input.resolved.capabilities.maxToolCalls).toBeUndefined();
      input.onActivity?.({ phase: 'searching', label: '正在检索' });
      return result('已取得资料');
    });
    mocks.stream.mockImplementationOnce(async input => { input.onDelta('根据资料回答。'); return result('根据资料回答。'); });
    await answerCompanion({ messages: [{ role: 'user', content: '联网查询资料' }] }, new AbortController().signal, vi.fn());
    expect(mocks.stream).toHaveBeenCalledTimes(3);
  });
  it('does not restart research when the grounded answer contains another tool marker', async () => {
    mocks.resolve.mockReturnValue({ ...provider, capabilities: {}, capabilityVerification: undefined });
    mocks.research.mockResolvedValue({ query: 'query', sources: [{ title: '来源', url: 'https://example.com/source', snippet: '内容' }], images: [] });
    mocks.stream.mockImplementationOnce(async input => { input.onDelta(searchMarker); return result(searchMarker); });
    mocks.stream.mockImplementationOnce(async input => { const text = '已经得到结果。' + searchMarker; input.onDelta(text); return result(text); });
    const chunks: string[] = [];
    await answerCompanion({ messages: [{ role: 'user', content: '联网查询最新设计资料' }] }, new AbortController().signal, text => chunks.push(text));
    expect(mocks.stream).toHaveBeenCalledTimes(2);
    expect(mocks.research).toHaveBeenCalledOnce();
    expect(chunks.join('')).toContain('已经得到结果');
    expect(chunks.join('')).not.toContain('WEB_SEARCH');
  });
});
