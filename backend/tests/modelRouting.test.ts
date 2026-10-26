import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/prisma', () => ({ prisma: {} }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  channelModelEntries,
  cooldownMs,
  HEALTH_MAX_COOLDOWN_MS,
  healthKey,
  isChannelHealthSignal,
  isFailoverEligible,
  orderLogicalCandidates,
  planLogicalModelSync,
  unionFlags,
  type ChannelRow,
  type LogicalModelRecord,
} from '../src/services/modelRouting';
import { getProvider, parseCustomModelCapabilities } from '../src/services/aiProviders';
import { maskEditingSupported } from '../src/services/aiProviders/types';
import { routeSupportsImageMode } from '../src/services/generationRunner';
import {
  isLogicalProvider,
  isValidLogicalSlug,
  logicalLanguageSelection,
  normalizeLogicalSlug,
  parseLogicalLanguageSelection,
} from '../src/services/logicalProvider';

const imageCaps = (extra: Record<string, boolean> = {}) => ({ textToImage: true, imageToImage: false, strength: false, ...extra });

function channel(provider: string, models: string[], options: Partial<ChannelRow> & { caps?: Record<string, unknown> } = {}): ChannelRow {
  const { caps, ...rest } = options;
  return {
    provider,
    displayName: provider,
    isActive: true,
    models: JSON.stringify(models),
    capabilities: JSON.stringify(caps ?? Object.fromEntries(models.map(model => [model, imageCaps()]))),
    apiProtocol: 'openai-images',
    ...rest,
  };
}

describe('logical provider identifiers', () => {
  it('normalizes slugs and language selections', () => {
    expect(normalizeLogicalSlug(' models/GPT-Image-2 ')).toBe('gpt-image-2');
    expect(isValidLogicalSlug('gpt-image-2')).toBe(true);
    expect(isValidLogicalSlug('GPT')).toBe(false);
    expect(isValidLogicalSlug('a b')).toBe(false);
    expect(isLogicalProvider(' Logical ')).toBe(true);
    expect(logicalLanguageSelection('Claude-Sonnet')).toBe('logical::claude-sonnet');
    expect(parseLogicalLanguageSelection('logical::claude-sonnet')).toBe('claude-sonnet');
    expect(parseLogicalLanguageSelection('custom-a::claude')).toBeNull();
  });
});

describe('channel catalog', () => {
  it('maps custom channels by protocol and per-model flags', () => {
    const image = channel('custom-image-aa', ['gpt-image-2', 'veo-3'], {
      caps: { 'gpt-image-2': imageCaps({ imageToImage: true }), 'veo-3': { textToImage: false, imageToImage: false, strength: false, textToVideo: true } },
    });
    // An image protocol cannot serve the video-only model.
    expect(channelModelEntries(image).map(entry => [entry.capability, entry.upstreamModel])).toEqual([['image', 'gpt-image-2']]);

    const video = channel('custom-video-aa', ['veo-3'], {
      apiProtocol: 'agnes-video',
      caps: { 'veo-3': { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true } },
    });
    expect(channelModelEntries(video).map(entry => entry.capability)).toEqual(['video']);

    const language = channel('custom-lang-aaaa', ['claude-sonnet', 'gpt-5'], {
      apiProtocol: 'openai-messages',
      caps: { 'claude-sonnet': { textToImage: false, imageToImage: false, strength: false, text: true, multimodal: true } },
    });
    expect(channelModelEntries(language)).toEqual([
      { capability: 'text', upstreamModel: 'claude-sonnet', flags: expect.objectContaining({ text: true, multimodal: true }) },
    ]);
  });

  it('treats a language group marker as covering every listed model', () => {
    const language = channel('custom-lang-bbbb', ['m1', 'm2'], {
      apiProtocol: 'anthropic-messages',
      caps: { __group: { textToImage: false, imageToImage: false, strength: false, text: true } },
    });
    expect(channelModelEntries(language).map(entry => entry.upstreamModel)).toEqual(['m1', 'm2']);
  });
});

