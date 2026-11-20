import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { composeImageReferenceBoard } from '../src/services/imageReferenceBoard';

const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const viewColours = [[220, 40, 40], [40, 160, 60], [40, 80, 220], [240, 190, 20], [150, 60, 170], [20, 170, 170], [10,90,70], [40,140,240], [80,50,120], [210,80,130]];

async function solidView([r, g, b]: number[]): Promise<string> {
  const bytes = await sharp({ create: { width: 300, height: 400, channels: 3, background: { r, g, b } } }).png().toBuffer();
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

/** Colours on a coarse sampling grid: enough to tell whether each view was drawn at all. */
async function boardColours(board: string): Promise<Set<string>> {
  const { data, info } = await sharp(Buffer.from(board.split(',', 2)[1], 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const colours = new Set<string>();
  for (let y = 0; y < info.height; y += 16) {
    for (let x = 0; x < info.width; x += 16) {
      const offset = (y * info.width + x) * info.channels;
      colours.add(`${data[offset]},${data[offset + 1]},${data[offset + 2]}`);
    }
  }
  return colours;
}

describe('image reference board', () => {
  it('keeps a single source unchanged and combines multiple views into a square board', async () => {
    await expect(composeImageReferenceBoard([pixel])).resolves.toBe(pixel);
    const board = await composeImageReferenceBoard([pixel, pixel, pixel]);
    const encoded = board.split(',', 2)[1];
    const metadata = await sharp(Buffer.from(encoded, 'base64')).metadata();
    expect(board.startsWith('data:image/png;base64,')).toBe(true);
    expect(metadata.width).toBe(metadata.height);
    expect(metadata.width).toBe(1024);
  });

  it.each([2, 3, 4, 5, 6, 10])('draws all %i views inside the board', async count => {
    const colours = viewColours.slice(0, count);
    const visible = await boardColours(await composeImageReferenceBoard(await Promise.all(colours.map(solidView))));
    for (const colour of colours) expect(visible).toContain(colour.join(','));
  });

});
