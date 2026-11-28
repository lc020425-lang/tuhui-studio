import { describe, expect, it } from 'vitest';
import { buildDirectorSystemPrompt, parseDirectorResponse } from '../src/services/videoDirector';

describe('AI Video Director service helpers', () => {
  it('tailors system instructions by engine family (Gemini Omni vs Seedance/Wan vs Grok) and mode', () => {
    const geminiPrompt = buildDirectorSystemPrompt({
      mode: 'extend',
      model: 'gemini-omni-1.2-flash',
      duration: 8,
      aspectRatio: '16:9',
      generateAudio: true,
      hasVisionImage: true,
    });
    expect(geminiPrompt).toContain('Google Gemini Omni');
    expect(geminiPrompt).toContain('视频无缝续写');
    expect(geminiPrompt).toContain('已附带用户上传的真实参考图');

    const seedancePrompt = buildDirectorSystemPrompt({
      mode: 'text',
      model: 'seedance-2.5-720p-pro',
      duration: 12,
      aspectRatio: '9:16',
      generateAudio: true,
      hasVisionImage: false,
    });
    expect(seedancePrompt).toContain('[0-3s]');
    expect(seedancePrompt).toContain('9:16');
  });

  it('parses fenced JSON director scripts and clamps suggestedDuration to model limits', () => {
    const raw = [
      '```json',
      JSON.stringify({
        prompt: '微距商业棚拍，黑曜石底座上的金色香水瓶缓慢环绕，柔和轮廓光扫过玻璃切面，水雾轻盈散开，无水印',
        negativePrompt: '模糊、文字水印、瓶身变形',
        cameraSummary: '180° 微距环绕 · 轮廓柔光',
        soundDesign: '清透玻璃共鸣声 + 细腻水雾声',
        suggestedDuration: 18,
      }),
      '```',
    ].join('\n');

    const geminiResult = parseDirectorResponse(raw, 6, 'gemini-omni-1.2-flash', 'text');
    expect(geminiResult).toEqual({
      prompt: '微距商业棚拍，黑曜石底座上的金色香水瓶缓慢环绕，柔和轮廓光扫过玻璃切面，水雾轻盈散开，无水印',
      negativePrompt: '模糊、文字水印、瓶身变形',
      cameraSummary: '180° 微距环绕 · 轮廓柔光',
      soundDesign: '清透玻璃共鸣声 + 细腻水雾声',
      suggestedDuration: 10, // clamped to Gemini Omni 10s max
    });

    const wanResult = parseDirectorResponse(raw, 6, 'wan-3.0-720p-30s', 'text');
    expect(wanResult.suggestedDuration).toBe(18);
  });

  it('falls back cleanly when LLM returns plain text without JSON', () => {
    const plain = parseDirectorResponse('镜头从低角度缓慢推近咖啡杯，热气袅袅升腾。', 5, 'grok-imagine-video-1.5', 'image');
    expect(plain.prompt).toContain('镜头从低角度缓慢推近咖啡杯');
    expect(plain.negativePrompt).toContain('水印');
    expect(plain.suggestedDuration).toBe(5);
  });
});
