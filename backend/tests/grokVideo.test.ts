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

  it('maps studio sizes onto Grok aspect ratios', () => {
    expect(grokVideoAspectRatio(1152, 768)).toBe('16:9');
    expect(grokVideoAspectRatio(1152, 648)).toBe('16:9');
    expect(grokVideoAspectRatio(648, 1152)).toBe('9:16');
    expect(grokVideoAspectRatio(768, 768)).toBe('1:1');
    expect(grokVideoAspectRatio(1024, 768)).toBe('16:9');
    expect(grokVideoAspectRatio(768, 1024)).toBe('9:16');
  });

  it('maps the square 768 preset to Grok 720p instead of the lower 480p tier', () => {
    expect(grokVideoResolution(768, 768)).toBe('720p');
    expect(grokVideoResolution(648, 648)).toBe('480p');
    expect(createGrokVideoPayload(options({ width: 768, height: 768 }))).toMatchObject({ resolution: '720p' });
  });

  it('maps all 480p studio presets onto Grok 480p resolution and aspect ratios', () => {
    expect(createGrokVideoPayload(options({ width: 640, height: 360 }))).toMatchObject({ resolution: '480p', aspect_ratio: '16:9' });
    expect(createGrokVideoPayload(options({ width: 720, height: 480 }))).toMatchObject({ resolution: '480p', aspect_ratio: '16:9' });
    expect(createGrokVideoPayload(options({ width: 360, height: 640 }))).toMatchObject({ resolution: '480p', aspect_ratio: '9:16' });
    expect(createGrokVideoPayload(options({ width: 480, height: 480 }))).toMatchObject({ resolution: '480p', aspect_ratio: '1:1' });
    expect(createGrokVideoPayload(options({ width: 640, height: 480 }))).toMatchObject({ resolution: '480p', aspect_ratio: '16:9' });
    expect(createGrokVideoPayload(options({ width: 480, height: 640 }))).toMatchObject({ resolution: '480p', aspect_ratio: '9:16' });
  });

  it('builds a Grok video request instead of Agnes fields', () => {
    expect(createGrokVideoPayload(options())).toMatchObject({
      model: 'grok-imagine-video-1.5',
      prompt: 'a cat walking',
      duration: 5,
      aspect_ratio: '16:9',
      resolution: '720p',
    });
    expect(createGrokVideoPayload(options())).not.toHaveProperty('num_frames');
    expect(createGrokVideoPayload(options({ mode: 'image', sourceImageUrl: 'https://cdn.example/a.png' }))).toMatchObject({
      image_url: 'https://cdn.example/a.png',
      image: { url: 'https://cdn.example/a.png' },
    });
  });

  it('parses xAI-style request_id responses that Agnes cannot read', () => {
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

  it('resolves provider-relative content paths with their query strings', () => {
    expect(resolveGrokVideoAssetUrl(
      'videos/task/content?download=1', 'https://api.example.com/v1/',
    )).toBe('https://api.example.com/v1/videos/task/content?download=1');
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

  it('preserves pre-connect network error causes on VideoProviderError and rejects unsupported keyframes with HTTP 400', () => {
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
  });
});
