import { describe, expect, it } from 'vitest';
import { parseProductUnderstandingResponse } from '../src/services/visionPrompt';

const valid = {
  understanding: {
    productName: '磨砂保温杯',
    category: '家居日用',
    materials: ['304 不锈钢', '磨砂涂层'],
    colors: ['米白'],
    sellingPoints: ['磨砂质感', '杯身 Logo 清晰'],
    targetAudience: '通勤上班族',
    scene: '浅色木质桌面，晨光侧照',
    mustKeep: ['杯身比例', 'Logo 位置', '杯盖结构'],
  },
  prompt: '米白色磨砂保温杯置于浅色木质桌面，晨光从左后方侧照，杯身磨砂质感清晰，Logo 朝前，构图居中偏右，背景干净留白。',
  negativePrompt: '变形商品、错误颜色、多余文字、水印、结构错乱、低清晰度',
};

describe('parseProductUnderstandingResponse', () => {
  it('accepts a well-formed understanding result', () => {
    const result = parseProductUnderstandingResponse(JSON.stringify(valid));
    expect(result.understanding.productName).toBe('磨砂保温杯');
    expect(result.understanding.mustKeep).toHaveLength(3);
    expect(result.prompt).toContain('磨砂保温杯');
    expect(result.negativePrompt).toContain('水印');
  });

  it('rejects non-JSON output', () => {
    expect(() => parseProductUnderstandingResponse('好的，我来分析这张图')).toThrow(/invalid structured data/);
  });

  it('rejects an unexpected top-level shape', () => {
    const { understanding, prompt, negativePrompt, ...rest } = valid;
    expect(() => parseProductUnderstandingResponse(JSON.stringify({ ...rest, understanding, prompt, negativePrompt, extra: 1 })))
      .toThrow(/invalid structured data/);
  });

  it('rejects a missing understanding field', () => {
    const { mustKeep: _mustKeep, ...partial } = valid.understanding;
    expect(() => parseProductUnderstandingResponse(JSON.stringify({ ...valid, understanding: partial })))
      .toThrow(/invalid structured data/);
  });

  it('rejects list fields outside the allowed item count', () => {
    const tooMany = { ...valid, understanding: { ...valid.understanding, colors: ['a', 'b', 'c', 'd', 'e', 'f'] } };
    expect(() => parseProductUnderstandingResponse(JSON.stringify(tooMany))).toThrow(/invalid structured data/);
  });

  it('rejects an empty list field', () => {
    const empty = { ...valid, understanding: { ...valid.understanding, sellingPoints: [] } };
    expect(() => parseProductUnderstandingResponse(JSON.stringify(empty))).toThrow(/invalid structured data/);
  });

  it('rejects a prompt longer than the limit', () => {
    const long = { ...valid, prompt: '图'.repeat(601) };
    expect(() => parseProductUnderstandingResponse(JSON.stringify(long))).toThrow(/invalid structured data/);
  });

  it('rejects an empty negative prompt', () => {
    const empty = { ...valid, negativePrompt: '   ' };
    expect(() => parseProductUnderstandingResponse(JSON.stringify(empty))).toThrow(/invalid structured data/);
  });
});