describe('logical model sync planning', () => {
  it('merges same-named upstream models across channels in channel order', () => {
    const plan = planLogicalModelSync([
      channel('custom-chan-aaa', ['gpt-image-2', 'seedream-4']),
      channel('custom-chan-bbb', ['GPT-Image-2']),
    ], []);
    expect(plan.createModels).toEqual([
      expect.objectContaining({
        capability: 'image', slug: 'gpt-image-2', name: 'gpt-image-2',
        bindings: [
          { provider: 'custom-chan-aaa', upstreamModel: 'gpt-image-2', priority: 1 },
          { provider: 'custom-chan-bbb', upstreamModel: 'GPT-Image-2', priority: 2 },
        ],
      }),
      expect.objectContaining({ slug: 'seedream-4', bindings: [{ provider: 'custom-chan-aaa', upstreamModel: 'seedream-4', priority: 1 }] }),
    ]);
  });

  it('adds new channels last, drops stale bindings and empty managed models, keeps aliases', () => {
    const existing = [
      {
        id: 'm-gpt', capability: 'image', slug: 'gpt-image-2', name: 'GPT Image', managed: true, sortOrder: 1,
        bindings: [
          { id: 'b-a', provider: 'custom-chan-aaa', upstreamModel: 'gpt-image-2', priority: 5 },
          { id: 'b-old', provider: 'custom-chan-gone', upstreamModel: 'gpt-image-2', priority: 1 },
        ],
      },
      { id: 'm-old', capability: 'image', slug: 'flux', name: 'Flux', managed: true, sortOrder: 2, bindings: [{ id: 'b-flux', provider: 'custom-chan-aaa', upstreamModel: 'flux', priority: 1 }] },
      { id: 'm-alias', capability: 'image', slug: 'main', name: '主力', managed: false, sortOrder: 3, bindings: [{ id: 'b-alias', provider: 'custom-chan-bbb', upstreamModel: 'gpt-image-2', priority: 1 }] },
    ];
    const plan = planLogicalModelSync([
      channel('custom-chan-aaa', ['gpt-image-2']),
      channel('custom-chan-bbb', ['gpt-image-2']),
    ], existing);
    expect(plan.removeBindingIds.sort()).toEqual(['b-flux', 'b-old']);
    expect(plan.removeModelIds).toEqual(['m-old']);
    expect(plan.addBindings).toEqual([{ logicalModelId: 'm-gpt', provider: 'custom-chan-bbb', upstreamModel: 'gpt-image-2', priority: 6 }]);
    expect(plan.createModels).toEqual([]);
  });
});

function record(bindings: Array<{ id: string; provider: string; priority: number; enabled?: boolean; active?: boolean; flags?: Record<string, boolean>; protocol?: string }>): LogicalModelRecord {
  return {
    id: 'model-1', capability: 'image', slug: 'gpt-image-2', name: 'GPT Image 2', description: '', enabled: true, sortOrder: 1, managed: true,
    bindings: bindings.map(binding => ({
      id: binding.id,
      provider: binding.provider,
      upstreamModel: 'gpt-image-2',
      priority: binding.priority,
      enabled: binding.enabled !== false,
      channel: channel(binding.provider, ['gpt-image-2'], {
        isActive: binding.active !== false,
        apiProtocol: binding.protocol || 'openai-images',
        caps: { 'gpt-image-2': imageCaps(binding.flags) },
      }),
    })),
  };
}

