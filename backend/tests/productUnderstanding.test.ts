import { describe, expect, it } from 'vitest';
import {
  parseProductCopyResponse,
  parseProductImageAnalysisResponse,
  parseProductSuitePromptResponse,
  parseProductUnderstandingResponse,
  parseVisionPromptResponse,
} from '../src/services/visionPrompt';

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

  it('unwraps markdown json code fences across all vision and suite prompt parsers', () => {
    const fencedUnderstanding = `\`\`\`json\n${JSON.stringify(valid, null, 2)}\n\`\`\``;
    expect(parseProductUnderstandingResponse(fencedUnderstanding).understanding.productName).toBe('磨砂保温杯');

    const fencedVision = `\`\`\`\n${JSON.stringify({
      analysis: {
        composition: '居中构图',
        lighting: '柔光侧照',
        palette: '米白与浅木色',
        background: '干净木桌',
        camera: '50mm 平视',
        visualStyle: '极简商业风',
        transferableElements: ['柔和阴影'],
        avoid: ['杂乱文字'],
      },
      prompt: '米白保温杯置于浅色木桌，柔光侧照，高清商业摄影。',
      negativePrompt: '水印、杂物、变形',
    })}\n\`\`\``;
    expect(parseVisionPromptResponse(fencedVision).analysis.composition).toBe('居中构图');

    const fencedAnalysis = `\`\`\`json\n${JSON.stringify({
      productName: '磨砂保温杯',
      category: '家居日用',
      visualSummary: '主体清晰，光线柔和',
      dimensions: [
        { key: 'subjectClarity', score: 90, comment: '清晰' },
        { key: 'composition', score: 85, comment: '稳重' },
        { key: 'lighting', score: 88, comment: '柔和' },
        { key: 'background', score: 92, comment: '干净' },
        { key: 'commercialReadiness', score: 87, comment: '适合主图' },
      ],
      strengths: ['背景干净'],
      improvements: ['增加生活场景道具'],
    })}\n\`\`\``;
    expect(parseProductImageAnalysisResponse(fencedAnalysis).overallScore).toBe(88);

    const fencedCopy = `\`\`\`json\n${JSON.stringify({
      titles: ['标题一', '标题二', '标题三'],
      description: '便携磨砂保温杯，适合日常通勤饮水。',
      sellingPoints: ['磨砂握感', '便携杯身'],
      keywords: ['保温杯', '磨砂杯', '通勤水杯', '随行杯'],
      audience: '通勤白领与学生群体',
    })}\n\`\`\``;
    expect(parseProductCopyResponse(fencedCopy).titles).toHaveLength(3);

    const fencedSuite = `\`\`\`json\n${JSON.stringify({
      prompts: [
        {
          imageType: 'main',
          scene: '白底主图',
          goal: '提升点击率',
          prompt: 'Clean commercial studio hero photo of the insulated tumbler on white background',
          negativePrompt: 'watermark, distorted logo',
          size: '1024x1024',
        },
        {
          imageType: 'sub',
          scene: '通勤桌面场景',
          goal: '展示日常使用',
          prompt: 'Lifestyle desk shot of the insulated tumbler next to a notebook in morning light',
          negativePrompt: 'extra text, deformed cup',
          size: '1024x1792',
        },
      ],
    })}\n\`\`\``;
    expect(parseProductSuitePromptResponse(fencedSuite, 2, 'taobao').prompts).toHaveLength(2);
  });
});
