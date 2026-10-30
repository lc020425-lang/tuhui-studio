import { mkdtemp, mkdir, writeFile, readFile, symlink, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { LocalImageStorage } from '../src/services/imageStorage';
import { LocalVideoStorage } from '../src/services/videoStorage';
describe('media deletion through directory links', () => {
  it('never deletes an external file reached through a linked parent directory', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tuhui-media-link-'));
    try {
      const media = path.join(root, 'media'), outside = path.join(root, 'outside');
      await mkdir(media); await mkdir(outside);
      await writeFile(path.join(outside, 'sentinel.png'), 'keep-image');
      await writeFile(path.join(outside, 'sentinel.mp4'), 'keep-video');
      await symlink(outside, path.join(media, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
      const removed = await new LocalImageStorage(media).remove(['/uploads/linked/sentinel.png']);
      expect(removed.failedPaths).toHaveLength(1);
      expect(await new LocalVideoStorage(media).remove('/videos/linked/sentinel.mp4')).toBe(false);
      expect(await readFile(path.join(outside, 'sentinel.png'), 'utf8')).toBe('keep-image');
      expect(await readFile(path.join(outside, 'sentinel.mp4'), 'utf8')).toBe('keep-video');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
