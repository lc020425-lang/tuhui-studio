import { afterEach, describe, expect, it, vi } from 'vitest';
import { toReferenceDataUrl } from '../src/services/referenceImages';

const normalizedJpeg = 'data:image/jpeg;base64,bm9ybWFsaXplZA==';
function decodedPhonePhoto() {
  // A 640 x 480 JPEG with EXIF rotation is displayed as 480 x 640 by the browser.
  const bitmap = { width: 480, height: 640, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(normalizedJpeg);
  return { bitmap, drawImage, encode };
}
afterEach(() => vi.unstubAllGlobals());

describe('mask edit source pixels', () => {
  it('normalizes the decoded orientation even for small original JPEGs', async () => {
    const { bitmap, drawImage, encode } = decodedPhonePhoto();
    const result = await toReferenceDataUrl(new Blob(['jpeg-with-exif'], { type: 'image/jpeg' }), { normalizeOrientation: true });
    expect(result).toBe(normalizedJpeg);
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 480, 640);
    expect(encode).toHaveBeenCalledWith('image/jpeg', 0.92);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
  it('keeps the original bytes for ordinary reference image callers', async () => {
    const { bitmap, drawImage } = decodedPhonePhoto();
    const result = await toReferenceDataUrl(new Blob(['original'], { type: 'image/jpeg' }));
    expect(result).toBe('data:image/jpeg;base64,b3JpZ2luYWw=');
    expect(drawImage).not.toHaveBeenCalled();
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
  it('keeps large normalized images within the same upload dimensions', async () => {
    const { bitmap, drawImage } = decodedPhonePhoto();
    bitmap.width = 3000; bitmap.height = 4000;
    await toReferenceDataUrl(new Blob(['large-photo'], { type: 'image/jpeg' }), { normalizeOrientation: true });
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1536, 2048);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
  it('preserves 4K images byte-for-byte when maxEdge is Infinity (compress handoff)', async () => {
    const { drawImage } = decodedPhonePhoto();
    const bigBytes = new Uint8Array(5 * 1024 * 1024);
    const result = await toReferenceDataUrl(new Blob([bigBytes], { type: 'image/png' }), { maxEdge: Infinity });
    expect(result.startsWith('data:image/png;base64,')).toBe(true);
    expect(drawImage).not.toHaveBeenCalled();
  });
  it('preserves 4K dimensions when maxEdge is 4096 during mask normalization', async () => {
    const { bitmap, drawImage } = decodedPhonePhoto();
    bitmap.width = 3840; bitmap.height = 2160;
    await toReferenceDataUrl(new Blob(['4k-photo'], { type: 'image/jpeg' }), { normalizeOrientation: true, maxEdge: 4096 });
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 3840, 2160);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
});