describe('logical candidate ordering', () => {
  it('orders by priority and skips disabled bindings and inactive channels', () => {
    const candidates = orderLogicalCandidates(record([
      { id: 'b3', provider: 'custom-chan-ccc', priority: 3 },
      { id: 'b1', provider: 'custom-chan-aaa', priority: 1 },
      { id: 'b2', provider: 'custom-chan-bbb', priority: 2, enabled: false },
      { id: 'b4', provider: 'custom-chan-ddd', priority: 0, active: false },
    ]));
    expect(candidates.map(candidate => candidate.provider)).toEqual(['custom-chan-aaa', 'custom-chan-ccc']);
  });

  it('moves cooling routes behind healthy ones without dropping them', () => {
    const now = Date.now();
    const health = new Map([[healthKey('custom-chan-aaa', 'gpt-image-2'), {
      provider: 'custom-chan-aaa', upstreamModel: 'gpt-image-2', consecutiveFailures: 1,
      cooldownUntil: new Date(now + 30_000), lastError: 'HTTP 429', lastFailureAt: new Date(now), lastSuccessAt: null,
    }]]);
    const candidates = orderLogicalCandidates(record([
      { id: 'b1', provider: 'custom-chan-aaa', priority: 1 },
      { id: 'b2', provider: 'custom-chan-bbb', priority: 2 },
    ]), health, undefined, now);
    expect(candidates.map(candidate => [candidate.provider, Boolean(candidate.coolingUntil)])).toEqual([['custom-chan-bbb', false], ['custom-chan-aaa', true]]);
  });

  it('filters routes that cannot serve the request mode', () => {
    const model = record([
      { id: 'b1', provider: 'custom-chan-aaa', priority: 1 },
      { id: 'b2', provider: 'custom-chan-bbb', priority: 2, flags: { imageToImage: true } },
      { id: 'b3', provider: 'custom-chan-ccc', priority: 3, flags: { imageToImage: true }, protocol: 'openai-chat' },
    ]);
    const edit = { hasSourceImage: true, hasMask: false, hasStrength: false };
    const mask = { hasSourceImage: true, hasMask: true, hasStrength: false };
    expect(orderLogicalCandidates(model, new Map(), (flags, candidate) => routeSupportsImageMode(flags, candidate.apiProtocol, edit)).map(c => c.provider))
      .toEqual(['custom-chan-bbb', 'custom-chan-ccc']);
    expect(orderLogicalCandidates(model, new Map(), (flags, candidate) => routeSupportsImageMode(flags, candidate.apiProtocol, mask)).map(c => c.provider))
      .toEqual(['custom-chan-bbb']);
    expect(unionFlags(orderLogicalCandidates(model))).toEqual(expect.objectContaining({ textToImage: true, imageToImage: true, strength: false }));
  });

  it('returns nothing for a disabled model', () => {
    expect(orderLogicalCandidates({ ...record([{ id: 'b1', provider: 'custom-chan-aaa', priority: 1 }]), enabled: false })).toEqual([]);
  });
});

describe('channel health policy', () => {
  it('backs off exponentially up to the cap', () => {
    expect(cooldownMs(0)).toBe(0);
    expect(cooldownMs(1)).toBe(30_000);
    expect(cooldownMs(2)).toBe(60_000);
    expect(cooldownMs(20)).toBe(HEALTH_MAX_COOLDOWN_MS);
  });

  it('only fails over on rejections that happen before billable work', () => {
    expect(isFailoverEligible({ retryable: true })).toBe(true);
    expect(isFailoverEligible({ status_code: 401 })).toBe(true);
    expect(isFailoverEligible({ status_code: 404 })).toBe(true);
    // A gateway timeout may have produced (and billed) an image.
    expect(isFailoverEligible({ status_code: 504 })).toBe(false);
    expect(isFailoverEligible({ error_type: 'timeout' })).toBe(false);
    expect(isFailoverEligible({ status_code: 400 })).toBe(false);
  });

  it('counts outages and auth failures, not bad requests, against channel health', () => {
    expect(isChannelHealthSignal({ status_code: 503 })).toBe(true);
    expect(isChannelHealthSignal({ status_code: 401 })).toBe(true);
    expect(isChannelHealthSignal({ error_type: 'timeout' })).toBe(true);
    expect(isChannelHealthSignal({ status_code: 400 })).toBe(false);
    expect(isChannelHealthSignal({})).toBe(false);
  });
});

