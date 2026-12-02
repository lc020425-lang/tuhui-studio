import { describe, expect, it } from 'vitest';
import {
  createGeminiOmniVideoPayload,
  geminiDownloadUrlForFileUri,
  geminiOmniApiRoot,
  geminiOmniAspectRatio,
  geminiOmniDuration,
  geminiOmniResolution,
  parseGeminiOmniInteraction,
} from '../src/services/geminiOmniVideo';
import { VideoProviderError } from '../src/services/videoProviderError';
import type { CreateVideoOptions } from '../src/services/agnesVideo';

const opts = (overrides: Partial<CreateVideoOptions> = {}): CreateVideoOptions => ({
  model: 'gemini-omni-1.2-flash',
  prompt: 'A luxury perfume bottle rotates on volcanic stone',
  mode: 'text',
  width: 3840,
  height: 2160,
  numFrames: 121,
  frameRate: 24,
  duration: 6,
  resolution: '4k',
  aspectRatio: '16:9',
  ...overrides,
});

describe('Gemini Omni video protocol helpers', () => {
  it('normalizes gateway roots, resolutions (including 4k), durations (3-10s), and aspect ratios', () => {
    expect(geminiOmniApiRoot('https://ai.example.com/v1')).toBe('https://ai.example.com');
    expect(geminiOmniApiRoot('https://ai.example.com/v1beta/')).toBe('https://ai.example.com');
    expect(geminiOmniResolution({ width: 3840, height: 2160, resolution: '4k' })).toBe('4k');
    expect(geminiOmniResolution({ width: 640, height: 360, resolution: '480p' })).toBe('360p');
    expect(geminiOmniResolution({ width: 840, height: 360 })).toBe('360p');
    expect(geminiOmniResolution({ width: 900, height: 360 })).toBe('360p');
    expect(geminiOmniResolution({ width: 1680, height: 720 })).toBe('720p');
    expect(geminiOmniResolution({ width: 1800, height: 720 })).toBe('720p');
    expect(geminiOmniResolution({ width: 1920, height: 1080 })).toBe('1080p');
    expect(geminiOmniResolution({ width: 2520, height: 1080 })).toBe('1080p');
    expect(geminiOmniResolution({ width: 3840, height: 2160 })).toBe('4k');
    expect(geminiOmniDuration({ duration: 15, numFrames: 121, frameRate: 24 })).toBe(10);
    expect(geminiOmniDuration({ duration: 1, numFrames: 121, frameRate: 24 })).toBe(3);
    expect(geminiOmniAspectRatio(1080, 1920, '9:16')).toBe('9:16');
    expect(geminiOmniAspectRatio(3840, 2160, '16:9')).toBe('16:9');
  });

  it('builds Interactions API payloads for text, image, first_last, reference, edit, and extend', () => {
    expect(createGeminiOmniVideoPayload(opts())).toEqual({
      model: 'gemini-omni-1.2-flash',
      input: [{ type: 'text', text: 'A luxury perfume bottle rotates on volcanic stone' }],
      response_format: {
        type: 'video',
        delivery: 'uri',
        resolution: '4k',
        duration: '6s',
        aspect_ratio: '16:9',
      },
      generation_config: { video_config: { task: 'text_to_video' } },
    });

    const fl = createGeminiOmniVideoPayload(
      opts({ mode: 'first_last', prompt: 'Smooth transition' }),
      {
        firstFrame: { name: 'files/f1', uri: 'https://generativelanguage.googleapis.com/files/f1', mimeType: 'image/jpeg' },
        lastFrame: { name: 'files/f2', uri: 'https://generativelanguage.googleapis.com/files/f2', mimeType: 'image/jpeg' },
      },
    );
    expect(fl.input).toEqual([
      { type: 'image', uri: 'https://generativelanguage.googleapis.com/files/f1', mime_type: 'image/jpeg' },
      { type: 'image', uri: 'https://generativelanguage.googleapis.com/files/f2', mime_type: 'image/jpeg' },
      { type: 'text', text: '<FIRST_FRAME> <LAST_FRAME> Smooth transition' },
    ]);
    expect(fl.generation_config).toEqual({ video_config: { task: 'image_to_video' } });

    const ref = createGeminiOmniVideoPayload(
      opts({ mode: 'reference', prompt: 'Product commercial' }),
      {
        references: [
          { name: 'files/r0', uri: 'https://generativelanguage.googleapis.com/files/r0', mimeType: 'image/png' },
          { name: 'files/r1', uri: 'https://generativelanguage.googleapis.com/files/r1', mimeType: 'image/png' },
        ],
      },
    );
    expect(ref.input).toEqual([
      { type: 'image', uri: 'https://generativelanguage.googleapis.com/files/r0', mime_type: 'image/png' },
      { type: 'image', uri: 'https://generativelanguage.googleapis.com/files/r1', mime_type: 'image/png' },
      { type: 'text', text: '<IMAGE_REF_0> <IMAGE_REF_1> Product commercial' },
    ]);

    const ext = createGeminiOmniVideoPayload(
      opts({ mode: 'extend', prompt: 'Camera orbits behind the bottle', duration: 8, resolution: '1080p' }),
      {
        sourceVideo: { name: 'files/v0', uri: 'https://generativelanguage.googleapis.com/files/v0', mimeType: 'video/mp4' },
      },
    );
    expect(ext.response_format).toEqual({
      type: 'video',
      delivery: 'uri',
      resolution: '1080p',
      duration: '8s',
    });
    expect(ext.input).toEqual([
      { type: 'video', uri: 'https://generativelanguage.googleapis.com/files/v0', mime_type: 'video/mp4' },
      { type: 'text', text: '[# Sources <VIDEO_0>@Video1] Camera orbits behind the bottle' },
    ]);
    expect(ext.generation_config).toEqual({ video_config: { task: 'extend' } });

    const turnEdit = createGeminiOmniVideoPayload(
      opts({ mode: 'edit', prompt: 'Change lighting to sunset', previousInteractionId: 'inter_123', stripAudio: true }),
    );
    expect(turnEdit).toMatchObject({
      model: 'gemini-omni-1.2-flash',
      previous_interaction_id: 'inter_123',
      response_format: { type: 'video', delivery: 'uri', resolution: '4k' },
    });
    expect(turnEdit).not.toHaveProperty('generation_config');

    expect(() => createGeminiOmniVideoPayload(opts({ mode: 'keyframes' }))).toThrow(VideoProviderError);
  });

  it('parses interaction outputs into gateway-proxied download URLs', () => {
    expect(
      geminiDownloadUrlForFileUri('https://generativelanguage.googleapis.com/v1beta/files/abc123', 'https://ai.example.com/v1'),
    ).toBe('https://ai.example.com/v1beta/files/abc123:download?alt=media');

    const parsed = parseGeminiOmniInteraction({
      id: 'inter_xyz',
      status: 'completed',
      outputs: [
        { type: 'video', uri: 'https://generativelanguage.googleapis.com/files/vid_999', mime_type: 'video/mp4' },
      ],
    }, 'https://ai.example.com');
    expect(parsed).toEqual({
      taskId: 'inter_xyz',
      videoId: 'inter_xyz',
      status: 'completed',
      progress: 100,
      videoUrl: 'https://ai.example.com/v1beta/files/vid_999:download?alt=media',
      error: '',
    });
  });
});
