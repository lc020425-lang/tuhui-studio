import { afterEach, describe, expect, it, vi } from 'vitest';
import { doubaoImageSize, DoubaoProvider } from '../src/services/aiProviders/doubao';
import { grokImageAspectRatio, GrokProvider } from '../src/services/aiProviders/grok';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DoubaoProvider size mapping', () => {
  it('maps all standard ratios to Ark Seedream 2K and 4K pixel dimensions meeting pixel bounds', () => {
    const cases: Array<[string, string, string]> = [
      ['1:1', '2048x2048', '4096x4096'],
      ['4:5', '1856x2320', '3264x4080'],
      ['3:4', '1728x2304', '3072x4096'],
      ['2:3', '1664x2496', '2720x4080'],
      ['9:16', '1440x2560', '2304x4096'],
      ['4:3', '2304x1728', '4096x3072'],
      ['3:2', '2496x1664', '4080x2720'],
      ['16:9', '2560x1440', '4096x2304'],
      ['21:9', '3024x1296', '4032x1728'],
    ];

    for (const [aspectRatio, expected2k, expected4k] of cases) {
      const s2k = doubaoImageSize({ model: 'doubao-seedream-5-0-260128', prompt: 'cup', aspectRatio, resolution: '2k' });
      const s4k = doubaoImageSize({ model: 'doubao-seedream-5-0-260128', prompt: 'cup', aspectRatio, resolution: '4k' });
      expect(s2k).toBe(expected2k);
      expect(s4k).toBe(expected4k);

      for (const dim of [s2k, s4k]) {
        const [w, h] = dim.split('x').map(Number);
        expect(w * h).toBeGreaterThanOrEqual(3_686_400);
        expect(w * h).toBeLessThanOrEqual(16_777_216);
        expect(Math.max(w, h)).toBeLessThanOrEqual(4096);
      }
    }

    // Custom ratio (5:7) generates aligned pixel dimensions within Ark bounds
    const custom = doubaoImageSize({ model: 'doubao-seedream-5-0-260128', prompt: 'cup', aspectRatio: '5:7', resolution: '2k' });
    const [cw, ch] = custom.split('x').map(Number);
    expect(cw % 16).toBe(0);
    expect(ch % 16).toBe(0);
    expect(cw * ch).toBeGreaterThanOrEqual(3_686_400);
    expect(Math.abs((cw / ch) - (5 / 7))).toBeLessThan(0.02);
  });

  it('sends mapped pixel widthxheight instead of hardcoded 2K on generate()', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchMock);

    const provider = new DoubaoProvider();
    await provider.generate(
      { model: 'doubao-seedream-5-0-260128', prompt: 'tea bottle', width: 1536, height: 2048, resolution: '2k' },
      { apiKey: 'test-key', baseUrl: 'https://ark.invalid/api/v3' },
    );

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.size).toBe('1728x2304');
  });
});

describe('GrokProvider 7-ratio log-distance mapping', () => {
  it('supports all 7 xAI native ratios and maps 4:5 via log-distance to 3:4', () => {
    expect(grokImageAspectRatio(1024, 1024)).toBe('1:1');
    expect(grokImageAspectRatio(1024, 768)).toBe('4:3');
    expect(grokImageAspectRatio(768, 1024)).toBe('3:4');
    expect(grokImageAspectRatio(1536, 1024)).toBe('3:2');
    expect(grokImageAspectRatio(1024, 1536)).toBe('2:3');
    expect(grokImageAspectRatio(1536, 864)).toBe('16:9');
    expect(grokImageAspectRatio(864, 1536)).toBe('9:16');
    expect(grokImageAspectRatio(1024, 1280)).toBe('3:4');
    expect(grokImageAspectRatio(1024, 1024, '2:3')).toBe('2:3');
  });

  it('sends mapped 7-ratio aspect_ratio on generate() and rejects 4k', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ data: [{ b64_json: 'iVBORw0KGgo=' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GrokProvider();
    await provider.generate(
      { model: 'grok-imagine-image', prompt: 'watch photo', width: 1024, height: 1536, resolution: '2k' },
      { apiKey: 'test-key', baseUrl: 'https://api.x.ai/v1' },
    );
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.aspect_ratio).toBe('2:3');
    expect(body.resolution).toBe('2k');

    await expect(provider.generate(
      { model: 'grok-imagine-image', prompt: 'watch photo', resolution: '4k' },
      { apiKey: 'test-key', baseUrl: 'https://api.x.ai/v1' },
    )).rejects.toThrow(/1K、2K/);
  });
});