describe('explicit native mask capability', () => {
  it.each([
    [true, true, 'openai-images', true, true], [true, false, 'openai-images', true, false],
    [true, undefined, 'openai-images', true, false], [true, true, 'ignored', true, true],
    [true, undefined, 'openai-images', false, true], [true, false, 'openai-images', false, false],
    [true, true, 'openai-images', false, true], [false, true, 'openai-images', false, false],
    [true, true, 'openai-chat', false, false], [true, true, 'gemini', false, false],
  ])('resolves img=%s mask=%s protocol=%s builtin=%s to %s', (imageToImage, maskEditing, protocol, builtIn, expected) => {
    expect(maskEditingSupported({ imageToImage, maskEditing }, { protocol, builtIn })).toBe(expected);
  });
  it('preserves the difference between an unset and explicitly disabled mask flag', () => {
    const parsed = parseCustomModelCapabilities(JSON.stringify({ legacy: imageCaps({ imageToImage: true }), disabled: imageCaps({ imageToImage: true, maskEditing: false }), enabled: imageCaps({ imageToImage: true, maskEditing: true }) }));
    expect(parsed.legacy).not.toHaveProperty('maskEditing');
    expect(parsed.disabled.maskEditing).toBe(false);
    expect(parsed.enabled.maskEditing).toBe(true);
  });
  it.each(['openai', 'doubao', 'gemini', 'aicat', 'grok'])('declares native mask support for every built-in %s model', provider => {
    for (const model of getProvider(provider).availableModels()) {
      const caps = getProvider(provider).getModelCapabilities(model)!;
      const expected = provider === 'openai' && caps.imageToImage;
      expect(caps.maskEditing, model).toBe(expected);
      const flags = channelModelEntries(channel(provider, [model]))[0].flags;
      expect(flags.maskEditing, model).toBe(expected);
    }
  });
  it('computes effective flags before routing and unions only actual mask routes', () => {
    const models = ['legacy', 'disabled', 'text-only'];
    const row = channel('custom-mask-test', models, { caps: { legacy: imageCaps({ imageToImage: true }), disabled: imageCaps({ imageToImage: true, maskEditing: false }), 'text-only': imageCaps() } });
    const entries = channelModelEntries(row);
    expect(entries.map(entry => entry.flags.maskEditing)).toEqual([true, false, false]);
    const mode = { hasSourceImage: true, hasMask: true, hasStrength: false };
    expect(entries.filter(entry => routeSupportsImageMode(entry.flags, row.apiProtocol, mode)).map(entry => entry.upstreamModel)).toEqual(['legacy']);
    expect(unionFlags(entries)).toMatchObject({ imageToImage: true, maskEditing: true });
    expect(unionFlags(entries.slice(1))).toMatchObject({ imageToImage: true, maskEditing: false });
    expect(channelModelEntries({ ...row, apiProtocol: 'openai-chat' }).every(entry => entry.flags.maskEditing === false)).toBe(true);
  });
});


describe('guided mask routing', () => {
  it.each(['openai-images', 'openai-chat', 'gemini'])('uses image-to-image routes for %s while keeping native-mask checks strict', protocol => {
    const flags = { textToImage: true, imageToImage: true, maskEditing: false, strength: false };
    const mode = { hasSourceImage: true, hasMask: true, hasStrength: false };
    expect(routeSupportsImageMode(flags, protocol, { ...mode, maskMode: 'guided' })).toBe(true);
    expect(routeSupportsImageMode(flags, protocol, mode)).toBe(false);
    expect(routeSupportsImageMode({ ...flags, imageToImage: false }, protocol, { ...mode, maskMode: 'guided' })).toBe(false);
  });
});
