import { expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./assetsFixture')).allocateAssetsFixture());
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { createAssetStorage, validateAssetImage } from '../src/assets/storage';

const storage = createAssetStorage(fixture.uploads);
async function image() {
  const bytes = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#abc' } }).png().toBuffer();
  return validateAssetImage({ bytes, mime: 'image/png' });
}
function ownedPath(key: string) {
  const filename = path.resolve(fixture.uploads, 'assets', key);
  if (!filename.startsWith(path.resolve(fixture.uploads, 'assets') + path.sep)) throw new Error('Not an owned fixture path');
  return filename;
}
it('rollback removes only its own created files, never additional files in its directory', async () => {
  const lease = await storage.store(await image());
  const original = ownedPath(lease.file.storageKey);
  const preview = ownedPath(lease.file.previewKey);
  const unrelated = path.join(path.dirname(original), 'unrelated.txt');
  writeFileSync(unrelated, 'must survive');
  await lease.rollback();
  expect(existsSync(original)).toBe(false); expect(existsSync(preview)).toBe(false);
  expect(readFileSync(unrelated, 'utf8')).toBe('must survive');
});
it('rollback refuses to unlink a replacement occupying a formerly owned filename', async () => {
  const lease = await storage.store(await image());
  const original = ownedPath(lease.file.storageKey);
  const saved = ownedPath(lease.file.storageKey + '.saved');
  renameSync(original, saved);
  writeFileSync(original, 'replacement must survive');
  await lease.rollback();
  expect(readFileSync(original, 'utf8')).toBe('replacement must survive');
  expect(existsSync(saved)).toBe(true);
});
it('rejects traversal, absolute paths, external URLs and linked storage directories without reading or deleting their targets', async () => {
  const target = path.join(fixture.fixture, 'outside-assets');
  mkdirSync(target);
  writeFileSync(path.join(target, 'original.png'), 'private fixture sentinel');
  const id = randomUUID();
  symlinkSync(target, ownedPath(id), process.platform === 'win32' ? 'junction' : 'dir');
  for (const key of ['../outside-assets/original.png', path.join(target, 'original.png'), 'http://127.0.0.1/private', 'https://example.invalid/private', `${id}/original.png`]) {
    await expect(storage.read(key)).rejects.toMatchObject({ statusCode: 404 });
  }
  expect(readFileSync(path.join(target, 'original.png'), 'utf8')).toBe('private fixture sentinel');
});
