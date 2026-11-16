import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ save: vi.fn(), zip: vi.fn() }));
vi.mock('file-saver', () => ({ saveAs: mocks.save }));
vi.mock('../src/lib/zip', () => ({ createZip: mocks.zip }));
import { downloadGalleryMedia, MAX_GALLERY_DOWNLOAD_BYTES } from '../src/services/galleryDownloads';
const request = vi.fn();
const image = { id: 'pic', url: '/uploads/pic.jpeg?access_token=scoped', kind: 'image' as const };
const video = { id: 'clip', url: '/videos/clip.mp4?access_token=scoped', kind: 'video' as const };
function response(type = 'image/jpeg', size = 3, status = 200) {
  return {
    ok: status === 200, status, headers: new Headers({ 'content-type': type, 'content-length': String(size) }),
    body: null, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', request);
  request.mockResolvedValue(response());
  mocks.zip.mockResolvedValue(new Blob(['zip'], { type: 'application/zip' }));
});
afterEach(() => vi.unstubAllGlobals());

describe('gallery downloads', () => {
  it.each(['https://remote.invalid/content?key=fixture','//remote.invalid/file.mp4','/videos/../file.mp4','/videos/%2e%2e/file.mp4'])('does not fetch unarchived video from %s',async url=>{
    await expect(downloadGalleryMedia([{...video,url}])).rejects.toThrow('尚未归档');expect(request).not.toHaveBeenCalled();expect(mocks.save).not.toHaveBeenCalled();
  });
  it('downloads the original using its actual MIME extension and keeps the scoped media credential', async () => {
    await downloadGalleryMedia([image]);
    expect(request).toHaveBeenCalledWith(expect.stringContaining(image.url), expect.objectContaining({ credentials: 'same-origin' }));
    expect(mocks.save).toHaveBeenCalledWith(expect.any(Blob), 'gallery-image-pic.jpg');
  });
  it('packs multiple selected media into one ZIP and reports progress', async () => {
    request.mockResolvedValueOnce(response()).mockResolvedValueOnce(response('video/mp4'));
    const onProgress = vi.fn();
    await downloadGalleryMedia([image, video], { onProgress });
    expect(mocks.zip).toHaveBeenCalledWith([{ name: 'gallery-image-pic.jpg', data: expect.any(Blob), size: 3 }, { name: 'gallery-video-clip.mp4', data: expect.any(Blob), size: 3 }]);
    expect(mocks.save).toHaveBeenCalledWith(expect.any(Blob), 'gallery-selection.zip');
    expect(onProgress.mock.calls).toEqual([[1, 2], [2, 2]]);
  });
  it('never downloads a partial ZIP after a media failure', async () => {
    request.mockResolvedValueOnce(response()).mockResolvedValueOnce(response('video/mp4', 3, 403));
    await expect(downloadGalleryMedia([image, video])).rejects.toThrow('403');
    expect(mocks.zip).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('rejects non-media responses and oversized Content-Length before buffering', async () => {
    request.mockResolvedValueOnce(response('text/html'));
    await expect(downloadGalleryMedia([image])).rejects.toThrow('有效的媒体文件');
    request.mockResolvedValueOnce(response('image/png', MAX_GALLERY_DOWNLOAD_BYTES + 1));
    await expect(downloadGalleryMedia([image])).rejects.toThrow('200 MB');
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('aborts immediately without fetching or saving', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(downloadGalleryMedia([image], { signal: controller.signal })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  });
  it('validates batch limits and unsafe URL schemes', async () => {
    await expect(downloadGalleryMedia([])).rejects.toThrow('先选择');
    await expect(downloadGalleryMedia(Array.from({ length: 51 }, () => image))).rejects.toThrow('50');
    await expect(downloadGalleryMedia([{ ...image, url: 'javascript:alert(1)' }])).rejects.toThrow('地址无效');
    expect(request).not.toHaveBeenCalled();
  });
  it('does not send cookies or bearer tokens to third-party media hosts', async () => {
    await downloadGalleryMedia([{ ...image, url: 'https://media.example.test/original.jpg' }]);
    expect(request).toHaveBeenCalledWith('https://media.example.test/original.jpg', expect.objectContaining({ credentials: 'omit' }));
    expect(request.mock.calls[0][1]).not.toHaveProperty('headers');
  });
  it('enforces cumulative batch size before downloading the next file', async () => {
    request.mockResolvedValueOnce(response('image/jpeg')).mockResolvedValueOnce(response('video/mp4', MAX_GALLERY_DOWNLOAD_BYTES));
    await expect(downloadGalleryMedia([image, video])).rejects.toThrow('200 MB');
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('checks stream size when Content-Length is absent or incorrect', async () => {
    const cancel = vi.fn(); const releaseLock = vi.fn();
    request.mockResolvedValue({ ok: true, status: 200, headers: new Headers({ 'content-type': 'image/png' }), body: { getReader: () => ({ read: async () => ({ done: false, value: new Uint8Array(MAX_GALLERY_DOWNLOAD_BYTES + 1) }), cancel, releaseLock }) } });
    await expect(downloadGalleryMedia([image])).rejects.toThrow('200 MB');
    expect(cancel).toHaveBeenCalled(); expect(releaseLock).toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  });
});
