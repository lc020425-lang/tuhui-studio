import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/logger', () => ({ logger: { warn: vi.fn() } }));
import { getStoredImageMetadata, LocalImageStorage, setUploadDirectory } from '../src/services/imageStorage';
import { imageArtifacts } from '../src/services/imageArtifacts';
import { postProcessGeneratedImage } from '../src/services/imagePostProcessor';
import { readStoredImageBase64, storedImageBytes } from '../src/services/imageChatHistory';

async function createGeometricTestImage(
  width: number,
  height: number,
  format: 'png' | 'jpeg' | 'webp' = 'png',
): Promise<Buffer> {
  const border = Math.max(8, Math.round(Math.min(width, height) * 0.03));
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.round(Math.min(width, height) * 0.24);
  const step = Math.max(32, Math.round(Math.min(width, height) / 8));
  const gridLines: string[] = [];
  for (let x = step; x < width; x += step) {
    gridLines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="#cbd5e1" stroke-width="2"/>`);
  }
  for (let y = step; y < height; y += step) {
    gridLines.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="#cbd5e1" stroke-width="2"/>`);
  }
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#e2e8f0"/>`,
    ...gridLines,
    `<rect x="${border}" y="0" width="${width - border * 2}" height="${border}" fill="#0050dc"/>`,
    `<rect x="${border}" y="${height - border}" width="${width - border * 2}" height="${border}" fill="#dca000"/>`,
    `<rect x="0" y="${border}" width="${border}" height="${height - border * 2}" fill="#00aaaa"/>`,
    `<rect x="${width - border}" y="${border}" width="${border}" height="${height - border * 2}" fill="#b400b4"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="#dc1428"/>`,
    '</svg>',
  ].join('');
  return sharp(Buffer.from(svg)).toFormat(format).toBuffer();
}

async function inspectGeometricOutput(buffer: Buffer) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let minRedX = info.width;
  let maxRedX = -1;
  let minRedY = info.height;
  let maxRedY = -1;
  let topBorderPixels = 0;
  let bottomBorderPixels = 0;
  let leftBorderPixels = 0;
  let rightBorderPixels = 0;
  let padWhitePixels = 0;

  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const idx = (y * info.width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      if (r > 180 && g < 70 && b < 70) {
        if (x < minRedX) minRedX = x;
        if (x > maxRedX) maxRedX = x;
        if (y < minRedY) minRedY = y;
        if (y > maxRedY) maxRedY = y;
      } else if (r < 60 && g > 40 && g < 130 && b > 170) {
        topBorderPixels += 1;
      } else if (r > 170 && g > 120 && g < 200 && b < 60) {
        bottomBorderPixels += 1;
      } else if (r < 60 && g > 130 && b > 130) {
        leftBorderPixels += 1;
      } else if (r > 130 && g < 60 && b > 130) {
        rightBorderPixels += 1;
      } else if (r >= 252 && g >= 252 && b >= 252) {
        padWhitePixels += 1;
      }
    }
  }

  const circleWidth = maxRedX >= minRedX ? maxRedX - minRedX + 1 : 0;
  const circleHeight = maxRedY >= minRedY ? maxRedY - minRedY + 1 : 0;
  const circleDistortion = circleWidth && circleHeight
    ? Math.abs(circleWidth - circleHeight) / Math.max(circleWidth, circleHeight)
    : 1;

  return {
    width: info.width,
    height: info.height,
    circleWidth,
    circleHeight,
    circleDistortion,
    topBorderPixels,
    bottomBorderPixels,
    leftBorderPixels,
    rightBorderPixels,
    padWhitePixels,
  };
}

