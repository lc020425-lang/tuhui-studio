import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';

const fetchMock = vi.hoisted(() => vi.fn());
const completeMock = vi.hoisted(() => vi.fn());
vi.mock('../src/services/aiProviders/proxyFetch', () => ({ outboundFetch: fetchMock }));
vi.mock('../src/services/languageClient', async () => ({
  ...await vi.importActual('../src/services/languageClient'),
  requestLanguageChat: completeMock,
}));

import { streamLanguageChat } from '../src/services/agent/provider-stream';
import { agentProviderAdapter } from '../src/services/agent/provider-adapters';
import { appendSourceFooter, extractInlineSources, isSafeSourceUrl } from '../src/services/agent/reply-sources';
import { supportsNativeWebSearch } from '../src/services/languageClient';

const SSE_HEADERS = { 'content-type': 'text/event-stream' };

function sse(frame: unknown): string {
  return `data: ${JSON.stringify(frame)}\n\n`;
}

/** 可手动推送帧的 SSE 响应，用来模拟“搜索很久才出正文”。 */
function controllableStream() {
  const encoder = new TextEncoder();
  let push: (chunk: string) => void = () => undefined;
  let close: () => void = () => undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      push = chunk => controller.enqueue(encoder.encode(chunk));
      close = () => controller.close();
    },
  });
  return { body, push: (chunk: string) => push(chunk), close: () => close() };
}

function searchInput(overrides: Record<string, unknown> = {}) {
  return {
    resolved: {
      provider: 'custom-fixture',
      selection: 'fixture',
      model: 'gpt-6.1-sol',
      apiKey: randomUUID(),
      baseUrl: 'http://127.0.0.1:1',
      apiProtocol: 'openai-responses' as const,
      capabilities: { nativeWebSearch: true },
      capabilityVerification: { status: 'verified' as const, verifiedAt: '2026-10-29T00:00:00Z', checkedActions: ['web_search'], protocol: 'openai-responses', errorCode: null },
    },
    messages: [{ role: 'user' as const, content: '查一下最新版本' }],
    onDelta: vi.fn(),
    webSearch: 'auto' as const,
    ...overrides,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  completeMock.mockReset();
  completeMock.mockResolvedValue({ ok: true, status: 200, content: 'fallback', payload: {} });
});

describe('native web search capability gate', () => {
  it('仅显式能力与匹配web_search验证记录启用，不按模型名推断', () => {
    const route = searchInput().resolved;
    expect(supportsNativeWebSearch('openai-responses', { ...route, model: 'merchant-alias' })).toBe(true);
    expect(supportsNativeWebSearch('openai-responses', { ...route, capabilityVerification: { ...route.capabilityVerification, checkedActions: ['nativeWebSearch'] } })).toBe(false);
    expect(supportsNativeWebSearch('openai-responses', { ...route, capabilityVerification: { ...route.capabilityVerification, status: 'unverified' } })).toBe(false);
    expect(supportsNativeWebSearch('openai-messages', 'gpt-6.1-sol')).toBe(false);
    expect(supportsNativeWebSearch('openai-messages', 'grok-4.7')).toBe(false);
    expect(supportsNativeWebSearch('anthropic-messages', route)).toBe(false);
    expect(supportsNativeWebSearch('google-gemini', route)).toBe(false);
  });
});

