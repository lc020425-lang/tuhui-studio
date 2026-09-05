import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../src/utils/httpError';
import { languageChatContent, languageChatErrorMessage, requestLanguageChat } from '../src/services/languageClient';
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

describe('requestLanguageChat protocols', () => {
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

describe('languageChatErrorMessage', () => {
  it('redacts image payloads and bearer tokens', () => {
    expect(languageChatErrorMessage({
      error: { message: 'Bearer abc.def and data:image/png;base64,aaaa failed' },
    }, 400, 'fallback')).toContain('[image]');
  });
});