describe('generation resolution storage', () => {
  it('retains a private high-resolution master only on request, alongside the exact target, until cleanup', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-hd-'));
    try {
      const storage = new LocalImageStorage(root);
      const source = await createGeometricTestImage(768, 1024, 'jpeg');
      const result = { imageUrl: 'data:image/jpeg;base64,' + source.toString('base64'), duration: 0 };
      const target = { width: 384, height: 512, outputFormat: 'webp' as const };
      const saved = await storage.save('task-attempt', result, { ...target, keepMaster: true });
      const artifacts = imageArtifacts({ id: 'task', ...saved });
      expect(artifacts).toHaveLength(3);
      expect(imageArtifacts({ id: 'unrelated', ...saved })).toHaveLength(2);
      const delivered = await readFile(path.join(root, path.basename(saved.imageUrl)));
      expect(await sharp(delivered).metadata()).toMatchObject({ width: 384, height: 512, format: 'webp' });
      expect(await readFile(path.join(root, path.basename(artifacts[2])))).toEqual(source);
      expect((await storage.remove(artifacts)).failedPaths).toEqual([]);
      expect(await readdir(root)).toEqual(['thumbnails']);
      expect(await readdir(path.join(root, 'thumbnails'))).toEqual([]);

      const normal = await storage.save('task-normal', result, target);
      const exact = await storage.save('task-same', result, { width: 768, height: 1024, keepMaster: true });
      expect(imageArtifacts({ id: 'task', ...normal })).toHaveLength(2);
      expect(imageArtifacts({ id: 'task', ...exact })).toHaveLength(2);
      expect((await readdir(root)).sort()).toEqual(['task-normal.webp', 'task-same.jpg', 'thumbnails']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps the requested rendition if the optional master cannot be stored', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-master-fallback-'));
    try {
      const input = await createGeometricTestImage(256, 256, 'png');
      const stat = vi.spyOn(fs, 'statfs').mockRejectedValueOnce(new Error('optional storage unavailable'));
      const storage = new LocalImageStorage(root);
      const saved = await storage.save('task-next', {
        imageUrl: 'data:image/png;base64,' + input.toString('base64'), duration: 1,
      }, { width: 128, height: 128, keepMaster: true });
      expect(stat).toHaveBeenCalledOnce();
      expect(saved.imageUrl).toBe('/uploads/task-next.png');
      expect((await readdir(root)).sort()).toEqual(['task-next.png', 'thumbnails']);
      expect(getStoredImageMetadata(saved)).toMatchObject({ outputWidth: 128, outputHeight: 128 });
    } finally {
      vi.restoreAllMocks();
      await rm(root, { recursive: true, force: true });
    }
  });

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
    { input: 4096, requested: 1024, expected: 1024 },
    { input: 1024, requested: 4096, expected: 1024 },
  ])('stores $input at $expected for requested $requested', async ({ input, requested, expected }) => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-resolution-test-'));
    try {
      const image = await sharp({ create: { width: input, height: input, channels: 3, background: '#ffffff' } }).png().toBuffer();
      const storage = new LocalImageStorage(root);
      await storage.save('image', { imageUrl: `data:image/png;base64,${image.toString('base64')}`, duration: 0 }, { width: requested, height: requested });
      const original = await sharp(await readFile(path.join(root, 'image.png'))).metadata();
      expect([original.width, original.height]).toEqual([expected, expected]);
      const thumbnail = await sharp(await readFile(path.join(root, 'thumbnails/image.webp'))).metadata();
      expect([thumbnail.width, thumbnail.height]).toEqual([480, 480]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([
    { format: 'png' as const, mime: 'image/png', extension: 'png' },
    { format: 'jpeg' as const, mime: 'image/jpeg', extension: 'jpg' },
    { format: 'webp' as const, mime: 'image/webp', extension: 'webp' },
  ])('keeps the provider $format bytes untouched when the result already matches target ratio and fits', async ({ format, mime, extension }) => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-original-test-'));
    try {
      const input = await sharp(randomBytes(64 * 48 * 3), { raw: { width: 64, height: 48, channels: 3 } }).toFormat(format).toBuffer();
      const saved = await new LocalImageStorage(root).save('original', { imageUrl: `data:${mime};base64,${input.toString('base64')}`, duration: 0 }, { width: 1024, height: 768 });
      expect(saved.imageUrl).toBe(`/uploads/original.${extension}`);
      expect((await readFile(path.join(root, `original.${extension}`))).equals(input)).toBe(true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps a 2880px "4K" preset at full size and never clips 4K targets below 4096px', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-4k-test-'));
    try {
      const input = await sharp({ create: { width: 2880, height: 2880, channels: 3, background: '#3a6ea5' } }).png().toBuffer();
      await new LocalImageStorage(root).save('preset-4k', { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 }, { width: 2880, height: 2880 });
      const original = await sharp(await readFile(path.join(root, 'preset-4k.png'))).metadata();
      expect([original.width, original.height]).toEqual([2880, 2880]);

      const native4k = await sharp({ create: { width: 4096, height: 3072, channels: 3, background: '#3a6ea5' } }).png().toBuffer();
      const saved4k = await new LocalImageStorage(root).save(
        'preserve-4k',
        { imageUrl: `data:image/png;base64,${native4k.toString('base64')}`, duration: 0 },
        { width: 2880, height: 2880, resolution: '4k', upscale: false, aspectMismatchMode: 'preserve' },
      );
      const preserved4k = await sharp(await readFile(path.join(root, path.basename(saved4k.imageUrl)))).metadata();
      expect([preserved4k.width, preserved4k.height]).toEqual([4096, 3072]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('never quantises a resized result to a 256-colour palette', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-palette-test-'));
    try {
      const input = await sharp({ create: { width: 2200, height: 2200, channels: 3, background: '#c8553d' } }).png().toBuffer();
      await new LocalImageStorage(root).save('resized', { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 }, { width: 1024, height: 1024 });
      const original = await sharp(await readFile(path.join(root, 'resized.png'))).metadata();
      expect([original.width, original.height]).toEqual([1024, 1024]);
      expect(original.isPalette).toBe(false);

      await new LocalImageStorage(root).save('fallback-resized', { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 });
      const fallback = await sharp(await readFile(path.join(root, 'fallback-resized.png'))).metadata();
      expect([fallback.width, fallback.height]).toEqual([2048, 2048]);
      expect(fallback.isPalette).toBe(false);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('honors requested outputFormat (webp/jpeg) on fallback maxDimension downscale without converting to PNG', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-fallback-format-'));
    try {
      const storage = new LocalImageStorage(root);
      const oversizedWebp = await sharp({ create: { width: 2400, height: 2400, channels: 3, background: '#2563eb' } }).webp().toBuffer();
      const savedWebp = await storage.save(
        'downscale-webp',
        { imageUrl: `data:image/webp;base64,${oversizedWebp.toString('base64')}`, duration: 0 },
        { outputFormat: 'webp' },
      );
      expect(savedWebp.imageUrl).toBe('/uploads/downscale-webp.webp');
      const webpMeta = await sharp(await readFile(path.join(root, 'downscale-webp.webp'))).metadata();
      expect([webpMeta.format, webpMeta.width, webpMeta.height]).toEqual(['webp', 2048, 2048]);
      expect(getStoredImageMetadata(savedWebp)).toMatchObject({
        originalWidth: 2400,
        originalHeight: 2400,
        outputWidth: 2048,
        outputHeight: 2048,
        resized: true,
        cropped: false,
        padded: false,
        formatConverted: false,
        outputFormat: 'webp',
      });

      const oversizedJpeg = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: '#16a34a' } }).jpeg().toBuffer();
      const savedJpeg = await storage.save(
        'downscale-jpeg',
        { imageUrl: `data:image/jpeg;base64,${oversizedJpeg.toString('base64')}`, duration: 0 },
        { outputFormat: 'jpeg' },
      );
      expect(savedJpeg.imageUrl).toBe('/uploads/downscale-jpeg.jpg');
      const jpegMeta = await sharp(await readFile(path.join(root, 'downscale-jpeg.jpg'))).metadata();
      expect([jpegMeta.format, jpegMeta.width, jpegMeta.height]).toEqual(['jpeg', 2048, 1536]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('stores EXIF-oriented visual dimensions when preserveOriginal is true for EXIF 5..8 images', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-exif-preserve-'));
    try {
      const exifRotatedJpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#e11d48' } })
        .jpeg()
        .withMetadata({ orientation: 6 })
        .toBuffer();
      const saved = await new LocalImageStorage(root).save(
        'exif-preserve',
        { imageUrl: `data:image/jpeg;base64,${exifRotatedJpeg.toString('base64')}`, duration: 0 },
        { width: 600, height: 800, preserveOriginal: true },
      );
      expect(getStoredImageMetadata(saved)).toMatchObject({
        originalWidth: 600,
        originalHeight: 800,
        outputWidth: 600,
        outputHeight: 800,
        upscaled: false,
        resized: false,
        cropped: false,
        padded: false,
      });
      expect((await readFile(path.join(root, 'exif-preserve.jpg'))).equals(exifRotatedJpeg)).toBe(true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  describe('strict exact-dimension borderless cover post-processing', () => {
    it.each([
      {
        label: 'prod repro #1: portrait 1024x1120 (ar≈0.914) upstream for 2048x2048 target center-crops & upscales to exact 2048x2048 with zero white bars',
        inputW: 1024,
        inputH: 1120,
        targetW: 2048,
        targetH: 2048,
        expectedW: 2048,
        expectedH: 2048,
        expectedUpscaled: true,
        expectedCropped: true,
      },
      {
        label: 'prod repro #2: portrait 936x1024 (ar≈0.914) upstream for 2048x2048 target center-crops & upscales to exact 2048x2048 with zero white bars',
        inputW: 936,
        inputH: 1024,
        targetW: 2048,
        targetH: 2048,
        expectedW: 2048,
        expectedH: 2048,
        expectedUpscaled: true,
        expectedCropped: true,
      },
      {
        label: 'same-ratio 1024x1024 upstream upscales cleanly to exact 2048x2048 without cropping or padding',
        inputW: 1024,
        inputH: 1024,
        targetW: 2048,
        targetH: 2048,
        expectedW: 2048,
        expectedH: 2048,
        expectedUpscaled: true,
        expectedCropped: false,
      },
      {
        label: 'prod repro #3: oversized same-ratio 1254x1254 upstream for 1024x1024 (1:1) target downscales cleanly to exact 1024x1024',
        inputW: 1254,
        inputH: 1254,
        targetW: 1024,
        targetH: 1024,
        expectedW: 1024,
        expectedH: 1024,
        expectedUpscaled: false,
        expectedCropped: false,
      },
      {
        label: 'prod repro #4: square 1254x1254 upstream for 768x1024 (3:4) target center-crops & downscales to exact 768x1024',
        inputW: 1254,
        inputH: 1254,
        targetW: 768,
        targetH: 1024,
        expectedW: 768,
        expectedH: 1024,
        expectedUpscaled: false,
        expectedCropped: true,
      },
      {
        label: 'landscape 1536x1024 upstream for square 1024x1024 target center-crops to exact 1024x1024 without upscaling or white bars',
        inputW: 1536,
        inputH: 1024,
        targetW: 1024,
        targetH: 1024,
        expectedW: 1024,
        expectedH: 1024,
        expectedUpscaled: false,
        expectedCropped: true,
      },
      {
        label: 'small square 512x512 upstream for landscape 1536x1024 target center-crops & upscales to exact 1536x1024 without white bars',
        inputW: 512,
        inputH: 512,
        targetW: 1536,
        targetH: 1024,
        expectedW: 1536,
        expectedH: 1024,
        expectedUpscaled: true,
        expectedCropped: true,
      },
      {
        label: 'control #3: matching-ratio 768x512 upstream upscaled to exact 1536x1024',
        inputW: 768,
        inputH: 512,
        targetW: 1536,
        targetH: 1024,
        expectedW: 1536,
        expectedH: 1024,
        expectedUpscaled: true,
        expectedCropped: false,
      },
      {
        label: 'control #4: matching-ratio 512x768 upstream upscaled to exact 1024x1536',
        inputW: 512,
        inputH: 768,
        targetW: 1024,
        targetH: 1536,
        expectedW: 1024,
        expectedH: 1536,
        expectedUpscaled: true,
        expectedCropped: false,
      },
      {
        label: 'online case: portrait 768x1024 target receiving 1774x887 horizontal upstream center-crops & scales to exact 768x1024',
        inputW: 1774,
        inputH: 887,
        targetW: 768,
        targetH: 1024,
        expectedW: 768,
        expectedH: 1024,
        expectedUpscaled: true,
        expectedCropped: true,
      },
      {
        label: 'online case: portrait 768x1024 target receiving same-ratio oversized 1086x1448 upstream downscales cleanly',
        inputW: 1086,
        inputH: 1448,
        targetW: 768,
        targetH: 1024,
        expectedW: 768,
        expectedH: 1024,
        expectedUpscaled: false,
        expectedCropped: false,
      },
      {
        label: 'online case: portrait 1536x2048 target receiving square 1536x1536 upstream center-crops & upscales to exact 1536x2048',
        inputW: 1536,
        inputH: 1536,
        targetW: 1536,
        targetH: 2048,
        expectedW: 1536,
        expectedH: 2048,
        expectedUpscaled: true,
        expectedCropped: true,
      },
      {
        label: 'near-ratio 2:3 (1024x1536) upstream to 3:4 (1536x2048) target center-crops & upscales to exact 1536x2048 without stretching or white bars',
        inputW: 1024,
        inputH: 1536,
        targetW: 1536,
        targetH: 2048,
        expectedW: 1536,
        expectedH: 2048,
        expectedUpscaled: true,
        expectedCropped: true,
      },
    ])('$label', async ({ inputW, inputH, targetW, targetH, expectedW, expectedH, expectedUpscaled, expectedCropped }) => {
      const root = await mkdtemp(path.join(tmpdir(), 'drawing-cover-ratio-'));
      try {
        const input = await createGeometricTestImage(inputW, inputH, 'png');
        const storage = new LocalImageStorage(root);
        const saved = await storage.save(
          'cover-case',
          { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 },
          { width: targetW, height: targetH, upscale: true },
        );
        const processedMeta = getStoredImageMetadata(saved);
        const diskPath = path.join(root, path.basename(saved.imageUrl));
        const outputBytes = await readFile(diskPath);
        const inspected = await inspectGeometricOutput(outputBytes);

        expect([inspected.width, inspected.height]).toEqual([expectedW, expectedH]);
        expect(inspected.circleDistortion).toBeLessThan(0.02);
        if (!expectedCropped) {
          expect(inspected.topBorderPixels).toBeGreaterThan(0);
          expect(inspected.bottomBorderPixels).toBeGreaterThan(0);
          expect(inspected.leftBorderPixels).toBeGreaterThan(0);
          expect(inspected.rightBorderPixels).toBeGreaterThan(0);
        } else if (inputW / inputH > targetW / targetH) {
          // Horizontal overhang cropped; top & bottom edges remain intact
          expect(inspected.topBorderPixels).toBeGreaterThan(0);
          expect(inspected.bottomBorderPixels).toBeGreaterThan(0);
        } else {
          // Vertical overhang cropped; left & right edges remain intact
          expect(inspected.leftBorderPixels).toBeGreaterThan(0);
          expect(inspected.rightBorderPixels).toBeGreaterThan(0);
        }
        expect(inspected.padWhitePixels).toBe(0);
        expect(processedMeta).toMatchObject({
          originalWidth: inputW,
          originalHeight: inputH,
          outputWidth: expectedW,
          outputHeight: expectedH,
          upscaled: expectedUpscaled,
          cropped: expectedCropped,
          padded: false,
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('crops/downscales strictly without enlarging pixels when upscale is false', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'drawing-no-upscale-cover-'));
      try {
        const storage = new LocalImageStorage(root);

        // Oversized mismatched 1254x1254 for 768x1024 (3:4): inscribed 941x1254 >= 768x1024 -> exact 768x1024 without enlargement
        const largeSquare = await createGeometricTestImage(1254, 1254, 'png');
        const savedLarge = await storage.save(
          'no-upscale-large-square',
          { imageUrl: `data:image/png;base64,${largeSquare.toString('base64')}`, duration: 0 },
          { width: 768, height: 1024, upscale: false },
        );
        const largeOut = await inspectGeometricOutput(await readFile(path.join(root, path.basename(savedLarge.imageUrl))));
        expect([largeOut.width, largeOut.height]).toEqual([768, 1024]);
        expect(largeOut.circleDistortion).toBeLessThan(0.02);
        expect(largeOut.padWhitePixels).toBe(0);
        expect(getStoredImageMetadata(savedLarge)).toMatchObject({
          originalWidth: 1254,
          originalHeight: 1254,
          outputWidth: 768,
          outputHeight: 1024,
          upscaled: false,
          resized: true,
          cropped: true,
          padded: false,
        });

        // Small mismatched 600x600 for 768x1024 (3:4): inscribed 450x600 (exact 3:4) without enlargement
        const smallSquare = await createGeometricTestImage(600, 600, 'png');
        const savedSmall = await storage.save(
          'no-upscale-small-square',
          { imageUrl: `data:image/png;base64,${smallSquare.toString('base64')}`, duration: 0 },
          { width: 768, height: 1024, upscale: false },
        );
        const smallOut = await inspectGeometricOutput(await readFile(path.join(root, path.basename(savedSmall.imageUrl))));
        expect([smallOut.width, smallOut.height]).toEqual([450, 600]);
        expect(smallOut.circleDistortion).toBeLessThan(0.02);
        expect(smallOut.padWhitePixels).toBe(0);
        expect(getStoredImageMetadata(savedSmall)).toMatchObject({
          originalWidth: 600,
          originalHeight: 600,
          outputWidth: 450,
          outputHeight: 600,
          upscaled: false,
          resized: true,
          cropped: true,
          padded: false,
        });

        // Smaller same-ratio 1024x1024 for 2048x2048 stays byte-identical without enlarging
        const square1k = await createGeometricTestImage(1024, 1024, 'png');
        const savedSameRatio = await storage.save(
          'no-upscale-same-ratio',
          { imageUrl: `data:image/png;base64,${square1k.toString('base64')}`, duration: 0 },
          { width: 2048, height: 2048, upscale: false },
        );
        const sameBytes = await readFile(path.join(root, path.basename(savedSameRatio.imageUrl)));
        expect(sameBytes.equals(square1k)).toBe(true);
        expect(getStoredImageMetadata(savedSameRatio)).toMatchObject({
          originalWidth: 1024,
          originalHeight: 1024,
          outputWidth: 1024,
          outputHeight: 1024,
          upscaled: false,
          resized: false,
          cropped: false,
          padded: false,
        });

        // Same-ratio within 1% tolerance (1030x1020 vs 1024x1024) must not enlarge the shorter axis when upscale is false
        const nearSquare = await sharp({ create: { width: 1030, height: 1020, channels: 3, background: '#0f172a' } }).png().toBuffer();
        const nearNoUpscale = await postProcessGeneratedImage(nearSquare, 'image/png', {
          targetWidth: 1024,
          targetHeight: 1024,
          upscaleIfSmaller: false,
        });
        expect([nearNoUpscale.outputWidth, nearNoUpscale.outputHeight]).toEqual([1030, 1020]);
        expect(nearNoUpscale.upscaled).toBe(false);
        expect(nearNoUpscale.resized).toBe(false);
        expect(nearNoUpscale.cropped).toBe(false);

        const nearWithUpscale = await postProcessGeneratedImage(nearSquare, 'image/png', {
          targetWidth: 1024,
          targetHeight: 1024,
          upscaleIfSmaller: true,
        });
        expect([nearWithUpscale.outputWidth, nearWithUpscale.outputHeight]).toEqual([1024, 1024]);
        expect(nearWithUpscale.upscaled).toBe(true);
        expect(nearWithUpscale.cropped).toBe(false);

        // Format conversion + upscale: false with mismatched 1024x1120 -> 2048x2048 crops to inscribed 1024x1024 JPEG
        const portraitPng = await createGeometricTestImage(1024, 1120, 'png');
        const savedJpeg = await storage.save(
          'format-cover-no-upscale',
          { imageUrl: `data:image/png;base64,${portraitPng.toString('base64')}`, duration: 0 },
          {
            width: 2048,
            height: 2048,
            upscale: false,
            outputFormat: 'jpeg',
          },
        );
        const jpegMeta = getStoredImageMetadata(savedJpeg);
        const jpegBytes = await readFile(path.join(root, path.basename(savedJpeg.imageUrl)));
        const inspectedJpeg = await inspectGeometricOutput(jpegBytes);
        expect([inspectedJpeg.width, inspectedJpeg.height]).toEqual([1024, 1024]);
        expect(inspectedJpeg.padWhitePixels).toBe(0);
        expect(jpegMeta).toMatchObject({
          originalWidth: 1024,
          originalHeight: 1120,
          outputWidth: 1024,
          outputHeight: 1024,
          upscaled: false,
          resized: true,
          cropped: true,
          padded: false,
          formatConverted: true,
          outputFormat: 'jpeg',
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('preserves priority order: preserveOriginal, limitFileSize, and omitted target dimensions override post-processing', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'drawing-priority-order-'));
      try {
        const storage = new LocalImageStorage(root);
        const input = await createGeometricTestImage(1536, 1024, 'png');
        const dataUrl = `data:image/png;base64,${input.toString('base64')}`;

        // 1. preserveOriginal (continuous image chat / guided & native mask edits) wins over upscale + target size
        const preserved = await storage.save(
          'priority-preserve',
          { imageUrl: dataUrl, duration: 0 },
          { width: 1024, height: 1024, upscale: true, preserveOriginal: true },
        );
        const preservedBytes = await readFile(path.join(root, path.basename(preserved.imageUrl)));
        expect(preservedBytes.equals(input)).toBe(true);
        const preservedMeta = await sharp(preservedBytes).metadata();
        expect([preservedMeta.width, preservedMeta.height]).toEqual([1536, 1024]);

        // 2. limitFileSize (<5MB cap) wins over target sizing and keeps source aspect ratio
        const limited = await storage.save(
          'priority-limit',
          { imageUrl: dataUrl, duration: 0 },
          { width: 1024, height: 1024, upscale: true, limitFileSize: true },
        );
        const limitedBytes = await readFile(path.join(root, path.basename(limited.imageUrl)));
        expect(limitedBytes.length).toBeLessThan(5_000_000);
        const limitedMeta = await sharp(limitedBytes).metadata();
        expect([limitedMeta.width, limitedMeta.height]).toEqual([1536, 1024]);

        // 3. Auto / omitted target dimensions keep upstream dimensions up to maxDimension
        const autoSized = await storage.save(
          'priority-auto',
          { imageUrl: dataUrl, duration: 0 },
          { upscale: true },
        );
        const autoBytes = await readFile(path.join(root, path.basename(autoSized.imageUrl)));
        expect(autoBytes.equals(input)).toBe(true);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('defaults to borderless cover while still supporting explicit opt-in aspectMismatchMode preserve and contain', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'drawing-alpha-pad-'));
      try {
        const storage = new LocalImageStorage(root);
        const svg = [
          '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">',
          '<circle cx="256" cy="256" r="180" fill="#dc1428"/>',
          '</svg>',
        ].join('');
        const transparentSquare = await sharp(Buffer.from(svg)).png().toBuffer();
        const dataUrl = `data:image/png;base64,${transparentSquare.toString('base64')}`;

        // Default mode ('cover') center-crops to exact target canvas dimensions with padded=false, cropped=true
        const defaultResult = await postProcessGeneratedImage(transparentSquare, 'image/png', {
          targetWidth: 1536,
          targetHeight: 1024,
          upscaleIfSmaller: true,
        });
        expect([defaultResult.outputWidth, defaultResult.outputHeight]).toEqual([1536, 1024]);
        expect(defaultResult.padded).toBe(false);
        expect(defaultResult.cropped).toBe(true);
        expect(defaultResult.upscaled).toBe(true);

        // Explicit opt-in 'preserve' keeps upstream aspect ratio without cropping or padding
        const preserveResult = await postProcessGeneratedImage(transparentSquare, 'image/png', {
          targetWidth: 1536,
          targetHeight: 1024,
          upscaleIfSmaller: true,
          aspectMismatchMode: 'preserve',
        });
        expect([preserveResult.outputWidth, preserveResult.outputHeight]).toEqual([1024, 1024]);
        expect(preserveResult.padded).toBe(false);
        expect(preserveResult.cropped).toBe(false);
        expect(preserveResult.upscaled).toBe(true);

        // Explicit opt-in 'contain' preserves alpha transparency on PNG/WebP and flattens onto white for JPEG
        const savedPng = await storage.save(
          'alpha-png',
          { imageUrl: dataUrl, duration: 0 },
          { width: 1536, height: 1024, upscale: true, aspectMismatchMode: 'contain' },
        );
        const pngOut = await readFile(path.join(root, path.basename(savedPng.imageUrl)));
        const pngRaw = await sharp(pngOut).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        expect([pngRaw.info.width, pngRaw.info.height]).toEqual([1536, 1024]);
        expect(pngRaw.data[3]).toBe(0);
        expect(getStoredImageMetadata(savedPng)).toMatchObject({ padded: true, cropped: false, upscaled: true });

        const savedJpeg = await storage.save(
          'alpha-jpg',
          { imageUrl: dataUrl, duration: 0 },
          { width: 1536, height: 1024, upscale: true, outputFormat: 'jpeg', aspectMismatchMode: 'contain' },
        );
        const jpgOut = await readFile(path.join(root, path.basename(savedJpeg.imageUrl)));
        const jpgRaw = await sharp(jpgOut).raw().toBuffer({ resolveWithObject: true });
        expect([jpgRaw.info.width, jpgRaw.info.height]).toEqual([1536, 1024]);
        expect(jpgRaw.data[0]).toBeGreaterThan(245);
        expect(jpgRaw.data[1]).toBeGreaterThan(245);
        expect(jpgRaw.data[2]).toBeGreaterThan(245);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
