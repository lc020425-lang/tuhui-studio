import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
const fetchMock = vi.hoisted(() => vi.fn());
const completeMock = vi.hoisted(() => vi.fn());
vi.mock('../src/services/aiProviders/proxyFetch', () => ({ outboundFetch: fetchMock }));
vi.mock('../src/services/languageClient', async () => ({ ...await vi.importActual('../src/services/languageClient'), requestLanguageChat: completeMock }));
import { streamLanguageChat } from '../src/services/agent/provider-stream';
import { agentProviderAdapter } from '../src/services/agent/provider-adapters';
const fixtures = {
  'openai-messages': (text: string) => ({ choices: [{ delta: { content: text } }] }),
  'google-gemini': (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }] }),
  'anthropic-messages': (text: string) => ({ type: 'content_block_delta', delta: { type: 'text_delta', text } }),
};
const terminal = (protocol: string) => protocol === 'openai-messages' ? '[DONE]' : JSON.stringify(protocol === 'google-gemini' ? { candidates: [{ finishReason: 'STOP' }] } : { type: 'message_stop' });
beforeEach(() => { fetchMock.mockReset(); completeMock.mockReset(); completeMock.mockResolvedValue({ ok: true, status: 200, content: 'fallback', payload: {} }); });
describe.each(Object.entries(fixtures))('Agent %s adapter', (protocol, frame) => {
  const input = () => ({ resolved: { provider: 'custom-fixture', selection: 'fixture', model: 'fixture-' + randomUUID(), apiKey: randomUUID(), baseUrl: 'http://127.0.0.1:1', apiProtocol: protocol }, messages: [{ role: 'user' as const, content: 'test' }], onDelta: vi.fn() });
  it('parses empty and normal deltas', () => {
    expect(agentProviderAdapter(protocol).parse(JSON.stringify(frame('')))).toEqual([]);
    expect(agentProviderAdapter(protocol).parse(JSON.stringify(frame('正文')))).toEqual([{ type: 'text', text: '正文' }]);
  });
  it('streams frames split across CRLF and UTF-8 boundaries', async () => {
    const bytes = new TextEncoder().encode('data: ' + JSON.stringify(frame('中文')) + '\r\n\r\ndata: ' + terminal(protocol) + '\r\n\r\n');
    fetchMock.mockResolvedValue(new Response(new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(new Uint8Array([byte])); controller.close(); } }), { headers: { 'content-type': 'text/event-stream' } }));
    const args = input();
    expect((await streamLanguageChat(args)).content).toBe('中文');
    expect(args.onDelta).toHaveBeenCalledWith('中文'); expect(completeMock).not.toHaveBeenCalled();
  });
  it('非2xx只返回脱敏失败，不自动重发', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { message: 'private-provider-response' } }), { status: 503 }));
    const result = await streamLanguageChat(input());
    expect(result).toMatchObject({ ok: false, status: 503, content: '' });
    expect(JSON.stringify(result)).not.toContain('private-provider-response');
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(completeMock).not.toHaveBeenCalled();
  });
  it('accepts complete JSON responses', async () => {
    const payload = protocol === 'anthropic-messages' ? { content: [{ type: 'text', text: 'json text' }] } : protocol === 'google-gemini' ? { candidates: [{ content: { parts: [{ text: 'json text' }] } }] } : { choices: [{ message: { content: 'json text' } }] };
    fetchMock.mockResolvedValue(new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } }));
    expect((await streamLanguageChat(input())).content).toBe('json text'); expect(completeMock).not.toHaveBeenCalled();
  });
  it('空流无合法完成时失败且不补发', async () => {
    fetchMock.mockResolvedValue(new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    await expect(streamLanguageChat(input())).rejects.toMatchObject({ statusCode: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(completeMock).not.toHaveBeenCalled();
  });
  it('首活动超时清理reader且保持受理未知不重发', async () => {
    fetchMock.mockResolvedValue(new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'text/event-stream' } }));
    await expect(streamLanguageChat({ ...input(), firstTokenTimeoutMs: 10 })).rejects.toMatchObject({ statusCode: 504 });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(completeMock).not.toHaveBeenCalled();
  });
  it('explicit cancellation aborts instead of starting fallback', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))));
    const waiting = streamLanguageChat({ ...input(), signal: controller.signal }); controller.abort();
    await expect(waiting).rejects.toMatchObject({ statusCode: 499 }); expect(completeMock).not.toHaveBeenCalled();
  });
});
