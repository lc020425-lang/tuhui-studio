import dns from 'node:dns/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CustomOpenAICompatibleProvider,
  resolveGeminiNativeBaseUrl,
} from '../src/services/aiProviders/customOpenAICompatible';
import * as proxyFetch from '../src/services/aiProviders/proxyFetch';
import { gptImageQuality } from '../src/services/aiProviders/openai';
import { GeminiProvider, geminiImageConfig } from '../src/services/aiProviders/gemini';
import type { GeminiContent } from '../src/services/aiProviders/types';

const credentials = { apiKey: 'test-key', baseUrl: 'https://provider.invalid/v1' };
const capabilities = {
  'gemini-image-model': { textToImage: true, imageToImage: true, strength: false },
};
const sourceImage = 'data:image/png;base64,aGVsbG8=';
const maskImage = 'data:image/png;base64,bWFzaw==';

function mockFetch(body: BodyInit, contentType = 'application/json', status = 200) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, {
    status,
    headers: { 'content-type': contentType },
  })));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Gemini native Base URL mapping', () => {
  it('rewrites OpenAI-style /v1 to Gemini /v1beta', () => {
    expect(resolveGeminiNativeBaseUrl('https://api.luobucha.top/v1')).toBe('https://api.luobucha.top/v1beta');
    expect(resolveGeminiNativeBaseUrl('https://api.luobucha.top/v1/')).toBe('https://api.luobucha.top/v1beta');
    expect(resolveGeminiNativeBaseUrl('https://api.luobucha.top')).toBe('https://api.luobucha.top/v1beta');
    expect(resolveGeminiNativeBaseUrl('https://api.luobucha.top/v1beta')).toBe('https://api.luobucha.top/v1beta');
    expect(resolveGeminiNativeBaseUrl('https://generativelanguage.googleapis.com/v1beta/'))
      .toBe('https://generativelanguage.googleapis.com/v1beta');
  });
});

