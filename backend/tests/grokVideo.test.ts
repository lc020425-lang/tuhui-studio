import { describe, expect, it } from 'vitest';
import {
  createGrokVideoPayload,
  grokVideoAspectRatio,
  grokVideoResolution,
  isGrokVideoModel,
  parseGrokVideoTask,
  resolveGrokVideoAssetUrl,
  withResolvedGrokVideoUrl,
} from '../src/services/grokVideo';
import { VideoProviderError } from '../src/services/videoProviderError';
import { isPreWorkNetworkError } from '../src/utils/networkErrors';
import type { CreateVideoOptions } from '../src/services/agnesVideo';

const options = (overrides: Partial<CreateVideoOptions> = {}): CreateVideoOptions => ({
  model: 'grok-imagine-video-1.5',
  prompt: 'a cat walking',
  mode: 'text',
  width: 1152,
  height: 768,
  numFrames: 121,
  frameRate: 24,
  ...overrides,
});

describe('Grok video protocol helpers', () => {
  it('recognizes grok imagine video models', () => {
    expect(isGrokVideoModel('grok-imagine-video-1.5')).toBe(true);
    expect(isGrokVideoModel('grok-imagine-video')).toBe(true);
    expect(isGrokVideoModel('wan2.1')).toBe(false);
  });

  it('maps studio sizes accurately onto all 9 native Grok aspect ratios', () => {
    expect(grokVideoAspectRatio(1152, 648)).toBe('16:9');
    expect(grokVideoAspectRatio(1920, 1080)).toBe('16:9');
    expect(grokVideoAspectRatio(648, 1152)).toBe('9:16');
    expect(grokVideoAspectRatio(1080, 1920)).toBe('9:16');
    expect(grokVideoAspectRatio(768, 768)).toBe('1:1');
    expect(grokVideoAspectRatio(1152, 768)).toBe('3:2');
    expect(grokVideoAspectRatio(768, 1152)).toBe('2:3');
    expect(grokVideoAspectRatio(1024, 768)).toBe('4:3');
    expect(grokVideoAspectRatio(768, 1024)).toBe('3:4');
    expect(grokVideoAspectRatio(2520, 1080)).toBe('21:9');
    expect(grokVideoAspectRatio(2700, 1080)).toBe('5:2');
  });

  it('maps 480p, 720p, and 1080p tiers using short edge and caps non-1.5 / reference mode at 720p', () => {
    expect(grokVideoResolution(648, 648)).toBe('480p');
    expect(grokVideoResolution(840, 360)).toBe('480p');
    expect(grokVideoResolution(900, 360)).toBe('480p');
    expect(grokVideoResolution(768, 768)).toBe('720p');
    expect(grokVideoResolution(1152, 648)).toBe('720p');
    expect(grokVideoResolution(1680, 720)).toBe('720p');
    expect(grokVideoResolution(1800, 720)).toBe('720p');
    expect(grokVideoResolution(1920, 1080)).toBe('1080p');
    expect(grokVideoResolution(2520, 1080)).toBe('1080p');
    expect(grokVideoResolution(2700, 1080)).toBe('1080p');
    expect(grokVideoResolution(1920, 1080, { model: 'grok-imagine-video' })).toBe('720p');
    expect(grokVideoResolution(1920, 1080, { model: 'grok-imagine-video-1.5', mode: 'reference' })).toBe('720p');
    expect(createGrokVideoPayload(options({ width: 1920, height: 1080 }))).toMatchObject({ resolution: '1080p', aspect_ratio: '16:9' });
    expect(createGrokVideoPayload(options({ width: 840, height: 360 }))).toMatchObject({ resolution: '480p', aspect_ratio: '21:9' });
    expect(createGrokVideoPayload(options({ width: 1680, height: 720 }))).toMatchObject({ resolution: '720p', aspect_ratio: '21:9' });
  });

  it('maps all 480p studio presets onto Grok 480p resolution and exact aspect ratios', () => {
    expect(createGrokVideoPayload(options({ width: 640, height: 360 }))).toMatchObject({ resolution: '480p', aspect_ratio: '16:9' });
    expect(createGrokVideoPayload(options({ width: 720, height: 480 }))).toMatchObject({ resolution: '480p', aspect_ratio: '3:2' });
    expect(createGrokVideoPayload(options({ width: 360, height: 640 }))).toMatchObject({ resolution: '480p', aspect_ratio: '9:16' });
    expect(createGrokVideoPayload(options({ width: 480, height: 480 }))).toMatchObject({ resolution: '480p', aspect_ratio: '1:1' });
    expect(createGrokVideoPayload(options({ width: 640, height: 480 }))).toMatchObject({ resolution: '480p', aspect_ratio: '4:3' });
    expect(createGrokVideoPayload(options({ width: 480, height: 640 }))).toMatchObject({ resolution: '480p', aspect_ratio: '3:4' });
  });

  it('builds native Grok payloads for text, image, first_last, reference, edit, and audio toggle', () => {
    expect(createGrokVideoPayload(options({ duration: 8, generateAudio: false }))).toMatchObject({
      model: 'grok-imagine-video-1.5',
      prompt: 'a cat walking',
      duration: 8,
      aspect_ratio: '3:2',
      resolution: '720p',
      generate_audio: false,
    });
    expect(createGrokVideoPayload(options())).not.toHaveProperty('num_frames');
    const imagePayload = createGrokVideoPayload(options({ mode: 'image', sourceImageUrl: 'https://cdn.example/a.png' }));
    expect(imagePayload).toMatchObject({
      image: { url: 'https://cdn.example/a.png' },
    });
    expect(imagePayload).not.toHaveProperty('image_url');
    const firstLastPayload = createGrokVideoPayload(options({
      mode: 'first_last',
      keyframeUrls: ['https://cdn.example/first.png', 'https://cdn.example/last.png'],
    }));
    expect(firstLastPayload).toMatchObject({
      image: { url: 'https://cdn.example/first.png' },
      last_frame: { url: 'https://cdn.example/last.png' },
    });
    expect(firstLastPayload).not.toHaveProperty('image_url');
    expect(createGrokVideoPayload(options({
      mode: 'reference',
      width: 1920,
      height: 1080,
      keyframeUrls: ['https://cdn.example/r1.png', 'https://cdn.example/r2.png'],
    }))).toMatchObject({
      resolution: '720p',
      reference_images: [{ url: 'https://cdn.example/r1.png' }, { url: 'https://cdn.example/r2.png' }],
    });
    const editPayload = createGrokVideoPayload(options({
      model: 'grok-imagine-video',
      mode: 'edit',
      prompt: 'make sky sunset',
      sourceVideoUrl: 'https://cdn.example/clip.mp4',
    }));
    expect(editPayload).toEqual({
      model: 'grok-imagine-video',
      prompt: 'make sky sunset',
      video: { url: 'https://cdn.example/clip.mp4' },
    });
    const extendPayload = createGrokVideoPayload(options({
      model: 'grok-imagine-video',
      mode: 'extend',
      prompt: 'continue camera push-in',
      sourceVideoUrl: 'https://cdn.example/clip.mp4',
      duration: 6,
    }));
    expect(extendPayload).toEqual({
      model: 'grok-imagine-video',
      prompt: 'continue camera push-in',
      video: { url: 'https://cdn.example/clip.mp4' },
      duration: 6,
    });
  });

  it('parses xAI-style request_id responses and flags moderation-blocked outputs as failed', () => {
    expect(parseGrokVideoTask({
      request_id: 'req_123',
      status: 'pending',
    })).toMatchObject({
      taskId: 'req_123',
      status: 'queued',
      progress: 0,
    });
    expect(parseGrokVideoTask({
      data: {
        request_id: 'req_456',
        status: 'succeeded',
        video: { url: 'https://cdn.example/out.mp4' },
      },
    })).toMatchObject({
      taskId: 'req_456',
      status: 'completed',
      videoUrl: 'https://cdn.example/out.mp4',
      progress: 100,
    });
    expect(parseGrokVideoTask({
      request_id: 'req_mod',
      status: 'done',
      video: { respect_moderation: false },
    })).toMatchObject({
      taskId: 'req_mod',
      status: 'failed',
      videoUrl: '',
    });
  });

  it.each([
    ['https://api.example.com/v1/videos/task/content?download=1', 'https://api.example.com/v1'],
    ['https://cdn.example.com/video.mp4?signature=example', 'https://api.example.com/v1'],
    ['http://api.example.com:8080/video.mp4', 'https://api.example.com/v1'],
  ])('preserves the absolute video URL %s', (assetUrl, baseUrl) => {
    expect(resolveGrokVideoAssetUrl(assetUrl, baseUrl)).toBe(assetUrl);
  });

  it.each(['localhost', '127.0.0.1', '[::1]'])(
    'repairs video URLs containing %s using the configured provider', hostname => {
      expect(resolveGrokVideoAssetUrl(
        `http://${hostname}:8080/v1/videos/task/content?download=1`,
        'https://api.example.com/v1',
      )).toBe('https://api.example.com/v1/videos/task/content?download=1');
      expect(resolveGrokVideoAssetUrl(
        `https://${hostname}/v1/videos/task/content`,
        'http://provider.example.com:8090/v1',
      )).toBe('http://provider.example.com:8090/v1/videos/task/content');
    },
  );

  it('resolves provider-relative content paths including bare origins without /v1', () => {
    expect(resolveGrokVideoAssetUrl(
      'videos/task/content?download=1', 'https://api.example.com/v1/',
    )).toBe('https://api.example.com/v1/videos/task/content?download=1');
    expect(resolveGrokVideoAssetUrl(
      'videos/task/content', 'https://api.llmroute.cc',
    )).toBe('https://api.llmroute.cc/v1/videos/task/content');
  });

  it('rewrites relative Grok content URLs onto the provider Base URL', () => {
    expect(resolveGrokVideoAssetUrl(
      '/v1/videos/cd6b94ac-8c66-9255-8e6e-261545f82524/content',
      'http://47.96.17.99:8080/v1',
    )).toBe('http://47.96.17.99:8080/v1/videos/cd6b94ac-8c66-9255-8e6e-261545f82524/content');
    expect(withResolvedGrokVideoUrl({
      taskId: 'cd6b94ac-8c66-9255-8e6e-261545f82524',
      videoId: '',
      status: 'completed',
      progress: 100,
      videoUrl: '',
      error: '',
    }, 'http://47.96.17.99:8080/v1').videoUrl).toBe(
      'http://47.96.17.99:8080/v1/videos/cd6b94ac-8c66-9255-8e6e-261545f82524/content',
    );
  });

  it('preserves pre-connect network error causes on VideoProviderError and rejects unsupported keyframes/edit models with HTTP 400', () => {
    const netError = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9999'), { code: 'ECONNREFUSED' }),
    });
    const wrapped = new VideoProviderError(netError.message, { retryable: true, cause: netError });
    expect(isPreWorkNetworkError(wrapped)).toBe(true);

    try {
      createGrokVideoPayload({
        model: 'grok-imagine-video',
        prompt: 'test',
        mode: 'keyframes',
        width: 768,
        height: 768,
        numFrames: 121,
        frameRate: 24,
      });
      expect.unreachable('should reject unsupported keyframes mode');
    } catch (error) {
      expect(error).toBeInstanceOf(VideoProviderError);
      expect(error).toMatchObject({ statusCode: 400, retryable: false });
    }

    try {
      createGrokVideoPayload({
        model: 'grok-imagine-video-1.5',
        prompt: 'edit clip',
        mode: 'edit',
        sourceVideoUrl: 'https://cdn.example/a.mp4',
        width: 1280,
        height: 720,
        numFrames: 121,
        frameRate: 24,
      });
      expect.unreachable('should reject edit mode on non-edit model');
    } catch (error) {
      expect(error).toBeInstanceOf(VideoProviderError);
      expect(error).toMatchObject({ statusCode: 400, retryable: false });
    }
  });
});