describe('Responses search streaming safety', () => {
  it('keeps waiting while search activity arrives instead of resending the paid request', async () => {
    const stream = controllableStream();
    fetchMock.mockResolvedValue(new Response(stream.body, { headers: SSE_HEADERS }));

    const input = searchInput({ firstTokenTimeoutMs: 30 });
    const pending = streamLanguageChat(input);

    stream.push(sse({ type: 'response.web_search_call.searching', action: { query: 'pip version' } }));
    // 超过首字超时，但期间一直有搜索活动，不能中断重发。
    await new Promise(resolve => setTimeout(resolve, 80));
    stream.push(sse({ type: 'response.output_text.delta', delta: '当前版本是 26.2.2' }));
    stream.push(sse({ type: 'response.completed' }));
    stream.close();

    const result = await pending;
    expect(result.content).toContain('26.2.2');
    expect(completeMock).not.toHaveBeenCalled();
  });

  it('treats a failed response as an error instead of a successful answer', async () => {
    fetchMock.mockResolvedValue(new Response(
      sse({ type: 'response.output_text.delta', delta: '半截内容' })
      + sse({ type: 'response.failed', response: { error: { message: 'upstream tool crashed' } } }),
      { headers: SSE_HEADERS },
    ));

    await expect(streamLanguageChat(searchInput())).rejects.toMatchObject({ statusCode: 502 });
    expect(completeMock).not.toHaveBeenCalled();
  });

  it('does not report success when the stream ends without a completion event', async () => {
    fetchMock.mockResolvedValue(new Response(
      sse({ type: 'response.output_text.delta', delta: '只有一半' }),
      { headers: SSE_HEADERS },
    ));

    await expect(streamLanguageChat(searchInput())).rejects.toMatchObject({ statusCode: 502 });
  });

  it('已发送空流也视为受理不确定，不自动重发付费POST', async () => {
    fetchMock.mockResolvedValue(new Response('data: {}\n\n', { headers: SSE_HEADERS }));
    await expect(streamLanguageChat(searchInput())).rejects.toMatchObject({ statusCode: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(completeMock).not.toHaveBeenCalled();
  });
});

describe('search sources', () => {
  it('collects every source returned by a single search call', () => {
    const chunks = agentProviderAdapter('openai-messages').parse(JSON.stringify({
      type: 'response.output_item.done',
      item: {
        type: 'web_search_call',
        action: {
          type: 'search',
          sources: [
            { url: 'https://pypi.org/project/pip/', title: 'pip' },
            { url: 'https://docs.python.org/3/', title: 'Python docs' },
            { url: 'https://github.com/pypa/pip', title: 'pypa/pip' },
          ],
        },
      },
    }));
    const urls = chunks.filter(chunk => chunk.type === 'source').map(chunk => chunk.type === 'source' && chunk.source.url);
    expect(urls).toEqual([
      'https://pypi.org/project/pip/',
      'https://docs.python.org/3/',
      'https://github.com/pypa/pip',
    ]);
  });

  it('flags incomplete responses as failed frames', () => {
    const chunks = agentProviderAdapter('openai-messages').parse(JSON.stringify({
      type: 'response.incomplete',
      response: { incomplete_details: { reason: 'max_output_tokens' } },
    }));
    expect(chunks[0]).toMatchObject({ type: 'failed' });
  });
});

describe('reply source footer', () => {
  it('moves inline links out of the answer body', () => {
    const { body, sources } = extractInlineSources(
      '最新版本是 26.2.2，见 https://pypi.org/project/pip/ 以及[官方文档](https://docs.python.org/3/)。',
    );
    expect(body).not.toContain('http');
    expect(body).toContain('官方文档');
    expect(sources.map(source => source.url)).toEqual([
      'https://pypi.org/project/pip/',
      'https://docs.python.org/3/',
    ]);
  });

  it('keeps URLs inside code blocks untouched', () => {
    const { body } = extractInlineSources('示例：\n```\ncurl https://example.com/api\n```\n');
    expect(body).toContain('https://example.com/api');
  });

  it('deduplicates sources and rejects unsafe URLs', () => {
    expect(isSafeSourceUrl('https://user:pass@example.com/a')).toBe(false);
    expect(isSafeSourceUrl('javascript:alert(1)')).toBe(false);
    const footer = appendSourceFooter('答案 https://a.example.com/x', [
      { title: 'A', url: 'https://a.example.com/x' },
      { title: '注入', url: 'https://u:p@evil.example.com/' },
    ]);
    expect(footer).toBe('答案\n\n来源：[A](https://a.example.com/x)');
  });

  it('appends tags without touching plain answers', () => {
    expect(appendSourceFooter('普通回答', [])).toBe('普通回答');
  });
});