describe('Custom Gemini real image-to-image protocol', () => {
  it.each(['custom', 'built-in'])('replays signed history, requests 4K and selects the final image (%s)', async kind => {
    const parts = [
      { text: 'hidden', thought: true, thoughtSignature: 'thinking-signature' },
      { inlineData: { mimeType: 'image/png', data: 'ZHJhZnQ=' }, thought: true },
      { text: 'Here is the result.' },
      { inlineData: { mimeType: 'image/png', data: 'ZmluYWw=' }, thoughtSignature: 'new-signature', futureField: 7 },
    ];
    const contents: GeminiContent[] = [
      { role: 'user', parts: [{ text: 'a cat' }] },
      { role: 'model', parts: [{ inlineData: { mimeType: 'image/png', data: 'b2xk' }, thoughtSignature: 'original-signature' }] },
      { role: 'user', parts: [{ text: 'add a hat' }] },
    ];
    const original = JSON.stringify(contents);
    mockFetch(JSON.stringify({ candidates: [{ content: { parts } }] }));
    vi.spyOn(proxyFetch, 'fetchThroughProxy').mockImplementation((_proxy, input, init) => fetch(input, init));
    const provider = kind === 'custom' ? new CustomOpenAICompatibleProvider(capabilities, 'gemini') : new GeminiProvider();
    const result = await provider.generate({ model: 'gemini-3.1-flash-image', prompt: 'must not replace the history', geminiContents: contents, imageSize: '4K', aspectRatio: '16:9' }, { ...credentials, proxyUrl: 'http://proxy.invalid:8080' });
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(body.contents).toEqual(contents);
    expect(JSON.stringify(contents)).toBe(original);
    expect(body.generationConfig.imageConfig).toEqual({ aspectRatio: '16:9', imageSize: '4K' });
    expect(body.generationConfig.thinkingConfig).toBeUndefined();
    expect(result.imageUrl).toBe('data:image/png;base64,ZmluYWw=');
    expect(result.modelParts).toEqual(parts);
  });

  it('omits unsupported resolution settings for older and Lite models', () => {
    for (const model of ['gemini-2.5-flash-image', 'gemini-3.1-flash-image-lite']) {
      expect(geminiImageConfig({ model, prompt: 'cat', imageSize: '4K', aspectRatio: '4:5' })).toEqual({ aspectRatio: '4:5' });
    }
    expect(geminiImageConfig({ model: 'gemini-3-pro-image', prompt: 'cat', width: 4096, height: 2304 }).imageSize).toBe('4K');
  });

  it.each([
    [768, 1024, '3:4'],
    [1536, 2048, '3:4'],
    [1024, 1536, '2:3'],
    [1536, 1024, '3:2'],
    [1024, 1280, '4:5'],
    [1568, 672, '21:9'],
  ] as const)('forwards exact Gemini native aspectRatio %s for %sx%s instead of coercing to 5 legacy ratios', async (width, height, expectedRatio) => {
    mockFetch(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }] } }],
    }));
    const provider = new CustomOpenAICompatibleProvider(capabilities, 'gemini');
    await provider.generate({ model: 'gemini-image-model', prompt: 'product shot', width, height, sourceImage }, credentials);
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(body.generationConfig.imageConfig.aspectRatio).toBe(expectedRatio);
  });

  it('rejects wrappers without native history when continuing a conversation', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
    const provider = new CustomOpenAICompatibleProvider(capabilities, 'gemini');
    await expect(provider.generate({ model: 'gemini-3.1-flash-image', prompt: 'cat', geminiContents: [{ role: 'user', parts: [{ text: 'cat' }] }] }, credentials)).rejects.toThrow('generateContent');
  });

  it('posts generateContent to /v1beta even when Base URL is /v1', async () => {
    mockFetch(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }] } }],
    }));
    const provider = new CustomOpenAICompatibleProvider(capabilities, 'gemini');
    await provider.generate({ model: 'gemini-3.1-flash-image', prompt: 'a cat' }, credentials);
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toBe(
      'https://provider.invalid/v1beta/models/gemini-3.1-flash-image:generateContent',
    );
  });

  it('sends source image as inlineData and parses standard Gemini JSON', async () => {
    mockFetch(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }] } }],
    }));
    const provider = new CustomOpenAICompatibleProvider(capabilities, 'gemini');
    const result = await provider.generate({ model: 'gemini-image-model', prompt: 'edit', sourceImage }, credentials);
    expect(result.imageUrl).toBe('data:image/png;base64,aW1hZ2U=');
    const request = vi.mocked(fetch).mock.calls[0]?.[1];
    const body = JSON.parse(String(request?.body));
    expect(body.contents[0].parts[0].inlineData).toEqual({ mimeType: 'image/png', data: 'aGVsbG8=' });
  });

  it('scans every SSE event and accepts an earlier image event', async () => {
    mockFetch([
      'data: {"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"image/jpeg","data":"aW1n"}}]}}]}',
      'data: {"candidates":[{"content":{"parts":[{"text":"done"}]}}]}',
      'data: [DONE]',
      '',
    ].join('\n'), 'text/event-stream');
    const provider = new CustomOpenAICompatibleProvider(capabilities, 'gemini');
    const result = await provider.generate({ model: 'gemini-image-model', prompt: 'edit', sourceImage }, credentials);
    expect(result.imageUrl).toBe('data:image/jpeg;base64,aW1n');
  });

  it('keeps all streamed thought and signature parts while choosing the final image', async () => {
    const parts = [
      { inlineData: { mimeType: 'image/png', data: 'ZHJhZnQ=' }, thought: true, thoughtSignature: 'draft-sig' },
      { text: 'done' },
      { inlineData: { mimeType: 'image/png', data: 'ZmluYWw=' }, thoughtSignature: 'final-sig' },
    ];
    mockFetch(parts.map(part => `data: ${JSON.stringify({ candidates: [{ content: { parts: [part] } }] })}\n\n`).join(''), 'text/event-stream');
    const provider = new CustomOpenAICompatibleProvider(capabilities, 'gemini');
    const result = await provider.generate({ model: 'gemini-3-pro-image', prompt: 'cat', geminiContents: [{ role: 'user', parts: [{ text: 'cat' }] }] }, credentials);
    expect(result.imageUrl).toBe('data:image/png;base64,ZmluYWw=');
    expect(result.modelParts).toEqual(parts);
  });

  it('accepts OpenAI image wrappers from a Gemini-compatible proxy', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
    const provider = new CustomOpenAICompatibleProvider(capabilities, 'gemini');
    const result = await provider.generate({ model: 'gemini-image-model', prompt: 'edit', sourceImage }, credentials);
    expect(result.imageUrl).toBe('data:image/png;base64,aW1hZ2U=');
  });

  it('rejects text-only responses and never falls back to text-to-image', async () => {
    mockFetch(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'cannot edit' }] } }] }));
    const provider = new CustomOpenAICompatibleProvider(capabilities, 'gemini');
    await expect(provider.generate({ model: 'gemini-image-model', prompt: 'edit', sourceImage }, credentials))
      .rejects.toThrow('系统已拒绝降级为文生图');
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });
});

