import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CustomOpenAICompatibleProvider,
  isGptImageModel,
  normalizeGptImageSize,
  openAIImageRequestValues,
  validateGptImageOptions,
} from '../src/services/aiProviders/customOpenAICompatible';
import type { GenerateOptions } from '../src/services/aiProviders/types';
import {
  modelQualityCapability,
  modelSupportsQuality,
  validateImageModelPresets,
  validateUserImageOutputChoices,
} from '../src/services/imageModelPresets';
import type { ImageModelPresets } from '../src/services/imageModelPresets';
import { resolveGenerationSeed } from '../src/services/generationRunner';

const credentials = { apiKey: 'test-key', baseUrl: 'https://provider.invalid/v1' };
const provider = new CustomOpenAICompatibleProvider({}, 'openai-images');

function mockFetch(body: string | Buffer, contentType = 'application/json', status = 200) {
  const mock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(body, {
    status,
    headers: { 'content-type': contentType },
  }));
  vi.stubGlobal('fetch', mock);
  return mock;
}

type FetchMock = ReturnType<typeof mockFetch>;

function sentJsonBody(mock: FetchMock): Record<string, unknown> {
  return JSON.parse(String(mock.mock.calls[0]?.[1]?.body));
}

async function pngDataUri(width: number, height: number): Promise<string> {
  const bytes = await sharp({ create: { width, height, channels: 4, background: '#00ff00' } }).png().toBuffer();
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('gpt-image 请求参数', () => {
  it('sends the full gpt-image-2.5 / 2.6 parameter set and drops the ignored strength', async () => {
    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    const options: GenerateOptions = {
      model: 'gpt-image-2.6',
      prompt: 'a transparent glass bottle',
      quality: 'xhigh',
      background: 'transparent',
      moderation: 'low',
      inputFidelity: 'high',
      outputFormat: 'webp',
      outputCompression: 80,
      responseFormat: 'b64_json',
      seed: 42,
      strength: 0.5,
    };
    await provider.generate(options, credentials);

    const body = sentJsonBody(mock);
    expect(String(mock.mock.calls[0]?.[0])).toBe('https://provider.invalid/v1/images/generations');
    expect(body).toMatchObject({
      model: 'gpt-image-2.6',
      quality: 'xhigh',
      background: 'transparent',
      moderation: 'low',
      output_format: 'webp',
      output_compression: 80,
      response_format: 'b64_json',
      seed: 42,
      n: 1,
      size: '1024x1024',
    });
    // input_fidelity 仅在 /v1/images/edits 生效；strength 仍不出站。
    expect(body).not.toHaveProperty('input_fidelity');
    expect(body).not.toHaveProperty('strength');
  });

  it('forwards input_fidelity, background, and moderation on /v1/images/edits', async () => {
    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    const png = await pngDataUri(48, 48);
    await provider.generate({
      model: 'gpt-image-2.6-flare',
      prompt: 'keep product logo intact on transparent background',
      quality: 'max',
      background: 'transparent',
      inputFidelity: 'high',
      moderation: 'low',
      outputFormat: 'png',
      sourceImages: [png, png],
    }, credentials);

    expect(String(mock.mock.calls[0]?.[0])).toBe('https://provider.invalid/v1/images/edits');
    const form = mock.mock.calls[0]?.[1]?.body as FormData;
    expect(form.get('model')).toBe('gpt-image-2.6-flare');
    expect(form.get('quality')).toBe('max');
    expect(form.get('background')).toBe('transparent');
    expect(form.get('input_fidelity')).toBe('high');
    expect(form.get('moderation')).toBe('low');
    expect(form.getAll('image')).toHaveLength(2);
  });

  it('forwards auto and keeps the legacy standard/hd aliases out of the request body', () => {
    expect(openAIImageRequestValues({ model: 'gpt-image-2', prompt: 'a cat', quality: 'auto' }).quality).toBe('auto');
    expect(openAIImageRequestValues({ model: 'gpt-image-2', prompt: 'a cat', quality: 'standard' }).quality).toBe('medium');
    expect(openAIImageRequestValues({ model: 'gpt-image-2', prompt: 'a cat', quality: 'hd' }).quality).toBe('high');
    expect(openAIImageRequestValues({ model: 'gpt-image-2', prompt: 'a cat' })).not.toHaveProperty('quality');
  });

  it('only sends output_compression when the output format can carry it', () => {
    const webp = openAIImageRequestValues({ model: 'gpt-image-2.5', prompt: 'a cat', outputFormat: 'webp', outputCompression: 60 });
    expect(webp.output_compression).toBe(60);
    const png = openAIImageRequestValues({ model: 'gpt-image-2.5', prompt: 'a cat', outputFormat: 'png', outputCompression: 60 });
    expect(png).not.toHaveProperty('output_compression');
  });

  it('forwards an explicit seed unchanged', async () => {
    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    await provider.generate({ model: 'gpt-image-2', prompt: 'a cat', seed: 12_345 }, credentials);
    expect(sentJsonBody(mock).seed).toBe(12_345);
  });

  it('forwards the per-task random seed produced at submission time', async () => {
    const seed = resolveGenerationSeed();
    expect(Number.isInteger(seed)).toBe(true);
    expect(seed).toBeGreaterThanOrEqual(0);
    expect(seed).toBeLessThanOrEqual(2_147_483_647);
    // A batch must not collapse onto one style, so repeated resolution keeps changing.
    expect(new Set(Array.from({ length: 8 }, () => resolveGenerationSeed())).size).toBeGreaterThan(1);

    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    await provider.generate({ model: 'gpt-image-2', prompt: 'a cat', seed }, credentials);
    expect(sentJsonBody(mock).seed).toBe(seed);
  });

  it.each([-1, 1.5, 2_147_483_648])('rejects the invalid seed %s locally without calling the upstream', async seed => {
    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    await expect(provider.generate({ model: 'gpt-image-2', prompt: 'a cat', seed }, credentials))
      .rejects.toThrow(/seed 必须是 0 到 2147483647 之间的整数/);
    expect(mock).not.toHaveBeenCalled();
  });

  it('rejects xhigh on gpt-image-2 locally without calling the upstream', async () => {
    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    await expect(provider.generate({ model: 'gpt-image-2', prompt: 'a cat', quality: 'xhigh' }, credentials))
      .rejects.toThrow(/gpt-image-2 不支持画质 xhigh（可用：auto、low、medium、high）/);
    expect(mock).not.toHaveBeenCalled();
  });

  it('accepts xhigh and max on gpt-image-2.5 and gpt-image-2.6 variants, rejecting gpt-image-2', async () => {
    await expect(validateGptImageOptions({ model: 'gpt-image-2.5', prompt: 'a cat', quality: 'max' })).resolves.toBeUndefined();
    await expect(validateGptImageOptions({ model: 'gpt-image-2.6', prompt: 'a cat', quality: 'xhigh' })).resolves.toBeUndefined();
    await expect(validateGptImageOptions({ model: 'gpt-image-2.6-sunburst', prompt: 'a cat', quality: 'max' })).resolves.toBeUndefined();
    await expect(validateGptImageOptions({ model: 'gpt-image-2', prompt: 'a cat', quality: 'max' }))
      .rejects.toThrow(/画质/);
  });

  it('rejects transparent background paired with jpeg locally without calling upstream', async () => {
    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    await expect(provider.generate({
      model: 'gpt-image-2.6',
      prompt: 'a cat with transparent background',
      background: 'transparent',
      outputFormat: 'jpeg',
    }, credentials)).rejects.toThrow(/透明背景仅支持 PNG 或 WebP/);
    expect(mock).not.toHaveBeenCalled();
  });

  it('rejects invalid background, inputFidelity, or moderation locally', async () => {
    await expect(validateGptImageOptions({
      model: 'gpt-image-2.6',
      prompt: 'a cat',
      background: 'obsolete-background' as GenerateOptions['background'],
    })).rejects.toThrow(/background 只能是/);
    await expect(validateGptImageOptions({
      model: 'gpt-image-2.6',
      prompt: 'a cat',
      inputFidelity: 'ultra' as GenerateOptions['inputFidelity'],
    })).rejects.toThrow(/inputFidelity 只能是/);
    await expect(validateGptImageOptions({
      model: 'gpt-image-2.6',
      prompt: 'a cat',
      moderation: 'none' as GenerateOptions['moderation'],
    })).rejects.toThrow(/moderation 只能是/);
  });

  it('rejects an out-of-range output compression', async () => {
    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    await expect(provider.generate({
      model: 'gpt-image-2.5',
      prompt: 'a cat',
      outputFormat: 'jpeg',
      outputCompression: 101,
    }, credentials)).rejects.toThrow(/outputCompression 必须是 0 到 100 之间的整数/);
    expect(mock).not.toHaveBeenCalled();
  });

  it('rejects a size that is neither auto nor widthxheight', async () => {
    await expect(validateGptImageOptions({
      model: 'gpt-image-2', prompt: 'a cat', width: 100_000, height: 1024,
    })).rejects.toThrow(/尺寸格式不合法/);
    await expect(validateGptImageOptions({
      model: 'gpt-image-2', prompt: 'a cat', width: 1024, height: 1024,
    })).resolves.toBeUndefined();
    await expect(validateGptImageOptions({
      model: 'gpt-image-2', prompt: 'a cat', width: 2048, height: 2048,
    })).resolves.toBeUndefined();
  });

  it('identifies gpt-image variants including vendor-prefixed aliases and normalizes sizes', async () => {
    for (const model of [
      'gpt-image-1',
      'gpt-image-1.5',
      'gpt-image-2',
      'gpt-image-2.5',
      'gpt-image-2.6-flare',
      'chatgpt-image-latest',
      'openai/gpt-image-2',
      'OPENAI/GPT-IMAGE-2.5',
    ]) {
      expect(isGptImageModel(model)).toBe(true);
    }
    for (const model of ['flux-pro', 'seedream-4', 'dall-e-3', 'gpt-4o-image', 'openai/']) {
      expect(isGptImageModel(model)).toBe(false);
    }

    expect(normalizeGptImageSize(2048, 2048)).toBe('1024x1024');
    expect(normalizeGptImageSize(2048, 1152)).toBe('1536x1024');
    expect(normalizeGptImageSize(1536, 1024)).toBe('1536x1024');
    expect(normalizeGptImageSize(1152, 2048)).toBe('1024x1536');
    expect(normalizeGptImageSize(1024, 1536)).toBe('1024x1536');

    expect(openAIImageRequestValues({
      model: 'openai/gpt-image-2',
      prompt: 'studio poster',
      width: 2048,
      height: 2048,
      quality: 'standard',
      outputFormat: 'png',
    })).toMatchObject({
      model: 'openai/gpt-image-2',
      size: '1024x1024',
      quality: 'medium',
      output_format: 'png',
    });

    await expect(validateGptImageOptions({ model: 'openai/gpt-image-2.5', prompt: 'a cat', quality: 'xhigh' })).resolves.toBeUndefined();
    await expect(validateGptImageOptions({ model: 'openai/gpt-image-2', prompt: 'a cat', quality: 'xhigh' })).rejects.toThrow(/不支持画质 xhigh/);
  });

  it('rejects a mask whose size differs from the reference image', async () => {
    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    await expect(provider.generate({
      model: 'gpt-image-2',
      prompt: 'replace the masked area',
      sourceImage: await pngDataUri(64, 64),
      mask: await pngDataUri(32, 32),
    }, credentials)).rejects.toThrow(/蒙版尺寸（32x32）必须与参考图（64x64）一致/);
    expect(mock).not.toHaveBeenCalled();
  });

  it('keeps sending a matching mask', async () => {
    const mock = mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    const png = await pngDataUri(48, 48);
    await provider.generate({ model: 'gpt-image-2', prompt: 'edit', sourceImage: png, mask: png }, credentials);
    expect(String(mock.mock.calls[0]?.[0])).toBe('https://provider.invalid/v1/images/edits');
    expect(((mock.mock.calls[0]?.[1]?.body) as FormData).get('mask')).toBeInstanceOf(Blob);
  });
});

describe('画质校验的三层顺序与报错区分', () => {
  it('lets gpt-image-2.5 and 2.6 variants through with xhigh/max at the preset layer', () => {
    expect(modelQualityCapability('gpt-image-2.5')).toEqual(['auto', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(modelQualityCapability('gpt-image-2.6')).toEqual(['auto', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(modelQualityCapability('gpt-image-2.6-flare')).toEqual(['auto', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(modelQualityCapability('gpt-image-2')).toEqual(['auto', 'low', 'medium', 'high']);
    expect(modelSupportsQuality('gpt-image-2.5', 'xhigh')).toBe(true);
    expect(modelSupportsQuality('gpt-image-2.5', 'max')).toBe(true);
    expect(modelSupportsQuality('gpt-image-2.6', 'xhigh')).toBe(true);
    expect(modelSupportsQuality('gpt-image-2.6', 'max')).toBe(true);
    expect(modelSupportsQuality('gpt-image-2', 'xhigh')).toBe(false);
    expect(modelSupportsQuality('gpt-image-2', 'max')).toBe(false);
    // Models without a known capability are not constrained at all.
    expect(modelQualityCapability('dall-e-3')).toBeNull();
    expect(modelSupportsQuality('dall-e-3', 'xhigh')).toBe(true);
    // Historical tokens stay available to every model.
    expect(modelSupportsQuality('dall-e-3', 'hd')).toBe(true);
    expect(modelSupportsQuality('grok-imagine-image-quality', 'medium')).toBe(true);
  });

  it('reports "unsupported by this model" separately from "not a quality token"', () => {
    expect(() => validateUserImageOutputChoices('gpt-image-2', {}, { quality: 'xhigh' }))
      .toThrow('模型 gpt-image-2 不支持画质 xhigh');
    expect(() => validateUserImageOutputChoices('gpt-image-2', {}, { quality: 'ultra' }))
      .toThrow('Unsupported image quality: ultra');
    // No administrator list means no narrowing, so a supported level needs no extra permission.
    expect(() => validateUserImageOutputChoices('gpt-image-2.5', {}, { quality: 'xhigh' })).not.toThrow();
    // An explicit list narrows; a level outside it gets its own message.
    const narrowed: ImageModelPresets = {
      'gpt-image-2.5': { sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'high', qualities: ['low', 'high'] },
    };
    expect(() => validateUserImageOutputChoices('gpt-image-2.5', narrowed, { quality: 'xhigh' }))
      .toThrow('该模型的此画质未被启用（可用：low、high）');
  });

  it('rejects publishing an unsupported quality in an administrator preset', () => {
    const preset = (quality: string) => ({
      'gpt-image-2': { sizes: { '1:1': { width: 1024, height: 1024 } }, quality, qualities: [...new Set(['high', quality])] },
    });
    expect(() => validateImageModelPresets(preset('xhigh'), ['gpt-image-2']))
      .toThrow('模型 gpt-image-2 不支持画质 xhigh');
    expect(() => validateImageModelPresets(preset('max'), ['gpt-image-2'])).toThrow(/不支持画质 max/);
    expect(() => validateImageModelPresets(preset('high'), ['gpt-image-2'])).not.toThrow();
  });
});

describe('gpt-image 响应解析', () => {
  it('reads a top-level image_edit.completed event', async () => {
    mockFetch(JSON.stringify({ type: 'image_edit.completed', b64_json: 'aW1hZ2U=' }));
    const result = await provider.generate({
      model: 'gpt-image-2', prompt: 'edit', sourceImage: 'data:image/png;base64,aGVsbG8=',
    }, credentials);
    expect(result.imageUrl).toBe('data:image/png;base64,aW1hZ2U=');
    expect(result.mimeType).toBe('image/png');
  });

  it('reads a top-level image_generation.completed event', async () => {
    mockFetch(JSON.stringify({ type: 'image_generation.completed', b64_json: 'aW1hZ2U=' }));
    const result = await provider.generate({ model: 'gpt-image-2', prompt: 'a cat' }, credentials);
    expect(result.imageUrl).toBe('data:image/png;base64,aW1hZ2U=');
  });

  it('skips partial_image events and keeps the completed one', async () => {
    mockFetch([
      'data: {"type":"image_generation.partial_image","b64_json":"cHJldmlldw=="}',
      'data: {"type":"image_generation.completed","b64_json":"ZmluYWw="}',
      'data: [DONE]',
      '',
    ].join('\n'), 'text/event-stream');
    const result = await provider.generate({ model: 'gpt-image-2', prompt: 'a cat' }, credentials);
    expect(result.imageUrl).toBe('data:image/png;base64,ZmluYWw=');
  });

  it('accepts a single object under data', async () => {
    mockFetch(JSON.stringify({ data: { b64_json: 'aW1hZ2U=' } }));
    const result = await provider.generate({ model: 'gpt-image-2', prompt: 'a cat' }, credentials);
    expect(result.imageUrl).toBe('data:image/png;base64,aW1hZ2U=');
  });

  it.each([
    ['jpeg', 'image/jpeg'],
    ['webp', 'image/webp'],
    ['png', 'image/png'],
  ] as const)('labels a %s response without mime_type as %s', async (outputFormat, mimeType) => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    const options: GenerateOptions = { model: 'gpt-image-2', prompt: 'a cat', outputFormat };
    const result = await provider.generate(options, credentials);
    expect(result.mimeType).toBe(mimeType);
    expect(result.imageUrl.startsWith(`data:${mimeType};base64,`)).toBe(true);
  });

  it('keeps the declared mime_type when the upstream sends one', async () => {
    mockFetch(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=', mime_type: 'image/webp' }] }));
    const result = await provider.generate({ model: 'gpt-image-2', prompt: 'a cat', outputFormat: 'jpeg' }, credentials);
    expect(result.mimeType).toBe('image/webp');
  });
});
