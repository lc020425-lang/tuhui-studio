import sharp from 'sharp';

const DATA_URI = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i;

function decodeImage(source: string): { mime: string; bytes: Buffer } {
  const match = DATA_URI.exec(source);
  if (!match) throw new Error('Reference must be a PNG, JPEG, or WebP data URI');
  const bytes = Buffer.from(match[2].replace(/[\r\n]/g, ''), 'base64');
  if (!bytes.length) throw new Error('Reference image is empty');
  return { mime: match[1].toLowerCase(), bytes };
}

const BOARD_SIZE = 1024;
const MAX_BOARD_VIEWS = 6;

/**
 * Existing image providers accept one source image. Build a square reference
 * board so every authoritative product view (and the optional selected style
 * sample) reaches that provider instead of silently dropping all but view 1.
 * The grid follows the view count (2 → 2×1, 3–4 → 2×2, 5–6 → 3×2) so every
 * cell stays on the canvas; a short last row is centred.
 */
export async function composeImageReferenceBoard(images: string[]): Promise<string> {
  if (images.length <= 1) return images[0] || '';
  const views = images.slice(0, MAX_BOARD_VIEWS);
  const columns = Math.ceil(Math.sqrt(views.length));
  const rows = Math.ceil(views.length / columns);
  const cellWidth = Math.floor(BOARD_SIZE / columns);
  const cellHeight = Math.floor(BOARD_SIZE / rows);
  const buffers = await Promise.all(views.map(image => {
    const { bytes } = decodeImage(image);
    return sharp(bytes, { limitInputPixels: 100_000_000, failOn: 'error' })
      .rotate().resize(cellWidth, cellHeight, { fit: 'contain', background: '#ffffff' }).png().toBuffer();
  }));
  const board = await sharp({ create: { width: BOARD_SIZE, height: BOARD_SIZE, channels: 4, background: '#ffffff' } })
    .composite(buffers.map((input, index) => {
      const row = Math.floor(index / columns);
      const viewsInRow = Math.min(columns, views.length - row * columns);
      const rowOffset = Math.floor((BOARD_SIZE - viewsInRow * cellWidth) / 2);
      return { input, left: rowOffset + (index % columns) * cellWidth, top: row * cellHeight };
    }))
    .png().toBuffer();
  return `data:image/png;base64,${board.toString('base64')}`;
}