describe('Custom OpenAI images Grok base64 request', () => {
  const grokCapabilities = {
    'grok-imagine-image-quality': { textToImage: true, imageToImage: true, strength: false },
    'gpt-image-2': { textToImage: true, imageToImage: true, strength: false },
  };

  it('asks Grok text-to-image for b64_json so storage does not download xAI URLs', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    const result = await provider.generate({
      model: 'grok-imagine-image-quality',
      prompt: 'a product photo',
    }, credentials);
    expect(result.imageUrl).toBe('data:image/png;base64,aW1hZ2U=');
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toBe('https://provider.invalid/v1/images/generations');
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(body.response_format).toBe('b64_json');
    expect(body.quality).toBeUndefined();
  });

  it('does not send OpenAI quality for Grok models because xAI returns 422', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    await provider.generate({
      model: 'grok-imagine-image-quality',
      prompt: 'a product photo',
      quality: 'standard',
    }, credentials);
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(body.quality).toBeUndefined();
    expect(body.response_format).toBe('b64_json');
  });

  it('asks Grok image-to-image for b64_json', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    await provider.generate({
      model: 'grok-imagine-image-quality',
      prompt: 'edit',
      sourceImage,
    }, credentials);
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toBe('https://provider.invalid/v1/images/edits');
    const body = vi.mocked(fetch).mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get('response_format')).toBe('b64_json');
  });

  it('sends a PNG mask as a separate multipart field for precise edits', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    await provider.generate({ model: 'gpt-image-2', prompt: 'replace only transparent pixels', sourceImage, mask: maskImage }, credentials);
    const body = vi.mocked(fetch).mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get('image')).toBeInstanceOf(Blob);
    const mask = (body as FormData).get('mask');
    expect(mask).toBeInstanceOf(Blob);
    expect((mask as Blob).type).toBe('image/png');
  });

  it.each([
    [1024, 1024, '1024x1024'],
    [2048, 2048, '1024x1024'],
    [2880, 2880, '1024x1024'],
    [4096, 4096, '1024x1024'],
    [1536, 1024, '1536x1024'],
    [1536, 864, '1536x1024'],
    [2048, 1152, '1536x1024'],
    [1792, 1024, '1536x1024'],
    [1568, 672, '1536x1024'],
    [1024, 1536, '1024x1536'],
    [864, 1536, '1024x1536'],
    [1152, 2048, '1024x1536'],
    [1024, 1792, '1024x1536'],
    [768, 1024, '1024x1536'],
  ])('normalizes gpt-image-2 target %sx%s to OpenAI-standard %s for generation and editing', async (width, height, expectedSize) => {
    for (const editing of [false, true]) {
      mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
      const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
      await provider.generate({
        model: 'gpt-image-2', prompt: 'a cat', width, height,
        ...(editing ? { sourceImages: [sourceImage, sourceImage] } : {}),
      }, credentials);
      const body = vi.mocked(fetch).mock.calls[0]?.[1]?.body;
      expect(editing ? (body as FormData).get('size') : JSON.parse(String(body)).size).toBe(expectedSize);
    }
  });

  it.each([
    'gpt-image-1',
    'gpt-image-1.5',
    'gpt-image-2',
    'gpt-image-2.5',
    'gpt-image-2.6-flare',
    'chatgpt-image-latest',
    'openai/gpt-image-2',
    'openai/gpt-image-1.5',
  ])('normalizes 2K 2048x2048 to 1024x1024 for %s on /images/generations and /images/edits', async model => {
    for (const editing of [false, true]) {
      mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
      const provider = new CustomOpenAICompatibleProvider(
        { [model]: { textToImage: true, imageToImage: true, strength: false } },
        'openai-images',
      );
      await provider.generate({
        model,
        prompt: 'a product poster',
        width: 2048,
        height: 2048,
        ...(editing ? { sourceImage } : {}),
      }, credentials);
      const body = vi.mocked(fetch).mock.calls[0]?.[1]?.body;
      expect(editing ? (body as FormData).get('size') : JSON.parse(String(body)).size).toBe('1024x1024');
    }
  });

  it.each([
    ['flux-pro', 2048, 2048],
    ['flux-pro', 2352, 1008],
    ['seedream-4', 2880, 2880],
    ['seedream-4', 1568, 672],
    ['dall-e-3', 1792, 1024],
    ['dall-e-3', 1024, 1792],
    ['grok-imagine-image-quality', 2048, 2048],
  ])('preserves raw %s target %sx%s verbatim for non-gpt-image custom models', async (model, width, height) => {
    for (const editing of [false, true]) {
      mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
      const provider = new CustomOpenAICompatibleProvider(
        { [model]: { textToImage: true, imageToImage: true, strength: false } },
        'openai-images',
      );
      await provider.generate({
        model, prompt: 'a cat', width, height,
        ...(editing ? { sourceImage } : {}),
      }, credentials);
      const body = vi.mocked(fetch).mock.calls[0]?.[1]?.body;
      expect(editing ? (body as FormData).get('size') : JSON.parse(String(body)).size).toBe(`${width}x${height}`);
    }
  });

  it.each([
    ['low', 'low'], ['medium', 'medium'], ['high', 'high'],
    ['standard', 'medium'], ['hd', 'high'],
  ])('maps GPT quality %s to %s for generation and editing', async (quality, expected) => {
    expect(gptImageQuality(quality)).toBe(expected);
    for (const editing of [false, true]) {
      mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
      const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
      await provider.generate({ model: 'gpt-image-2', prompt: 'a cat', quality, ...(editing ? { sourceImage } : {}) }, credentials);
      const body = vi.mocked(fetch).mock.calls[0]?.[1]?.body;
      expect(editing ? (body as FormData).get('quality') : JSON.parse(String(body)).quality).toBe(expected);
    }
  });

  it.each([
    ['dall-e-3', 'high', 'hd'], ['dall-e-3', 'low', 'standard'],
    ['dall-e-2', 'high', undefined], ['grok-imagine-image-quality', 'high', undefined],
  ])('keeps %s compatible with quality %s', async (model, quality, expected) => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    const provider = new CustomOpenAICompatibleProvider({ [model]: { textToImage: true, imageToImage: true, strength: false } }, 'openai-images');
    await provider.generate({ model, prompt: 'a cat', quality }, credentials);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body)).quality).toBe(expected);
  });

  it('does not send response_format for non-Grok OpenAI image models', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    await provider.generate({ model: 'gpt-image-2', prompt: 'a cat' }, credentials);
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(body.response_format).toBeUndefined();
  });

  it('forwards a unique seed so repeated prompts do not collapse', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    await provider.generate({ model: 'grok-imagine-image-quality', prompt: 'a cat', seed: 42 }, credentials);
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(body.seed).toBe(42);
    expect(body.prompt).toBe('a cat');
  });

  it.each(['gpt-image-2', 'gpt-image-2.5', 'gpt-image-2.6', 'chatgpt-image-latest'])('%s 生图和改图保留 seed、background、moderation，改图转发 input_fidelity，忽略 strength', async model => {
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    for (const editing of [false, true]) {
      mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
      const options = {
        model,
        prompt: 'a cat',
        seed: 42,
        strength: 0.5,
        background: 'transparent' as const,
        inputFidelity: 'high' as const,
        moderation: 'low' as const,
        ...(editing ? { sourceImage } : {}),
      };
      await provider.generate(options, credentials);
      const requestBody = vi.mocked(fetch).mock.calls[0]?.[1]?.body;
      const body = editing
        ? Object.fromEntries((requestBody as FormData).entries())
        : JSON.parse(String(requestBody));
      expect(body.seed).toBe(editing ? '42' : 42);
      expect(body.background).toBe('transparent');
      expect(body.moderation).toBe('low');
      if (editing) {
        expect(body.input_fidelity).toBe('high');
      } else {
        expect(body).not.toHaveProperty('input_fidelity');
      }
      expect(body).not.toHaveProperty('strength');
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    }
  });

  it('prefers Grok b64_json even when an xAI URL is also present', async () => {
    mockFetch(JSON.stringify({
      data: [{
        url: 'https://assets.grok.com/generated.png',
        b64_json: 'aW1hZ2U=',
        mime_type: 'image/png',
      }],
    }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    const result = await provider.generate({
      model: 'grok-imagine-image-quality',
      prompt: 'edit',
      sourceImage,
    }, credentials);
    expect(result.imageUrl).toBe('data:image/png;base64,aW1hZ2U=');
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it('materializes a Grok URL hosted on a remote provider without rewriting it to 127.0.0.1', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/images/edits')) {
        return new Response(JSON.stringify({
          data: [{ url: 'https://provider.invalid/v1/files/generated.png' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      expect(url).toBe('https://provider.invalid/v1/files/generated.png');
      return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
    }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    const result = await provider.generate({
      model: 'grok-imagine-image-quality',
      prompt: 'edit',
      sourceImage,
    }, credentials);
    expect(result.imageUrl).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  it('rewrites localhost Grok file URLs to 127.0.0.1 only when baseUrl itself is loopback', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/images/edits')) {
        return new Response(JSON.stringify({
          data: [{ url: 'http://localhost:8787/v1/files/generated.png' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      expect(url).toBe('http://127.0.0.1:8787/v1/files/generated.png');
      return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
    }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    const result = await provider.generate({
      model: 'grok-imagine-image-quality',
      prompt: 'edit',
      sourceImage,
    }, { apiKey: 'test-key', baseUrl: 'http://localhost:8787/v1' });
    expect(result.imageUrl).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  it('downloads a Grok CDN URL through the configured proxy and never hits fetch directly', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const throughProxy = vi.spyOn(proxyFetch, 'fetchThroughProxy').mockResolvedValue(
      new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }),
    );
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/images/generations')) {
        return new Response(JSON.stringify({
          data: [{ url: 'https://imgen.x.ai/generated.png' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`unexpected direct fetch: ${url}`);
    }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    const result = await provider.generate({
      model: 'grok-imagine-image-quality',
      prompt: 'a product photo',
    }, { ...credentials, proxyUrl: 'socks5://127.0.0.1:1080' });
    expect(result.imageUrl).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(throughProxy).toHaveBeenCalledTimes(1);
    expect(String(throughProxy.mock.calls[0]?.[0])).toBe('socks5://127.0.0.1:1080');
    expect(String(throughProxy.mock.calls[0]?.[1])).toBe('https://imgen.x.ai/generated.png');
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it('tells the operator to configure a proxy when a Grok CDN URL times out', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '104.18.32.7', family: 4 }] as never);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/images/generations')) {
        return new Response(JSON.stringify({
          data: [{ url: 'https://imgen.x.ai/generated.png' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const error = new Error('connect timeout');
      (error as Error & { code?: string }).code = 'ETIMEDOUT';
      throw error;
    }));
    const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
    await expect(provider.generate({
      model: 'grok-imagine-image-quality',
      prompt: 'a product photo',
    }, credentials)).rejects.toThrow(/请在该渠道配置 HTTP\/SOCKS5 代理后重试/);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });
});

describe('paid image request resubmission policy', () => {
  const imageCapabilities = { 'gpt-image-2': { textToImage: true, imageToImage: true, strength: false } };
  const generate = () => new CustomOpenAICompatibleProvider(imageCapabilities, 'openai-images')
    .generate({ model: 'gpt-image-2', prompt: 'a product photo' }, credentials);

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('waits for the configured timeout and never resends a request the upstream may have billed', async () => {
    vi.useFakeTimers();
    vi.stubEnv('IMAGE_REQUEST_TIMEOUT_SECONDS', '300');
    vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })));
    const outcome = generate().then(() => null, error => error);
    await vi.advanceTimersByTimeAsync(299_000);
    expect(await Promise.race([outcome, Promise.resolve('still-running')])).toBe('still-running');
    await vi.advanceTimersByTimeAsync(1_000);
    const error = await outcome;
    expect(error).toMatchObject({ message: '绘图上游请求超过 300 秒', diagnostics: { error_type: 'timeout', retryable: false } });
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it('does not resend after a gateway error that may follow a finished generation', async () => {
    mockFetch(JSON.stringify({ error: { message: 'upstream reset' } }), 'application/json', 502);
    await expect(generate()).rejects.toMatchObject({ diagnostics: { status_code: 502, retryable: false } });
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it('retries only rejections issued before work starts, then leaves them retryable for the queue', async () => {
    vi.useFakeTimers();
    mockFetch(JSON.stringify({ error: { message: 'slow down' } }), 'application/json', 429);
    const outcome = generate().then(() => null, error => error);
    await vi.advanceTimersByTimeAsync(17_000);
    expect(await outcome).toMatchObject({ diagnostics: { status_code: 429, retryable: true } });
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
  });
});

describe('Custom OpenAI Chat aspect ratio handling', () => {
  const chatCapabilities = { 'gpt-image-2': { textToImage: true, imageToImage: true, strength: false } };
  const chatResponse = JSON.stringify({
    choices: [{ message: { content: 'data:image/png;base64,aW1hZ2U=' } }],
  });

  it('appends a minimal aspect-ratio hint without adding non-standard top-level JSON keys', async () => {
    mockFetch(chatResponse);
    const provider = new CustomOpenAICompatibleProvider(chatCapabilities, 'openai-chat');
    await provider.generate({
      model: 'gpt-image-2',
      prompt: '将原图一结合图二产品，生成海报英文版，文字精简',
      width: 2048,
      height: 2048,
      sourceImages: [sourceImage, sourceImage],
    }, credentials);

    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(body).not.toHaveProperty('size');
    expect(body).not.toHaveProperty('aspect_ratio');
    expect(body).not.toHaveProperty('width');
    expect(body).not.toHaveProperty('height');
    expect(body.messages[0].content[0]).toEqual({
      type: 'text',
      text: '将原图一结合图二产品，生成海报英文版，文字精简\nAspect ratio: 1:1.',
    });
    expect(body.messages[0].content).toHaveLength(3);
  });

  it.each([
    [2048, 1152, '16:9'],
    [1360, 2048, '2:3'],
    [1824, 2288, '4:5'],
    [1200, 500, '12:5'],
  ])('maps %sx%s to aspect ratio %s in chat completions prompt', async (width, height, expectedRatio) => {
    mockFetch(chatResponse);
    const provider = new CustomOpenAICompatibleProvider(chatCapabilities, 'openai-chat');
    await provider.generate({ model: 'gpt-image-2', prompt: 'product hero shot', width, height }, credentials);
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(body.messages[0].content).toBe(`product hero shot\nAspect ratio: ${expectedRatio}.`);
  });

  it('does not duplicate an aspect ratio already present in the prompt or append one when dimensions are omitted', async () => {
    const provider = new CustomOpenAICompatibleProvider(chatCapabilities, 'openai-chat');
    for (const [prompt, dims] of [
      ['生成海报英文版，尺寸1:1', { width: 2048, height: 2048 }],
      ['海报 1:1', { width: 2048, height: 2048 }],
      ['生成海报英文版，1比1构图', { width: 2048, height: 2048 }],
      ['双11 11:11 促销海报 1:1', { width: 2048, height: 2048 }],
      ['a clean product photo', {}],
    ] as const) {
      mockFetch(chatResponse);
      await provider.generate({ model: 'gpt-image-2', prompt, ...dims }, credentials);
      const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
      expect(body.messages[0].content).toBe(prompt);
    }
  });

  it('appends the aspect-ratio hint when digits like 11:11 or 11:10 only contain 1:1 as a substring', async () => {
    const provider = new CustomOpenAICompatibleProvider(chatCapabilities, 'openai-chat');
    for (const prompt of ['双11 11:11 促销海报', '限时抢购 11:10 开售', '满21比10立减']) {
      mockFetch(chatResponse);
      await provider.generate({ model: 'gpt-image-2', prompt, width: 2048, height: 2048 }, credentials);
      const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
      expect(body.messages[0].content).toBe(`${prompt}\nAspect ratio: 1:1.`);
    }
  });
});
