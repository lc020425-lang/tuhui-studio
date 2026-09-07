import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/logger', () => ({ logger: { warn: vi.fn() } }));
import { LocalImageStorage } from '../src/services/imageStorage';

describe('generation resolution storage', () => {
  it.each([
    { input: 4096, requested: 4096, expected: 4096 },
    { input: 2048, requested: 2048, expected: 2048 },
    { input: 1254, requested: 1024, expected: 1254 },
    { input: 4096, requested: 1024, expected: 2048 },
    { input: 1024, requested: 4096, expected: 1024 },
  ])('stores $input at $expected for requested $requested', async ({ input, requested, expected }) => {
    const root = await mkdtemp(path.join(tmpdir(), 'drawing-resolution-test-'));
    const image = await sharp({ create: { width: input, height: input, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const storage = new LocalImageStorage(root);
    const saved = await storage.save('image', { imageUrl: `data:image/png;base64,${image.toString('base64')}`, duration: 0 }, { width: requested, height: requested });
    const original = await sharp(await readFile(path.join(root, 'image.png'))).metadata();
    expect([original.width, original.height]).toEqual([expected, expected]);
    expect([saved.width, saved.height]).toEqual([original.width, original.height]);
    const thumbnail = await sharp(await readFile(path.join(root, 'thumbnails/image.webp'))).metadata();
    expect([thumbnail.width, thumbnail.height]).toEqual([480, 480]);
  });
});
