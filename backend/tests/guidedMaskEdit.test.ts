import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { prepareGuidedMaskEdit, validateGuidedMaskEditInput } from '../src/services/guidedMaskEdit';

const url = (bytes: Buffer) => 'data:image/png;base64,' + bytes.toString('base64');
const png = (data: Buffer, width: number, height: number) => sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
async function fixture(width = 80, height = 60) {
  const source = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) { source[i * 4] = i % 251; source[i * 4 + 1] = (i * 7) % 255; source[i * 4 + 2] = 80; source[i * 4 + 3] = i % 3 === 0 ? 0 : i % 3 === 1 ? 128 : 255; }
  return { source, mask: Buffer.alloc(width * height * 4, 255), width, height };
}
const generated = () => sharp({ create: { width: 128, height: 128, channels: 4, background: '#00ff00' } }).png().toBuffer();

describe('guided mask image composition', () => {
  it('preserves all opaque-mask RGBA pixels, including transparent source pixels, and blends soft edges', async () => {
    const f = await fixture();
    const selected = (12 * f.width + 55) * 4;
    const soft = (13 * f.width + 55) * 4;
    f.mask[selected + 3] = 0; f.mask[soft + 3] = 128;
    f.source[soft + 3] = 255;
    const second = (40 * f.width + 10) * 4;
    f.mask[second + 3] = 0;
    const edit = await prepareGuidedMaskEdit({ model: 'test', prompt: '把涂抹区域改成绿色', sourceImage: url(await png(f.source, f.width, f.height)), mask: url(await png(f.mask, f.width, f.height)) });
    const out = await sharp(await edit.compose(await generated())).ensureAlpha().raw().toBuffer();
    const outside = [...f.mask.keys()].filter(i => i % 4 === 0 && f.mask[i + 3] === 255);
    expect(outside.every(i => out.subarray(i, i + 4).equals(f.source.subarray(i, i + 4)))).toBe(true);
    expect([...out.subarray(selected, selected + 4)]).toEqual([0, 255, 0, 255]);
    expect([...out.subarray(second, second + 4)]).toEqual([0, 255, 0, 255]);
    expect(out[soft]).toBe(Math.round(f.source[soft] * 128 / 255));
    expect(out[soft + 1]).toBe(Math.round(f.source[soft + 1] * 128 / 255 + 127));
    expect(out[soft + 3]).toBe(255);
  });

  it.each([[32, 100], [100, 32]])('maps padded views back to original %sx%s dimensions without moving edge selections', async (width, height) => {
    const f = await fixture(width, height);
    for (const offset of [0, (width * height - 1) * 4]) f.mask[offset + 3] = 0;
    const edit = await prepareGuidedMaskEdit({ model: 'test', prompt: '绿色', sourceImage: url(await png(f.source, width, height)), mask: url(await png(f.mask, width, height)) });
    const { data, info } = await sharp(await edit.compose(await generated())).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([width, height]);
    expect([...data.subarray(0, 4)]).toEqual([0, 255, 0, 255]);
    expect([...data.subarray(-4)]).toEqual([0, 255, 0, 255]);
    expect(data.subarray(4, -4).equals(f.source.subarray(4, -4))).toBe(true);
  });

  it('supports a fully selected image and never sends an unsupported native mask', async () => {
    const f = await fixture(50, 70);
    for (let i = 3; i < f.mask.length; i += 4) f.mask[i] = 0;
    const edit = await prepareGuidedMaskEdit({
      model: 'test',
      prompt: '绿色',
      jobId: 'stable-id',
      aspectRatio: '16:9',
      resolution: '4k',
      imageSize: '4K',
      width: 3840,
      height: 2160,
      sourceImages: [url(await png(f.source, 50, 70))],
      sourceImage: url(await png(f.source, 50, 70)),
      mask: url(await png(f.mask, 50, 70)),
    });
    expect(edit.options).toMatchObject({
      model: 'test',
      jobId: 'stable-id',
      mask: undefined,
      sourceImages: undefined,
      aspectRatio: '1:1',
      resolution: '2k',
      imageSize: '2K',
      width: 2048,
      height: 2048,
    });
    expect(edit.options.prompt).toContain('标注');
    const { data, info } = await sharp(await edit.compose(await generated())).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([50, 70]);
    expect([...data].every((value, i) => value === ([0, 255, 0, 255][i % 4]))).toBe(true);
  });

  it('sets 1k/1K for smaller guided edits and center-crops non-square upstream responses with fit cover without stretching', async () => {
    const f = await fixture(100, 100);
    for (let i = 3; i < f.mask.length; i += 4) f.mask[i] = 0;
    const edit = await prepareGuidedMaskEdit({
      model: 'test',
      prompt: 'red circle',
      width: 768,
      height: 1024,
      aspectRatio: '3:4',
      sourceImage: url(await png(f.source, 100, 100)),
      mask: url(await png(f.mask, 100, 100)),
    });
    expect(edit.options).toMatchObject({
      sourceImages: undefined,
      aspectRatio: '1:1',
      resolution: '1k',
      imageSize: '1K',
      width: 1024,
      height: 1024,
    });

    // Upstream returns a 2:1 non-square image with a centered circle (radius 30 inside 200x100)
    const nonSquareUpstream = await sharp(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#e2e8f0"/><circle cx="100" cy="50" r="30" fill="#dc1428"/></svg>',
    )).png().toBuffer();
    const { data, info } = await sharp(await edit.compose(nonSquareUpstream)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([100, 100]);
    let minX = info.width; let maxX = -1; let minY = info.height; let maxY = -1;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const idx = (y * info.width + x) * 4;
        if (data[idx] > 180 && data[idx + 1] < 70 && data[idx + 2] < 70) {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
      }
    }
    const circleW = maxX - minX + 1;
    const circleH = maxY - minY + 1;
    // With fit: 'cover', circle remains circular (~60x60) instead of stretched to 30x60 under fit: 'fill'
    expect(Math.abs(circleW - circleH) / Math.max(circleW, circleH)).toBeLessThan(0.05);
  });

  it('normalizes JPEG orientation before validating mask size and restores those pixels', async () => {
    const jpeg = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#f03010' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const mask = Buffer.alloc(60 * 80 * 4, 255); mask[3] = 0;
    const edit = await prepareGuidedMaskEdit({ model: 'test', prompt: '绿色', sourceImage: 'data:image/jpeg;base64,' + jpeg.toString('base64'), mask: url(await png(mask, 60, 80)) });
    const out = await sharp(await edit.compose(await generated())).ensureAlpha().raw().toBuffer();
    const original = await sharp(jpeg).rotate().ensureAlpha().raw().toBuffer();
    expect([edit.width, edit.height]).toEqual([60, 80]);
    expect(out.subarray(4).equals(original.subarray(4))).toBe(true);
  });

  it('rejects empty selections before making any upstream request', async () => {
    const f = await fixture();
    await expect(validateGuidedMaskEditInput(url(await png(f.source, 80, 60)), url(await png(f.mask, 80, 60)))).rejects.toThrow('涂抹');
  });
  it('rejects mismatched dimensions instead of resizing the user selection', async () => {
    const f = await fixture(); f.mask[3] = 0;
    await expect(validateGuidedMaskEditInput(url(await png(f.source, 80, 60)), url(await png(f.mask, 60, 80)))).rejects.toThrow('尺寸不一致');
  });
  it('rejects RGB masks that do not contain an alpha selection', async () => {
    const f = await fixture();
    const rgb = await sharp(await png(f.mask, 80, 60)).removeAlpha().png().toBuffer();
    await expect(validateGuidedMaskEditInput(url(await png(f.source, 80, 60)), url(rgb))).rejects.toThrow('透明');
  });
  it('rejects broken image bytes and oversized dimensions with a readable error', async () => {
    await expect(validateGuidedMaskEditInput(url(Buffer.from('broken')), url(Buffer.from('broken')))).rejects.toThrow('无法读取');
    const source = await sharp({ create: { width: 4097, height: 1, channels: 4, background: 'red' } }).png().toBuffer();
    const mask = await sharp({ create: { width: 4097, height: 1, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).png().toBuffer();
    await expect(validateGuidedMaskEditInput(url(source), url(mask))).rejects.toThrow('4096');
  });
});
