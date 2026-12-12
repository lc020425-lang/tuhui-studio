import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiConfigFindMany: vi.fn(),
  siteConfigFindMany: vi.fn(),
}));

vi.mock('../src/utils/prisma', () => ({
  prisma: {
    apiConfig: { findMany: mocks.apiConfigFindMany },
    siteConfig: { findMany: mocks.siteConfigFindMany },
  },
}));

import { getUnifiedModelCatalog } from '../src/modules/catalog/catalog.service';
import { imageModelPresetsKey, IMAGE_SCALE_SIZES } from '../src/services/imageModelPresets';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getUnifiedModelCatalog contract alignment', () => {
  it('delegates ratios and output options to imageModelPresets and exposes built-in OpenAI gpt-image multi-reference', async () => {
    mocks.apiConfigFindMany.mockResolvedValue([
      {
        provider: 'openai',
        displayName: 'OpenAI',
        models: JSON.stringify(['gpt-image-1', 'codex-gpt-image-2', 'gpt-image-2.6', 'dall-e-2', 'dall-e-3']),
        capabilities: null,
        apiProtocol: null,
      },
      {
        provider: 'custom-grok-channel',
        displayName: 'Custom Grok',
        models: JSON.stringify(['grok-imagine-image-quality', 'gpt-image-2.6-flare']),
        capabilities: JSON.stringify({
          'grok-imagine-image-quality': { textToImage: true, imageToImage: true, strength: false },
          'gpt-image-2.6-flare': { textToImage: true, imageToImage: true, strength: false },
        }),
        apiProtocol: 'openai-images',
      },
    ]);

    mocks.siteConfigFindMany.mockImplementation(async ({ where }: { where: { key: { in: string[] } } }) => {
      if (where.key.in.includes('default_provider')) {
        return [
          { key: 'default_provider', value: 'openai' },
          { key: 'default_model', value: 'gpt-image-1' },
        ];
      }
      return [
        {
          key: imageModelPresetsKey('custom-grok-channel'),
          value: JSON.stringify({
            'grok-imagine-image-quality': {
              sizes: IMAGE_SCALE_SIZES['1k'],
              resolution: '1k',
              resolutions: ['1k', '2k', '4k'],
              quality: 'medium',
            },
          }),
        },
      ];
    });

    const catalog = await getUnifiedModelCatalog();
    const byKey = new Map(catalog.models.map(item => [`${item.provider}/${item.model}`, item]));

    const gpt1 = byKey.get('openai/gpt-image-1')!;
    expect(gpt1.supportsMultiReference).toBe(true);
    expect(gpt1.resolutions).toEqual([]);
    expect(gpt1.supportsHighResolution).toBe(false);
    expect(gpt1.qualities).toEqual(['auto', 'low', 'medium', 'high']);
    expect(gpt1.aspectRatios).toEqual(['1:1', '4:5', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9']);

    const dalle2 = byKey.get('openai/dall-e-2')!;
    expect(dalle2.aspectRatios).toEqual(['1:1']);
    expect(dalle2.resolutions).toEqual([]);
    expect(dalle2.supportsMultiReference).toBe(false);

    const dalle3 = byKey.get('openai/dall-e-3')!;
    expect(dalle3.supportsMultiReference).toBe(false);
    expect(dalle3.resolutions).toEqual([]);

    const customGrok = byKey.get('custom-grok-channel/grok-imagine-image-quality')!;
    expect(customGrok.resolutions).toEqual(['1k', '2k']);
    expect(customGrok.supportsHighResolution).toBe(true);

    const codex = byKey.get('openai/codex-gpt-image-2')!;
    expect(codex.supportsMultiReference).toBe(true);
    expect(codex.qualities).toEqual(['auto', 'low', 'medium', 'high']);
    expect(codex.supportsGif).toBe(false);

    expect(catalog.capabilities.supportedOutputFormats).toEqual(['png', 'jpeg', 'webp', 'gif']);
    expect(catalog.capabilities.gifModels).toEqual([
      'custom-grok-channel/gpt-image-2.6-flare',
      'openai/gpt-image-2.6',
    ]);
  });
});
