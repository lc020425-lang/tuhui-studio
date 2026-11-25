import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ config: vi.fn(), resolve: vi.fn(), stream: vi.fn(), research: vi.fn() }));
vi.mock('../src/services/languageModelConfig', () => ({ loadLanguageModelConfig: mocks.config, resolveLanguageModel: mocks.resolve, languageModelLabel: () => '推荐模型' }));
vi.mock('../src/services/agent/provider-stream', () => ({ streamLanguageChat: mocks.stream }));
vi.mock('../src/services/agent/web-research', () => ({ researchWebForAgent: mocks.research }));

import { answerCompanion, companionWebQuery } from '../src/services/companionChat';

describe('companion web search', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.config.mockResolvedValue({ model: 'recommended', bindings: {} });
    mocks.resolve.mockReturnValue({ selection: 'recommended', provider: 'lang', model: 'chat', apiProtocol: 'openai-messages', multimodal: false });
  });

  it('extracts only a valid search query', () => {
    expect(companionWebQuery('联网查红色保温杯')).toBe('联网查红色保温杯');
    expect(companionWebQuery('图片太大怎么办')).toBe('');
  });

  it('adds SearXNG sources before answering when search is requested', async () => {
    mocks.stream
      .mockImplementationOnce(async (input: { messages: Array<{ content: string }>; onDelta: (text: string) => void }) => {
        expect(input.messages.at(-1)?.content).toContain('https://example.com/item');
        input.onDelta('已查到参考。');
        return { ok: true, content: '已查到参考。' };
      });
    mocks.research.mockResolvedValue({ query: '红色保温杯 实拍', sources: [{ title: '商品页', url: 'https://example.com/item', snippet: '白色背景' }], images: [] });
    const onChunk = vi.fn();
    await answerCompanion({ messages: [{ role: 'user', content: '联网查红色保温杯' }] }, new AbortController().signal, onChunk);
    expect(mocks.research).toHaveBeenCalledWith('联网查红色保温杯', expect.objectContaining({
      signal: expect.any(AbortSignal),
      downloadImages: false,
    }));
    expect(onChunk).toHaveBeenCalledWith('已查到参考。');
  });
});
