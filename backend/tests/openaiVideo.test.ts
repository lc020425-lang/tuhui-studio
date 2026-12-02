import { describe, expect, it } from 'vitest';
import { createOpenAIVideoPayload, openAIVideoResolution, parseOpenAIVideoTask } from '../src/services/openaiVideo';
import { modelSupportsVideoMode, videoProviderForProtocol } from '../src/modules/video/videoProvider.service';
import { OpenAIVideoProvider } from '../src/services/openaiVideo';
import { GrokVideoProvider } from '../src/services/grokVideo';
import { GeminiOmniVideoProvider } from '../src/services/geminiOmniVideo';
import { AgnesVideoProvider } from '../src/services/agnesVideo';
import { VideoProviderError } from '../src/services/videoProviderError';
import type { CreateVideoOptions } from '../src/services/agnesVideo';

const opts = (overrides: Partial<CreateVideoOptions> = {}): CreateVideoOptions => ({
  model: 'seedance-2.5-720p-pro',
  prompt: 'cinematic ocean waves',
  mode: 'text',
  width: 1152,
  height: 648,
  numFrames: 121,
  frameRate: 24,
  ...overrides,
});

describe('OpenAI / unified video protocol separation', () => {
  it('builds full payloads for Seedance and Wan including audio, camera_fixed, and seed when specified', () => {
    const p1 = createOpenAIVideoPayload(opts({ duration: 10, generateAudio: true, cameraFixed: true, seed: 42 }));
    expect(p1).toEqual({
      model: 'seedance-2.5-720p-pro',
      prompt: 'cinematic ocean waves',
      duration: 10,
      aspect_ratio: '16:9',
      resolution: '720p',
      generate_audio: true,
      camera_fixed: true,
      seed: 42,
    });
    expect(createOpenAIVideoPayload(opts({ duration: 5 }))).not.toHaveProperty('generate_audio');

    expect(createOpenAIVideoPayload(opts({ model: 'seedance-2.5-480p-mini', width: 1920, height: 1080 }))).toMatchObject({
      resolution: '480p',
    });
    expect(createOpenAIVideoPayload(opts({ model: 'wan-3.0-720p-30s', duration: 28, width: 1920, height: 1080 }))).toMatchObject({
      duration: 28,
      resolution: '720p',
    });
    expect(createOpenAIVideoPayload(opts({ model: 'wan-3.0-1080p', width: 1920, height: 1080 }))).toMatchObject({
      resolution: '1080p',
    });
  });

  it('supports image, first_last, and reference modes and rejects edit/keyframes with HTTP 400', () => {
    expect(createOpenAIVideoPayload(opts({
      mode: 'first_last',
      keyframeUrls: ['https://cdn.example/s.png', 'https://cdn.example/e.png'],
    }))).toMatchObject({
      image_url: 'https://cdn.example/s.png',
      image: { url: 'https://cdn.example/s.png' },
      last_frame: { url: 'https://cdn.example/e.png' },
    });

    expect(createOpenAIVideoPayload(opts({
      mode: 'reference',
      model: 'wan-3.0-1080p',
      width: 1920,
      height: 1080,
      keyframeUrls: ['https://cdn.example/r1.png'],
    }))).toMatchObject({
      resolution: '720p',
      reference_images: [{ url: 'https://cdn.example/r1.png' }],
    });

    expect(() => createOpenAIVideoPayload(opts({ mode: 'edit', sourceVideoUrl: 'https://cdn.example/v.mp4' })))
      .toThrow(VideoProviderError);
    expect(() => createOpenAIVideoPayload(opts({ mode: 'keyframes', keyframeUrls: ['https://cdn.example/a.png', 'https://cdn.example/b.png'] })))
      .toThrow(VideoProviderError);
  });

  it('routes providers and mode support strictly by protocol', () => {
    const caps = { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true, keyframes: false };
    const agnesCaps = { ...caps, keyframes: true };

    expect(videoProviderForProtocol('openai-video', 'seedance-2.5-720p-pro')).toBeInstanceOf(OpenAIVideoProvider);
    expect(videoProviderForProtocol('grok-video', 'grok-imagine-video-1.5')).toBeInstanceOf(GrokVideoProvider);
    expect(videoProviderForProtocol('gemini-video', 'gemini-omni-1.2-flash')).toBeInstanceOf(GeminiOmniVideoProvider);
    expect(videoProviderForProtocol('agnes-video', 'wan2.1')).toBeInstanceOf(AgnesVideoProvider);

    expect(modelSupportsVideoMode(caps, 'openai-video', 'seedance-2.5-720p-pro', 'first_last')).toBe(true);
    expect(modelSupportsVideoMode(caps, 'openai-video', 'seedance-2.5-720p-pro', 'reference')).toBe(true);
    expect(modelSupportsVideoMode(caps, 'openai-video', 'grok-imagine-video', 'edit')).toBe(false);
    expect(modelSupportsVideoMode(caps, 'grok-video', 'grok-imagine-video', 'edit')).toBe(true);
    expect(modelSupportsVideoMode(caps, 'grok-video', 'grok-imagine-video', 'extend')).toBe(true);
    expect(modelSupportsVideoMode(caps, 'grok-video', 'grok-imagine-video-1.5', 'edit')).toBe(false);
    expect(modelSupportsVideoMode(caps, 'gemini-video', 'gemini-omni-1.2-flash', 'edit')).toBe(true);
    expect(modelSupportsVideoMode(caps, 'gemini-video', 'gemini-omni-1.2-flash', 'extend')).toBe(true);
    expect(modelSupportsVideoMode(agnesCaps, 'agnes-video', 'wan2.1', 'keyframes')).toBe(true);
    expect(modelSupportsVideoMode(agnesCaps, 'agnes-video', 'wan2.1', 'reference')).toBe(false);
  });

  it('appends negativePrompt when supplied and unwraps array data envelopes in status responses', () => {
    const withNeg = createOpenAIVideoPayload(opts({ negativePrompt: 'blurry, watermark' }));
    expect(withNeg.prompt).toBe('cinematic ocean waves\nAvoid these elements: blurry, watermark');
    expect(withNeg).not.toHaveProperty('generate_audio');

    const parsed = parseOpenAIVideoTask({
      data: [{
        id: 'task-arr-1',
        status: 'completed',
        video: { url: 'https://cdn.example/out.mp4' },
      }],
    });
    expect(parsed).toMatchObject({
      taskId: 'task-arr-1',
      status: 'completed',
      progress: 100,
      videoUrl: 'https://cdn.example/out.mp4',
    });
  });

  it('infers resolution from short edge so ultrawide 360p/480p and 720p presets are never escalated', () => {
    expect(openAIVideoResolution(opts({ model: 'wan-3.0-1080p', width: 840, height: 360 }))).toBe('480p');
    expect(openAIVideoResolution(opts({ model: 'wan-3.0-1080p', width: 900, height: 360 }))).toBe('480p');
    expect(openAIVideoResolution(opts({ model: 'wan-3.0-1080p', width: 1680, height: 720 }))).toBe('720p');
    expect(openAIVideoResolution(opts({ model: 'wan-3.0-1080p', width: 1800, height: 720 }))).toBe('720p');
    expect(openAIVideoResolution(opts({ model: 'wan-3.0-1080p', width: 1152, height: 648 }))).toBe('720p');
    expect(openAIVideoResolution(opts({ model: 'wan-3.0-1080p', width: 2520, height: 1080 }))).toBe('1080p');
  });
});
