import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@ic/lib/localforage-storage', () => ({ localForageStorage: { getItem: async () => null, setItem: vi.fn(), removeItem: vi.fn() }, createAccountFileStore: () => ({ getItem: async () => null, setItem: vi.fn(), removeItem: vi.fn() }) }));
import * as api from '../src/api';

import type { PublicProvider } from '../src/api';
import type { AiConfig } from '../src/infinite-canvas/stores/use-config-store';
import { defaultConfig, normalizeChannelModels } from '../src/infinite-canvas/stores/use-config-store';
import { hydrateCanvasAccount, selectCanvasAccount } from '../src/infinite-canvas/lib/canvas-account';
import { requestEdit, requestGeneration } from '../src/infinite-canvas/services/api/image';
import * as imageStorage from '../src/infinite-canvas/services/image-storage';
import { buildImageReferencePromptText, imageReferenceLabel } from '../src/infinite-canvas/lib/image-reference-prompt';
import { buildImageGenerationMetadata } from '../src/infinite-canvas/lib/canvas/canvas-node-factory';
import { maskEditAspectRatio } from '../src/services/maskEdit';
import {
  applyPlatformChannel,
  buildPlatformChannel,
  fetchPlatformChannel,
  isPlatformModelValue,
  parsePlatformModelName,
  platformModelName,
  platformRequestImages,
  toPlatformSize,
  toPlatformVideoFrames,
  toPlatformVideoSize,
} from '../src/infinite-canvas/services/api/platform-bridge';

const providers: PublicProvider[] = [
  {
    provider: 'openai',
    label: 'OpenAI',
    models: ['gpt-image-1', 'dall-e-3'],
    aspectRatios: { 'gpt-image-1': ['3:4', '1:1', '16:9'], 'dall-e-3': ['1:1'] },
    capabilities: {
      'gpt-image-1': { textToImage: true, imageToImage: true, strength: false, maskEditing: true },
      'dall-e-3': { textToImage: true, imageToImage: false, strength: false },
    },
  },
  {
    provider: 'local-sd',
    label: '本地 SD',
    models: ['sdxl-turbo'],
    capabilities: { 'sdxl-turbo': { textToImage: true, imageToImage: true, strength: true } },
  },
];

