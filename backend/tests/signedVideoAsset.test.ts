import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { videoSourceUrlForAccess, videoUrlForAccess } from '../src/services/videoAccess';
import { resolveSignedVideoAsset } from '../src/services/signedVideoAsset';

const mocks = vi.hoisted(() => ({ findVideo: vi.fn(), directory: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: { generatedVideo: { findFirst: mocks.findVideo } } }));
vi.mock('../src/services/videoStorage', () => ({
  getVideoUploadDirectory: () => '/media',
  resolveVideoStorageDirectory: mocks.directory,
}));

beforeEach(() => vi.resetAllMocks());

describe('signed local video assets', () => {
  const filename = 'aabbccdd.png';
  const video = { id: 'v1', userId: 'u1', videoUrl: '/videos/clip.mp4', storageDir: '/archive', user: { isActive: true } };
  it('opens a valid upload and retains the signed /api alias', async () => {
    const signed = videoSourceUrlForAccess(filename);
    for (const url of [signed, 'http://localhost:5173/api' + signed]) {
      await expect(resolveSignedVideoAsset(url)).resolves.toEqual({ filename, filePath: path.join('/media', 'sources', filename) });
    }
  });
  it('requires the signature for this specific upload', async () => {
    const unsigned = '/videos/sources/' + filename;
    await expect(resolveSignedVideoAsset(unsigned)).rejects.toMatchObject({ statusCode: 403 });
    await expect(resolveSignedVideoAsset(videoSourceUrlForAccess('deadbeef.png').replace('deadbeef.png', filename)))
      .rejects.toMatchObject({ statusCode: 403 });
  });
  it('keeps an external provider URL out of local storage', async () => {
    await expect(resolveSignedVideoAsset('https://media.example/videos/clip.mp4')).resolves.toBeNull();
    expect(mocks.directory).not.toHaveBeenCalled();
  });
  it('uses the recorded storage directory for an authorized completed video', async () => {
    mocks.findVideo.mockResolvedValue(video);
    mocks.directory.mockResolvedValue('/archive');
    await expect(resolveSignedVideoAsset(videoUrlForAccess(video))).resolves.toEqual({
      filename: 'clip.mp4', filePath: path.join('/archive', 'clip.mp4'),
    });
    expect(mocks.directory).toHaveBeenCalledWith('/archive', '/videos/clip.mp4');
  });
  it('denies a revoked, removed or mismatched completed video before resolving its file', async () => {
    const signed = videoUrlForAccess(video);
    for (const record of [null, { ...video, user: { isActive: false } }, { ...video, userId: 'u2' }]) {
      mocks.findVideo.mockResolvedValue(record);
      await expect(resolveSignedVideoAsset(signed)).rejects.toMatchObject({ statusCode: 403 });
    }
    expect(mocks.directory).not.toHaveBeenCalled();
  });
});
