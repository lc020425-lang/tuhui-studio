import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/logger', () => ({ logger: { warn: vi.fn() } }));
import { LocalImageStorage, setUploadDirectory } from '../src/services/imageStorage';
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

  describe('fixed-size worker output enforcement without stretching or cropping', () => {
    it.each([
      {
        label: 'minimal repro #1: landscape 1536x1024 upstream normalized to square 1024x1024',
        inputW: 1536,
        inputH: 1024,
        targetW: 1024,
        targetH: 1024,
        expectPadding: true,
      },
      {
        label: 'minimal repro #2: small square 512x512 upstream normalized to landscape 1536x1024',
        inputW: 512,
        inputH: 512,
        targetW: 1536,
        targetH: 1024,
        expectPadding: true,
      },
      {
        label: 'control #3: matching-ratio 768x512 upstream upscaled to 1536x1024',
        inputW: 768,
        inputH: 512,
        targetW: 1536,
        targetH: 1024,
        expectPadding: false,
      },
      {
        label: 'control #4: matching-ratio 512x768 upstream upscaled to 1024x1536',
        inputW: 512,
        inputH: 768,
        targetW: 1024,
        targetH: 1536,
        expectPadding: false,
      },
      {
        label: 'online case: portrait 768x1024 target receiving 1774x887 horizontal upstream',
        inputW: 1774,
        inputH: 887,
        targetW: 768,
        targetH: 1024,
        expectPadding: true,
      },
      {
        label: 'online case: portrait 768x1024 target receiving same-ratio oversized 1086x1448 upstream',
        inputW: 1086,
        inputH: 1448,
        targetW: 768,
        targetH: 1024,
        expectPadding: false,
      },
      {
        label: 'online case: portrait 1536x2048 target receiving square 1536x1536 upstream',
        inputW: 1536,
        inputH: 1536,
        targetW: 1536,
        targetH: 2048,
        expectPadding: true,
      },
      {
        label: 'near-ratio 2:3 (1024x1536) upstream to 3:4 (1536x2048) target must contain-pad instead of stretching',
        inputW: 1024,
        inputH: 1536,
        targetW: 1536,
        targetH: 2048,
        expectPadding: true,
      },
    ])('$label', async ({ inputW, inputH, targetW, targetH, expectPadding }) => {
      const root = await mkdtemp(path.join(tmpdir(), 'drawing-fixed-size-'));
      try {
        const input = await createGeometricTestImage(inputW, inputH, 'png');
        const storage = new LocalImageStorage(root);
        const saved = await storage.save(
          'fixed-case',
          { imageUrl: `data:image/png;base64,${input.toString('base64')}`, duration: 0 },
          { width: targetW, height: targetH, upscale: true },
        );
        const diskPath = path.join(root, path.basename(saved.imageUrl));
        const outputBytes = await readFile(diskPath);
        const inspected = await inspectGeometricOutput(outputBytes);

        expect([inspected.width, inspected.height]).toEqual([targetW, targetH]);
        expect(inspected.circleDistortion).toBeLessThan(0.02);
        expect(inspected.topBorderPixels).toBeGreaterThan(0);
        expect(inspected.bottomBorderPixels).toBeGreaterThan(0);
        expect(inspected.leftBorderPixels).toBeGreaterThan(0);
        expect(inspected.rightBorderPixels).toBeGreaterThan(0);
        if (expectPadding) {
          expect(inspected.padWhitePixels).toBeGreaterThan(0);
        } else {
          expect(inspected.padWhitePixels).toBe(0);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('preserves priority order: preserveOriginal, limitFileSize, and omitted target dimensions override fixed-size normalization', async () => {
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

        // 2. limitFileSize (<5MB cap) wins over fixed-size padding and keeps source aspect ratio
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

    it('preserves alpha transparency when contain-padding PNG/WebP and flattens onto white for JPEG', async () => {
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

        const savedPng = await storage.save(
          'alpha-png',
          { imageUrl: dataUrl, duration: 0 },
          { width: 1536, height: 1024, upscale: true },
        );
        const pngOut = await readFile(path.join(root, path.basename(savedPng.imageUrl)));
        const pngRaw = await sharp(pngOut).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        expect([pngRaw.info.width, pngRaw.info.height]).toEqual([1536, 1024]);
        // Top-left padded pixel remains fully transparent
        expect(pngRaw.data[3]).toBe(0);

        const savedJpeg = await storage.save(
          'alpha-jpg',
          { imageUrl: dataUrl, duration: 0 },
          { width: 1536, height: 1024, upscale: true, outputFormat: 'jpeg' },
        );
        const jpgOut = await readFile(path.join(root, path.basename(savedJpeg.imageUrl)));
        const jpgRaw = await sharp(jpgOut).raw().toBuffer({ resolveWithObject: true });
        expect([jpgRaw.info.width, jpgRaw.info.height]).toEqual([1536, 1024]);
        // Top-left padded pixel flattened onto white (#ffffff)
        expect(jpgRaw.data[0]).toBeGreaterThan(245);
        expect(jpgRaw.data[1]).toBeGreaterThan(245);
        expect(jpgRaw.data[2]).toBeGreaterThan(245);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