describe('platform canvas bridge', () => {
  it('encodes and decodes provider/model pairs', () => {
    const name = platformModelName('openai', 'gpt-image-1');
    expect(name).toBe('openai|gpt-image-1');
    expect(parsePlatformModelName(name)).toEqual({ provider: 'openai', model: 'gpt-image-1' });
    expect(parsePlatformModelName('gpt-image-1')).toBeNull();
  });

  it('builds a single channel from every provider model', () => {
    const channel = buildPlatformChannel(providers);
    expect(channel.id).toBe('platform');
    expect(channel.models.map(model => model.name)).toEqual(['openai|gpt-image-1', 'openai|dall-e-3', 'local-sd|sdxl-turbo']);
    expect(channel.models.every(model => model.capability === 'image')).toBe(true);
    expect(channel.baseUrl.startsWith('platform://')).toBe(true);
  });

  it('skips models that cannot produce images', () => {
    const channel = buildPlatformChannel([
      { provider: 'x', models: ['text-only'], capabilities: { 'text-only': { textToImage: false, imageToImage: false, strength: false } } },
    ]);
    expect(channel.models).toEqual([]);
  });

  it('replaces canvas channels with the platform channel and points models at it', () => {
    const channel = buildPlatformChannel(providers);
    const patch = applyPlatformChannel(defaultConfig, channel);
    const config = { ...defaultConfig, ...patch } as AiConfig;
    expect(config.channels).toHaveLength(1);
    expect(config.channels[0].id).toBe('platform');
    expect(isPlatformModelValue(config.imageModel)).toBe(true);
    expect(isPlatformModelValue(config.model)).toBe(true);
    expect(config.imageModel).toBe('platform::openai|gpt-image-1');
  });

  it('keeps the current platform model when it is still available', () => {
    const channel = buildPlatformChannel(providers);
    const current = { ...defaultConfig, model: 'platform::local-sd|sdxl-turbo', imageModel: 'platform::local-sd|sdxl-turbo' } as AiConfig;
    const patch = applyPlatformChannel(current, channel);
    expect(patch.model).toBe('platform::local-sd|sdxl-turbo');
    expect(patch.imageModel).toBe('platform::local-sd|sdxl-turbo');
  });

  it('clears disabled model selections when the catalog is genuinely empty', () => {
    const patch = applyPlatformChannel({ ...defaultConfig, imageModel: 'platform::old|image', videoModel: 'platform::old|video' }, buildPlatformChannel([]));
    expect(patch).toMatchObject({ models: [], model: '', imageModel: '', videoModel: '', textModel: '', audioModel: '' });
  });

  it('does not disguise a failed catalog fetch as an empty catalog', async () => {
    vi.spyOn(api, 'getImageModelProviders').mockRejectedValue(new Error('catalog offline'));
    vi.spyOn(api, 'getVideoModelProviders').mockResolvedValue([]);
    await expect(fetchPlatformChannel()).rejects.toThrow('catalog offline');
  });

  it.each(api.IMAGE_ASPECT_RATIOS)('submits predefined ratio %s without changing its shape', ratio => {
    expect(toPlatformSize(ratio, api.IMAGE_ASPECT_RATIOS)).toEqual({ aspectRatio: ratio });
  });
  it.each([['2048x2048', '1:1'], ['800X1000', '4:5'], ['6:8', '3:4'], ['10:7', '10:7'], ['9000:3000', '3:1']])('reduces custom or pixel size %s to %s', (value, expected) => {
    expect(toPlatformSize(value, api.IMAGE_ASPECT_RATIOS)).toEqual({ customAspectRatio: expected });
  });
  it.each(['4:1', '1:4', '0:1', '-1:1', '1001:1000', 'not-a-ratio', '0x0', '1.5:1'])('rejects invalid ratio %s', value => {
    expect(() => toPlatformSize(value, api.IMAGE_ASPECT_RATIOS)).toThrow(/比例/);
  });
  it.each([undefined, '', 'auto'])('uses the first supported preset for %s', value => {
    expect(toPlatformSize(value, ['3:4', '1:1'])).toEqual({ aspectRatio: '3:4' });
  });
  it('reports unsupported presets with the actual choices', () => {
    expect(() => toPlatformSize('16:9', ['3:4', '1:1'])).toThrow(/3:4.*1:1/);
    expect(() => toPlatformSize('auto', [])).toThrow(/比例/);
  });
  it('retains per-model aspect ratios through channel normalization', () => {
    const channel = buildPlatformChannel(providers);
    expect(channel.models[0].aspectRatios).toEqual(['3:4', '1:1', '16:9']);
    expect(normalizeChannelModels(channel.models)[0].aspectRatios).toEqual(['3:4', '1:1', '16:9']);
  });

  it('merges video models onto the same platform channel', () => {
    const channel = buildPlatformChannel(providers, [
      {
        provider: 'agnes',
        models: ['agnes-video', 'text-only'],
        capabilities: {
          'agnes-video': { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true },
          'text-only': { textToImage: false, imageToImage: false, strength: false },
        },
      },
    ]);
    expect(channel.models.map(model => `${model.capability}:${model.name}`)).toEqual([
      'image:openai|gpt-image-1',
      'image:openai|dall-e-3',
      'image:local-sd|sdxl-turbo',
      'video:agnes|agnes-video',
    ]);
    const patch = applyPlatformChannel(defaultConfig, channel);
    expect(patch.imageModel).toBe('platform::openai|gpt-image-1');
    expect(patch.videoModel).toBe('platform::agnes|agnes-video');
  });

  it('maps canvas video sizes onto platform-accepted sizes', () => {
    expect(toPlatformVideoSize('16:9', '720')).toEqual({ width: 1152, height: 648 });
    expect(toPlatformVideoSize('9:16', '720')).toEqual({ width: 648, height: 1152 });
    expect(toPlatformVideoSize('1:1')).toEqual({ width: 768, height: 768 });
    expect(toPlatformVideoFrames('5')).toBe(121);
  });
});

