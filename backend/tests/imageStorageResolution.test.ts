import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/logger', () => ({ logger: { warn: vi.fn() } }));
import { LocalImageStorage, setUploadDirectory } from '../src/services/imageStorage';
import { readStoredImageBase64, storedImageBytes } from '../src/services/imageChatHistory';

describe('generation resolution storage', () => {
  it('preserves large Gemini originals byte-for-byte for signed history and rejects traversal', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-chat-original-'));
    setUploadDirectory(root);
    try {
      const input = await sharp({ create: { width: 5504, height: 512, channels: 3, background: '#3a6ea5' } }).jpeg().toBuffer();
      const saved = await new LocalImageStorage(root).save('signed', { imageUrl: `data:image/jpeg;base64,${input.toString('base64')}`, duration: 0 }, { width: 4096, height: 4096, preserveOriginal: true });
      expect(await storedImageBytes(saved.imageUrl)).toBe(input.length);
      expect(await readStoredImageBase64(saved.imageUrl)).toBe(input.toString('base64'));
      expect((await sharp(await readFile(path.join(root, 'signed.jpg'))).metadata()).width).toBe(5504);
      await expect(readStoredImageBase64('/uploads/%2e%2e/private')).rejects.toThrow('Invalid stored image URL');
      await expect(readStoredImageBase64('https://remote.invalid/image.png')).rejects.toThrow('Invalid stored image URL');
    } finally { setUploadDirectory(null); await rm(root, { recursive: true, force: true }); }
  });

  it('strictly caps a detailed 4K result below 5MB and reduces its size when compression is insufficient', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-limited-noise-'));
    try {
      const input = await sharp(randomBytes(4000 * 4000 * 3), { raw: { width: 4000, height: 4000, channels: 3 } })
        .jpeg({ quality: 90 }).toBuffer();
      expect(input.length).toBeGreaterThan(5_000_000);
      expect(input.length).toBeLessThan(20 * 1024 * 1024);
      const storage = new LocalImageStorage(root);
      const saved = await storage.save('limited', { imageUrl: `data:image/jpeg;base64,${input.toString('base64')}`, duration: 0 }, { width: 4096, height: 4096, limitFileSize: true });
      expect(saved.imageUrl).toBe('/uploads/limited.jpg');
      const output = await readFile(path.join(root, 'limited.jpg'));
      expect(output.length).toBeLessThan(5_000_000);
      const metadata = await sharp(output).metadata();
      expect(metadata.format).toBe('jpeg');
      expect(metadata.width).toBeLessThan(4000);
      expect(metadata.width).toBe(metadata.height);
      expect((await readFile(path.join(root, 'thumbnails/limited.webp'))).length).toBeLessThan(5_000_000);
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 90_000);

  it('uses JPG for an opaque image even when its PNG source has an alpha channel', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-limited-opaque-'));
    try {
      const input = await sharp({ create: { width: 1024, height: 512, channels: 4, background: { r: 70, g: 130, b: 200, alpha: 1 } } }).png().toBuffer();
      expect((await sharp(input).metadata()).hasAlpha).toBe(true);
      const saved = await new LocalImageStorage(root).save('opaque', { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 }, { width: 1024, height: 1024, limitFileSize: true });
      expect(saved.imageUrl).toBe('/uploads/opaque.jpg');
      const output = await readFile(path.join(root, 'opaque.jpg'));
      const metadata = await sharp(output).metadata();
      expect([metadata.format, metadata.width, metadata.height, metadata.hasAlpha]).toEqual(['jpeg', 1024, 512, false]);
      expect(output.length).toBeLessThan(5_000_000);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps a detailed transparent PNG below the byte cap by reducing dimensions', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-limited-transparent-noise-'));
    try {
      const input = await sharp(randomBytes(1920 * 1080 * 4), { raw: { width: 1920, height: 1080, channels: 4 } })
        .png({ compressionLevel: 3 }).toBuffer();
      expect(input.length).toBeGreaterThan(5_000_000);
      const saved = await new LocalImageStorage(root).save('transparent-noise', { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 }, { width: 2048, height: 2048, limitFileSize: true });
      expect(saved.imageUrl).toBe('/uploads/transparent-noise.png');
      const output = await readFile(path.join(root, 'transparent-noise.png'));
      expect(output.length).toBeLessThan(5_000_000);
      const metadata = await sharp(output).metadata();
      expect(metadata.format).toBe('png');
      expect(metadata.hasAlpha).toBe(true);
      expect(metadata.width).toBeLessThan(1920);
      expect(metadata.height).toBeLessThan(1080);
      expect(metadata.width! / metadata.height!).toBeCloseTo(1920 / 1080, 2);
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 30_000);

  it('retains transparency and aspect ratio in a size-limited image', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-limited-alpha-'));
    try {
      const input = await sharp({ create: { width: 1024, height: 512, channels: 4, background: { r: 200, g: 30, b: 70, alpha: 0.5 } } }).png().toBuffer();
      const saved = await new LocalImageStorage(root).save('transparent', { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 }, { width: 1024, height: 1024, limitFileSize: true });
      expect(saved.imageUrl).toBe('/uploads/transparent.png');
      const output = await readFile(path.join(root, 'transparent.png'));
      const metadata = await sharp(output).metadata();
      expect([metadata.width, metadata.height, metadata.hasAlpha]).toEqual([1024, 512, true]);
      expect(output.length).toBeLessThan(5_000_000);
      const pixels = await sharp(output).raw().toBuffer();
      expect(pixels[3]).toBe(128);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it.each([
    { input: 4096, requested: 4096, expected: 4096 },
    { input: 2048, requested: 2048, expected: 2048 },
    { input: 4096, requested: 1024, expected: 2048 },
    { input: 1024, requested: 4096, expected: 1024 },
  ])('stores $input at $expected for requested $requested', async ({ input, requested, expected }) => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-resolution-test-'));
    const image = await sharp({ create: { width: input, height: input, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const storage = new LocalImageStorage(root);
    await storage.save('image', { imageUrl: `data:image/png;base64,${image.toString('base64')}`, duration: 0 }, { width: requested, height: requested });
    const original = await sharp(await readFile(path.join(root, 'image.png'))).metadata();
    expect([original.width, original.height]).toEqual([expected, expected]);
    const thumbnail = await sharp(await readFile(path.join(root, 'thumbnails/image.webp'))).metadata();
    expect([thumbnail.width, thumbnail.height]).toEqual([480, 480]);
  });

  it.each([
    { format: 'png' as const, mime: 'image/png', extension: 'png' },
    { format: 'jpeg' as const, mime: 'image/jpeg', extension: 'jpg' },
    { format: 'webp' as const, mime: 'image/webp', extension: 'webp' },
  ])('keeps the provider $format bytes untouched when the result already fits', async ({ format, mime, extension }) => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-original-test-'));
    try {
      const input = await sharp(randomBytes(64 * 48 * 3), { raw: { width: 64, height: 48, channels: 3 } }).toFormat(format).toBuffer();
      const saved = await new LocalImageStorage(root).save('original', { imageUrl: `data:${mime};base64,${input.toString('base64')}`, duration: 0 }, { width: 1024, height: 1024 });
      expect(saved.imageUrl).toBe(`/uploads/original.${extension}`);
      expect((await readFile(path.join(root, `original.${extension}`))).equals(input)).toBe(true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps a 2880px "4K" preset at full size instead of the legacy 2048px cap', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-4k-test-'));
    try {
      const input = await sharp({ create: { width: 2880, height: 2880, channels: 3, background: '#3a6ea5' } }).png().toBuffer();
      await new LocalImageStorage(root).save('preset-4k', { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 }, { width: 2880, height: 2880 });
      const original = await sharp(await readFile(path.join(root, 'preset-4k.png'))).metadata();
      expect([original.width, original.height]).toEqual([2880, 2880]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('never quantises a resized result to a 256-colour palette', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-palette-test-'));
    try {
      const input = await sharp({ create: { width: 2200, height: 2200, channels: 3, background: '#c8553d' } }).png().toBuffer();
      await new LocalImageStorage(root).save('resized', { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 }, { width: 1024, height: 1024 });
      const original = await sharp(await readFile(path.join(root, 'resized.png'))).metadata();
      expect([original.width, original.height]).toEqual([2048, 2048]);
      expect(original.isPalette).toBe(false);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
