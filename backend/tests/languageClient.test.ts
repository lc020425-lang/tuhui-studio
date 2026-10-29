import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../src/utils/httpError';
import { buildNativeWebSearchBody, languageChatContent, languageChatErrorMessage, requestLanguageChat } from '../src/services/languageClient';
import * as proxyFetch from '../src/services/aiProviders/proxyFetch';

function mockFetch(body: unknown, status = 200, urlCapture?: { url?: string; init?: RequestInit }) {
  vi.spyOn(proxyFetch, 'outboundFetch').mockImplementation(async (input, init) => {
    if (urlCapture) {
      urlCapture.url = String(input);
      urlCapture.init = init;
    }
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('languageChatContent', () => {
  it('reads OpenAI chat, completions, Anthropic and Gemini payloads', () => {
    expect(languageChatContent({ choices: [{ message: { content: ' chat ' } }] })).toBe('chat');
    expect(languageChatContent({ choices: [{ text: ' complete ' }] })).toBe('complete');
    expect(languageChatContent({ content: [{ type: 'text', text: 'claude' }] })).toBe('claude');
    expect(languageChatContent({
      candidates: [{ content: { parts: [{ text: 'gemini' }] } }],
    })).toBe('gemini');
  });
});

const base = {
    model: 'test-model',
    apiKey: 'key',
    baseUrl: 'https://provider.invalid/v1',
    messages: [
      { role: 'system' as const, content: 'sys' },
      { role: 'user' as const, content: 'hello' },
    ],
    timeoutMs: 5_000,
  };

describe('requestLanguageChat protocols', () => {
  it('posts OpenAI Chat Completions by default', async () => {
    const captured: { url?: string; init?: RequestInit } = {};
    mockFetch({ choices: [{ message: { content: 'ok' } }] }, 200, captured);
    const result = await requestLanguageChat({ ...base, apiProtocol: 'openai-messages' });
    expect(captured.url).toBe('https://provider.invalid/v1/chat/completions');
    expect(JSON.parse(String(captured.init?.body)).messages[0].role).toBe('system');
    expect(result.content).toBe('ok');
  });

  it('posts OpenAI Completions without image support', async () => {
    const captured: { url?: string; init?: RequestInit } = {};
    mockFetch({ choices: [{ text: 'done' }] }, 200, captured);
    const result = await requestLanguageChat({ ...base, apiProtocol: 'openai-completions' });
    expect(captured.url).toBe('https://provider.invalid/v1/completions');
    expect(JSON.parse(String(captured.init?.body)).prompt).toContain('user: hello');
    expect(result.content).toBe('done');
    await expect(requestLanguageChat({
      ...base,
      apiProtocol: 'openai-completions',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } }] }],
    })).rejects.toBeInstanceOf(HttpError);
  });

  it('posts Anthropic Messages with x-api-key', async () => {
    const captured: { url?: string; init?: RequestInit } = {};
    mockFetch({ content: [{ type: 'text', text: 'claude' }] }, 200, captured);
    const result = await requestLanguageChat({ ...base, apiProtocol: 'anthropic-messages' });
    expect(captured.url).toBe('https://provider.invalid/v1/messages');
    expect((captured.init?.headers as Record<string, string>)['x-api-key']).toBe('key');
    expect(JSON.parse(String(captured.init?.body)).system).toBe('sys');
    expect(result.content).toBe('claude');
  });

  it('rewrites Gemini generateContent onto /v1beta', async () => {
    const captured: { url?: string; init?: RequestInit } = {};
    mockFetch({ candidates: [{ content: { parts: [{ text: 'gemini' }] } }] }, 200, captured);
    const result = await requestLanguageChat({ ...base, apiProtocol: 'google-gemini' });
    expect(captured.url).toBe('https://provider.invalid/v1beta/models/test-model:generateContent');
    expect(result.content).toBe('gemini');
  });

  it('retries without JSON mode on 400 response_format errors', async () => {
    const outbound = vi.spyOn(proxyFetch, 'outboundFetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'response_format is not supported' } }), { status: 400, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const result = await requestLanguageChat({ ...base, apiProtocol: 'openai-messages', jsonMode: true });
    expect(outbound).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(outbound.mock.calls[0]?.[1]?.body)).response_format).toEqual({ type: 'json_object' });
    expect(JSON.parse(String(outbound.mock.calls[1]?.[1]?.body)).response_format).toBeUndefined();
    expect(result.content).toBe('{"ok":true}');
  });
});

describe('native web search', () => {
  it('仅按显式能力设置max_tool_calls，不按Grok或GPT名称猜测', () => {
    const grok = buildNativeWebSearchBody({
      ...base,
      model: 'merchant-alias',
      apiProtocol: 'openai-messages',
      capabilities: { maxToolCalls: 3 },
    }, 'required');
    const gpt = buildNativeWebSearchBody({
      ...base,
      model: 'gpt-6.1-sol',
      apiProtocol: 'openai-messages',
    }, 'auto');
    expect(grok.tools).toEqual([{ type: 'web_search' }]);
    expect(grok.tool_choice).toBe('required');
    expect(grok.max_tool_calls).toBe(3);
    expect(gpt.tool_choice).toBe('auto');
    expect(gpt.max_tool_calls).toBeUndefined();
    expect(gpt.include).toEqual(['web_search_call.action.sources']);
  });

  it('routes an enabled search through /responses and reads the answer', async () => {
    const captured: { url?: string; init?: RequestInit } = {};
    mockFetch({
      status: 'completed',
      output_text: 'pip 26.2.2',
      output: [{ type: 'web_search_call', status: 'completed' }],
    }, 200, captured);
    const result = await requestLanguageChat({ ...base, model: 'merchant-alias', apiProtocol: 'openai-messages', webSearch: 'auto', capabilities: { nativeWebSearch: true }, capabilityVerification: { status: 'verified', verifiedAt: '2026-10-29T00:00:00Z', checkedActions: ['web_search'], protocol: 'openai-messages', errorCode: null } });
    expect(captured.url).toBe('https://provider.invalid/v1/responses');
    expect(JSON.parse(String(captured.init?.body)).tool_choice).toBe('auto');
    expect(result.content).toBe('pip 26.2.2');
  });
});

describe('response activity frames', () => {
  it('turns search progress into activity and keeps citations out of the answer text', async () => {
    const { agentProviderAdapter } = await import('../src/services/agent/provider-adapters');
    const adapter = agentProviderAdapter('openai-messages');
    expect(adapter.parse(JSON.stringify({ type: 'response.web_search_call.searching', action: { query: 'pip version' } }))[0]).toMatchObject({ type: 'activity', phase: 'searching' });
    expect(adapter.parse(JSON.stringify({ type: 'response.output_text.delta', delta: '答案' }))[0]).toEqual({ type: 'text', text: '答案' });
    expect(adapter.parse(JSON.stringify({ annotation: { type: 'url_citation', url: 'https://pypi.org/project/pip/', title: 'pip' } }))[0]).toMatchObject({ type: 'source' });
  });
});

describe('languageChatErrorMessage', () => {
  it('redacts image payloads and bearer tokens', () => {
    expect(languageChatErrorMessage({
      error: { message: 'Bearer abc.def and data:image/png;base64,aaaa failed' },
    }, 400, 'fallback')).toContain('[image]');
  });
});