describe('canvas platform submissions', () => {
  const modelValue = 'platform::openai|gpt-image-1';
  const params = { modelValue, prompt: '画杯子', count: 1, size: '3:4', quality: 'high', aspectRatios: ['3:4', '1:1', '16:9'] as api.ImageAspectRatio[] };
  beforeEach(async () => {
    selectCanvasAccount('fixture-token', 'owner'); await hydrateCanvasAccount();
    vi.spyOn(api, 'generate').mockResolvedValue({ id: 'image', pending: false, imageUrl: '/uploads/image.png' });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); selectCanvasAccount(null, null); });
  it('uses platform presets and never sends canvas width, height or quality', async () => {
    const result = await platformRequestImages(params);
    expect(result).toEqual([{ id: 'image', dataUrl: '/uploads/image.png' }]);
    expect(api.generate).toHaveBeenCalledWith(expect.objectContaining({ aspectRatio: '3:4', provider: 'openai', model: 'gpt-image-1', idempotencyKey: expect.any(String) }));
    const payload = vi.mocked(api.generate).mock.calls[0][0];
    for (const field of ['width', 'height', 'quality', 'customAspectRatio']) expect(payload).not.toHaveProperty(field);
  });
  it('validates the configured model ratios at the actual canvas call site', async () => {
    const config = { ...defaultConfig, ...applyPlatformChannel(defaultConfig, buildPlatformChannel(providers)), model: 'platform::openai|dall-e-3', size: '3:4' };
    await expect(requestGeneration(config, '杯子')).rejects.toThrow(/1:1/);
    expect(api.generate).not.toHaveBeenCalled();
  });
  it('uses independent keys per image and reuses only the uncertain submission key', async () => {
    vi.useFakeTimers();
    vi.mocked(api.generate).mockRejectedValueOnce({ code: 'ETIMEDOUT' }).mockResolvedValue({ id: 'image', pending: false, imageUrl: '/uploads/image.png' });
    const result = platformRequestImages({ ...params, count: 2 });
    const settled = result.then(value => ({ value }), error => ({ error }));
    await vi.advanceTimersByTimeAsync(600);
    expect(await settled).toHaveProperty('value');
    const calls = vi.mocked(api.generate).mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[0][0].idempotencyKey).toEqual(expect.any(String));
    expect(calls[1][0].idempotencyKey).toBe(calls[0][0].idempotencyKey);
    expect(calls[2][0].idempotencyKey).not.toBe(calls[0][0].idempotencyKey);
  });
  it.each(['cancel', 'account-switch'])('does not retry into a stale canvas after %s', async action => {
    vi.useFakeTimers(); const controller = new AbortController();
    vi.mocked(api.generate).mockImplementationOnce(async () => { if (action === 'cancel') controller.abort(); else selectCanvasAccount('other-token', 'other'); throw { code: 'ETIMEDOUT' }; });
    const result = platformRequestImages({ ...params, signal: controller.signal }).catch(error => error);
    await vi.advanceTimersByTimeAsync(600);
    expect(await result).toMatchObject({ name: 'AbortError' });
    expect(api.generate).toHaveBeenCalledOnce();
  });
  it('sends only the first reference and describes only that image', async () => {
    const references = [{ id: 'one', name: '商品图', type: 'image/png', dataUrl: 'first', storageKey: 'image:first' }, { id: 'two', name: '背景图', type: 'image/png', dataUrl: 'second', storageKey: 'image:second' }];
    const read = vi.spyOn(imageStorage, 'imageToDataUrl').mockImplementation(async reference => reference.dataUrl || '');
    const config = { ...defaultConfig, ...applyPlatformChannel(defaultConfig, buildPlatformChannel(providers)), model: modelValue, size: '3:4', systemPrompt: '', count: '1' };
    await requestEdit(config, '修改杯子', references);
    expect(read).toHaveBeenCalledOnce(); expect(read).toHaveBeenCalledWith(references[0]);
    expect(api.generate).toHaveBeenCalledWith(expect.objectContaining({ sourceImage: 'first', prompt: buildImageReferencePromptText('修改杯子', references.slice(0, 1)) }));
    expect(buildImageGenerationMetadata('edit', config, 1, references).generationWarning).toBe('平台模型当前只使用第 1 张参考图');
    expect(buildImageGenerationMetadata('edit', config, 1, references.slice(0, 1)).generationWarning).toBeUndefined();
  });
  it('removes generated labels for references that are not sent', async () => {
    const references = [{ id: 'one', name: '商品', type: 'image/png', dataUrl: 'first' }, { id: 'two', name: '背景', type: 'image/png', dataUrl: 'second' }];
    vi.spyOn(imageStorage, 'imageToDataUrl').mockResolvedValue('first');
    const config = { ...defaultConfig, ...applyPlatformChannel(defaultConfig, buildPlatformChannel(providers)), model: modelValue, size: '3:4', systemPrompt: '', count: '1' };
    await requestEdit(config, '使用' + imageReferenceLabel(0) + '，背景为' + imageReferenceLabel(1), references);
    expect(vi.mocked(api.generate).mock.calls[0][0].prompt).not.toContain(imageReferenceLabel(1));
  });
  it('derives canvas mask output from the original image instead of canvas size', async () => {
    vi.stubGlobal('Image', class { src = ''; naturalWidth = 800; naturalHeight = 1000; async decode() {} });
    await platformRequestImages({ ...params, size: '16:9', sourceImage: 'original', mask: 'mask', maskMode: 'guided' });
    const payload = vi.mocked(api.generate).mock.calls[0][0];
    expect(payload).toMatchObject({ sourceImage: 'original', mask: 'mask', maskMode: 'guided', customAspectRatio: '4:5' });
    expect(payload).not.toHaveProperty('aspectRatio');
  });
  it('refuses a mask task when its original image dimensions cannot be read', async () => {
    vi.stubGlobal('Image', class { src = ''; async decode() { throw new Error('broken image'); } });
    await expect(platformRequestImages({ ...params, sourceImage: 'broken', mask: 'mask' })).rejects.toThrow(/原图/);
    expect(api.generate).not.toHaveBeenCalled();
  });
});

describe('mask aspect selection', () => {
  it.each([[800, 1000, '4:5'], [1920, 1080, '16:9'], [700, 500, '7:5']])('preserves the reduced original ratio %s:%s', (width, height, expected) => {
    expect(maskEditAspectRatio(Number(width), Number(height), ['1:1'])).toEqual({ customAspectRatio: expected });
  });
  it('uses the closest supported preset only when the original ratio cannot be submitted', () => {
    expect(maskEditAspectRatio(100, 1000, ['1:1', '9:16'])).toEqual({ aspectRatio: '9:16' });
    expect(maskEditAspectRatio(1000, 100, ['1:1', '16:9'])).toEqual({ aspectRatio: '16:9' });
    expect(maskEditAspectRatio(1921, 1080, ['1:1', '16:9'])).toEqual({ aspectRatio: '16:9' });
    expect(() => maskEditAspectRatio(0, 100, ['1:1'])).toThrow(/原图/);
  });
});
