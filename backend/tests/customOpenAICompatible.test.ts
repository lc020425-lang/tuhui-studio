import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CustomOpenAICompatibleProvider,
  resolveGeminiNativeBaseUrl,
} from '../src/services/aiProviders/customOpenAICompatible';
import * as proxyFetch from '../src/services/aiProviders/proxyFetch';
import { gptImageQuality } from '../src/services/aiProviders/openai';

const credentials = { apiKey: 'test-key', baseUrl: 'https://provider.invalid/v1' };
const capabilities = {
  'gemini-image-model': { textToImage: true, imageToImage: true, strength: false },
};
const sourceImage = 'data:image/png;base64,aGVsbG8=';
const maskImage = 'data:image/png;base64,bWFzaw==';

function mockFetch(body: ConstructorParameters<typeof Response>[0], contentType = 'application/json', status = 200) {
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

  it.each([[1024, 1024], [2048, 2048], [4096, 4096], [1792, 1024], [1024, 1792]])('forwards %sx%s for generation and editing', async (width, height) => {
    for (const editing of [false, true]) {
      mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/png' }] }));
      const provider = new CustomOpenAICompatibleProvider(grokCapabilities, 'openai-images');
      await provider.generate({
        model: 'gpt-image-2', prompt: 'a cat', width, height,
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
    await provider.generate({ model: 'gpt-image-2', prompt: 'a cat', seed: 42 }, credentials);
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(body.seed).toBe(42);
    expect(body.prompt).toBe('a cat');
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

  it('materializes a Grok URL hosted on the provider itself', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.endsWith('/images/edits')) {
        return new Response(JSON.stringify({
          data: [{ url: 'https://provider.invalid/v1/files/generated.png' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      expect(url).toBe('https://127.0.0.1/v1/files/generated.png');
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

  it('downloads a Grok CDN URL through the configured proxy and never hits fetch directly', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const throughProxy = vi.spyOn(proxyFetch, 'fetchThroughProxy').mockResolvedValue(
      new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }),
    );
    vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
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
    vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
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


describe('paid image requests never replay an unknown outcome', () => {
  afterEach(() => vi.useRealTimers());
  it.each([429, 502, 503, 504])('sends a POST only once after HTTP %s', async status => {
    vi.useFakeTimers(); mockFetch(JSON.stringify({ error: 'fixture transient response' }), 'application/json', status);
    const provider = new CustomOpenAICompatibleProvider({ 'fixture-image': { textToImage: true, imageToImage: true, strength: false } }, 'openai-images');
    const pending = provider.generate({ model: 'fixture-image', prompt: 'Synthetic connectivity check' }, credentials).catch(error => error);
    await vi.advanceTimersByTimeAsync(20000); expect(await pending).toBeInstanceOf(Error);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not replay an aborted image POST and describes its outcome as unknown', async () => {
    vi.useFakeTimers(); vi.stubGlobal('fetch', vi.fn(async () => { const error = new Error('fixture abort'); error.name = 'AbortError'; throw error; }));
    const provider = new CustomOpenAICompatibleProvider({ 'fixture-image': { textToImage: true, imageToImage: true, strength: false } }, 'openai-images');
    const pending = provider.generate({ model: 'fixture-image', prompt: 'Synthetic connectivity check' }, credentials).catch(error => error);
    await vi.advanceTimersByTimeAsync(20000); const error = await pending; expect(error.message).toContain('结果未知'); expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not include reflected credentials or raw upstream errors in the user-facing error', async () => {
    mockFetch(JSON.stringify({ error: 'private upstream detail ' + credentials.apiKey }), 'application/json', 400);
    const provider = new CustomOpenAICompatibleProvider({ 'fixture-image': { textToImage: true, imageToImage: true, strength: false } }, 'openai-images');
    const error = await provider.generate({ model: 'fixture-image', prompt: 'Synthetic connectivity check' }, credentials).catch(error => error);
    expect(error.message).toContain('HTTP 400'); expect(error.message).not.toContain(credentials.apiKey); expect(error.message).not.toContain('private upstream detail');
  });
  it('rejects redirects for image generation rather than forwarding the request to another endpoint', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    const provider = new CustomOpenAICompatibleProvider({ 'fixture-image': { textToImage: true, imageToImage: true, strength: false } }, 'openai-images');
    await provider.generate({ model: 'fixture-image', prompt: 'Synthetic connectivity check' }, credentials);
    expect(vi.mocked(fetch).mock.calls[0][1]?.redirect).toBe('error');
  });
});
