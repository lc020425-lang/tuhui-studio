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
import type { CreateVideoOptions } from '../src/services/agnesVideo';
import { GROK_VIDEO_SIZES } from '../src/services/videoOutputOptions';

const options = (overrides: Partial<CreateVideoOptions> = {}): CreateVideoOptions => ({
  model: 'grok-imagine-video-1.5',
  prompt: 'a cat walking',
  mode: 'text',
  width: 1280,
  height: 720,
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

  it('uses explicit supported ratios and rejects former silent remaps', () => {
    expect(grokVideoAspectRatio(1280, 720)).toBe('16:9');
    expect(grokVideoAspectRatio(720, 1280)).toBe('9:16');
    expect(grokVideoAspectRatio(720, 720)).toBe('1:1');
    expect(grokVideoAspectRatio(960, 720)).toBe('4:3');
    expect(grokVideoAspectRatio(720, 960)).toBe('3:4');
    for (const [w,h] of [[1152,768],[1024,768],[768,1024],[1152,648]]) {
      expect(() => grokVideoAspectRatio(w,h)).toThrow();
    }
  });

  it('retains both resolution tiers even when the long edge exceeds 768', () => {
    expect(grokVideoResolution(720,720)).toBe('720p');
    expect(grokVideoResolution(854,480)).toBe('480p');
    expect(grokVideoResolution(480,854)).toBe('480p');
    expect(createGrokVideoPayload(options({ width:480,height:854 }))).toMatchObject({resolution:'480p',aspect_ratio:'9:16'});
  });

  it.each(GROK_VIDEO_SIZES)('submits the published $label tier without ratio remapping', size => {
    expect(createGrokVideoPayload(options({ width: size.width, height: size.height }))).toMatchObject({
      aspect_ratio: size.aspectRatio,
      resolution: size.resolution,
    });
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
});
