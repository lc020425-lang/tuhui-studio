import { describe, expect, it } from 'vitest';
import {
  activeSlotExternalRef,
  activeSlotImageUrl,
  buildModelDesignPrompt,
  buildRecipeSummary,
} from '../src/modules/model-design/promptBuilder';
import type { ModelRecipe } from '../src/modules/model-design/types';

const sampleRecipe: ModelRecipe = {
  portrait: {
    id: 'p1',
    source: 'external',
    name: '短发・标准款',
    subtitle: '正脸参考 · 短发',
    promptHint: '短发，清爽商业气质',
    thumbUrl: '/api/model-design/external-media?ref=thumbs/p1.webp',
    imageUrl: '/api/model-design/external-media?ref=img/p1.webp',
    rawImageRef: 'img/p1.webp',
  },
  costume: {
    id: 'c1',
    source: 'external',
    name: '商 · 上衣下裳',
    subtitle: 'Shisei · 中国历代',
    promptHint: 'yellow-brown silk yichang ensemble',
    thumbUrl: '/thumb-front',
    imageUrl: '/img-front',
    rawImageRef: 'img/shisei/front.webp',
    selectedViewId: 'back',
    views: [
      { id: 'front', label: '正面', thumbUrl: '/thumb-front', imageUrl: '/img-front', rawImageRef: 'img/shisei/front.webp' },
      { id: 'back', label: '背面', thumbUrl: '/thumb-back', imageUrl: '/img-back', rawImageRef: 'img/shisei/back.webp' },
    ],
  },
  pose: {
    id: 'pose1',
    source: 'external',
    name: '自然站姿',
    subtitle: '站姿 · 斜前',
    promptHint: '自然站姿（斜前）',
    thumbUrl: '/pose-white-thumb',
    imageUrl: '/pose-white',
    rawImageRef: 'img/pose1.png',
    hasDepth: true,
    useDepth: true,
    depthThumbUrl: '/pose-depth-thumb',
    depthImageUrl: '/pose-depth',
    rawDepthRef: 'img/depth/pose1.webp',
  },
  extras: [
    {
      id: 'prod1',
      source: 'team',
      assetId: 'asset-prod-1',
      name: '磨砂保温杯',
      subtitle: '商品道具',
      promptHint: '米白色磨砂保温杯',
      thumbUrl: '/prod-thumb',
      imageUrl: '/prod-orig',
    },
  ],
};

describe('model-design prompt & recipe helpers', () => {
  it('resolves depth image and selected multi-view URLs & external refs accurately', () => {
    expect(activeSlotImageUrl(sampleRecipe.pose!)).toBe('/pose-depth');
    expect(activeSlotExternalRef(sampleRecipe.pose!)).toBe('img/depth/pose1.webp');
    expect(activeSlotImageUrl(sampleRecipe.costume!)).toBe('/img-back');
    expect(activeSlotExternalRef(sampleRecipe.costume!)).toBe('img/shisei/back.webp');
  });

  it('builds structured numbered multi-image prompts with depth, view, product & style cues', () => {
    const prompt = buildModelDesignPrompt({
      recipe: sampleRecipe,
      stylePresetId: 'ecommerce_studio',
      customNote: '右手轻握杯身',
      sendStitchedSheet: false,
    });
    expect(prompt).toContain('图1 为模特人像参考');
    expect(prompt).toContain('图2 为服装穿搭参考');
    expect(prompt).toContain('视角参考「背面」');
    expect(prompt).toContain('图3 为动作与构图姿势参考');
    expect(prompt).toContain('深度图 Depth');
    expect(prompt).toContain('图4 为商品/附加参考（米白色磨砂保温杯）');
    expect(prompt).toContain('高端电商棚拍商业摄影');
    expect(prompt).toContain('右手轻握杯身');
    expect(buildRecipeSummary(sampleRecipe)).toBe('人像:短发・标准款 · 服装:商 · 上衣下裳 · 姿势:自然站姿(深度图) · 附加/商品×1');
  });

  it('adapts instructions cleanly for 3-in-1 contact-sheet submission mode', () => {
    const prompt = buildModelDesignPrompt({
      recipe: sampleRecipe,
      stylePresetId: 'none',
      customNote: '',
      sendStitchedSheet: true,
    });
    expect(prompt).toContain('拼合设定图');
    expect(prompt).toContain('参考图「图1·人像」');
    expect(prompt).toContain('参考图「图3·姿势」');
  });
});
