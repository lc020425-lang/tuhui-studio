import { describe, expect, it } from 'vitest';
import { HttpError } from '../src/utils/httpError';
import { parseMultiScenePromptResponse } from '../src/services/visionPrompt';

describe('parseMultiScenePromptResponse', () => {
  it('accepts the expected scene payload', () => {
    const result = parseMultiScenePromptResponse(JSON.stringify({
      scenes: [
        {
          scene: '白底主图',
          goal: '突出商品轮廓',
          prompt: '真丝连衣裙置于纯白无缝背景，柔和棚灯，正面中景，产品摄影，商业拍摄，高分辨率，锐利对焦，超高清',
          negativePrompt: '文字，水印，变形',
        },
        {
          scene: '生活场景',
          goal: '展示真实使用',
          prompt: '真丝连衣裙在明亮客厅窗边自然光下垂坠展示，浅景深，产品摄影，商业拍摄，高分辨率，锐利对焦，超高清',
          negativePrompt: '杂乱背景，多余人物',
        },
      ],
    }), 2);

    expect(result.scenes).toHaveLength(2);
    expect(result.scenes[0].scene).toBe('白底主图');
    expect(result.scenes[1].goal).toBe('展示真实使用');
  });

  it('rejects the wrong scene count', () => {
    expect(() => parseMultiScenePromptResponse(JSON.stringify({
      scenes: [
        {
          scene: '白底主图',
          goal: '突出商品轮廓',
          prompt: '真丝连衣裙白底棚拍，产品摄影，商业拍摄，高分辨率，锐利对焦，超高清',
          negativePrompt: '文字',
        },
      ],
    }), 2)).toThrow(HttpError);
  });
});
