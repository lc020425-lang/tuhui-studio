import { beforeEach, describe, expect, it, vi } from 'vitest';
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('../src/services/aiProviders/proxyFetch', () => ({ outboundFetch: fetchMock, getGlobalOutboundProxyUrl: () => '' }));
import { buildStreamRequest } from '../src/services/agent/provider-adapters';
import { requestLanguageChat, type LanguageChatMessage } from '../src/services/languageClient';

const image = 'data:image/png;base64,AA==';
const messages: LanguageChatMessage[] = [{ role: 'system', content: 'Read the supplied image.' }, { role: 'user', content: [{ type: 'text', text: '描述图片，不要联网' }, { type: 'image_url', image_url: { url: image } }] }];
const resolved = { provider: 'fixture', selection: 'fixture', model: 'vision-fixture', apiProtocol: 'openai-responses' as const, baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only', multimodal: true };
beforeEach(() => fetchMock.mockReset());

describe('Responses vision without web search', () => {
  it('builds a streaming image request without enabling a search tool', () => {
    const request = buildStreamRequest({ resolved, messages, webSearch: 'off', onDelta: vi.fn() });
    expect(request.url).toBe('http://127.0.0.1:1/v1/responses');
    expect(request.body).toMatchObject({ input: [{ role: 'user', content: [{ type: 'input_text', text: '描述图片，不要联网' }, { type: 'input_image', image_url: image }] }], stream: true });
    expect(request.body).not.toHaveProperty('tools');
    expect(request.body).toHaveProperty('tool_choice', 'none');
  });
  it('keeps image history on a subsequent text-only turn', () => {
    const request = buildStreamRequest({ resolved, messages: [...messages, { role: 'assistant', content: '这是一个杯子。' }, { role: 'user', content: '换成白色背景' }], webSearch: 'off', onDelta: vi.fn() });
    expect(JSON.stringify(request.body)).toContain(image);
    expect(request.body).not.toHaveProperty('tools');
  });
  it('preserves the same image in a non-streaming Responses request', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'completed', output_text: '这是一只杯子。' }), { headers: { 'content-type': 'application/json' } }));
    const result = await requestLanguageChat({ ...resolved, messages, webSearch: 'off' });
    expect(result.content).toContain('杯子');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.input[0].content).toContainEqual({ type: 'input_image', image_url: image });
    expect(body).not.toHaveProperty('tools');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('does not confuse a structured vision response with native search', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'completed', output_text: '{"description":"cup"}' }), { headers: { 'content-type': 'application/json' } }));
    const reply = await requestLanguageChat({ ...resolved, messages, webSearch: 'off', jsonMode: true });
    expect(JSON.parse(reply.content)).toEqual({ description: 'cup' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.text.format).toEqual({ type: 'json_object' });
    expect(body.tool_choice).toBe('none');
    expect(JSON.stringify(body.input)).toContain(image);
  });
});
