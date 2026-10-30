import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('../src/services/visionPrompt', () => ({ normalizeVisionImage: vi.fn(async (value: string) => value) }));
import {
  LocalImageStorage, getImageStorage, getUploadDirectory, localStoragePath, resolveImageStorageDirectory,
  setUploadDirectory, storageDirectoryForRecord,
} from '../src/services/imageStorage';
import {
  getVideoStorage, getVideoUploadDirectory, resolveVideoStorageDirectory,
  setVideoUploadDirectory, videoStorageDirectoryForRecord,
} from '../src/services/videoStorage';
import {
  readProductSuiteReferenceImages, removeProductSuitePresetDirectory,
  removeProductSuiteReferenceImages, storeProductSuiteReferenceImages,
} from '../src/services/productSuitePresets';
import { parseRemoteVideoTask } from '../src/services/agnesVideo';
import { parseGrokVideoTask } from '../src/services/grokVideo';

let parent: string;
let active: string;
let historical: string;
beforeEach(async () => {
  parent = await mkdtemp(path.join(tmpdir(), 'drawing-storage-boundaries-'));
  active = path.join(parent, 'active');
  historical = path.join(parent, 'historical');
  await Promise.all([mkdir(active), mkdir(historical)]);
  setUploadDirectory(active);
  setVideoUploadDirectory(active);
});
afterEach(async () => {
  setUploadDirectory(null);
  setVideoUploadDirectory(null);
  await rm(parent, { recursive: true, force: true });
});

describe('管理员根目录和服务器生成文件名的边界回归', () => {
  it('保留管理员明确配置根目录及历史目录，而不将其伪装成上传路径沙箱', async () => {
    expect(getUploadDirectory()).toBe(active);
    expect(getVideoUploadDirectory()).toBe(active);
    expect(path.resolve(storageDirectoryForRecord(historical))).toBe(historical);
    expect(path.resolve(videoStorageDirectoryForRecord(historical))).toBe(historical);
    await writeFile(path.join(historical, 'server-id.png'), '历史图像');
    await writeFile(path.join(historical, 'server-id.mp4'), '历史视频');
    expect(await resolveImageStorageDirectory(historical, ['/uploads/server-id.png'])).toBe(historical);
    expect(await resolveVideoStorageDirectory(historical, '/videos/server-id.mp4')).toBe(historical);
    await rm(path.join(historical, 'server-id.png'));
    await rm(path.join(historical, 'server-id.mp4'));
    await writeFile(path.join(active, 'server-id.png'), '迁移图像');
    await writeFile(path.join(active, 'server-id.mp4'), '迁移视频');
    expect(await resolveImageStorageDirectory(historical, ['/uploads/server-id.png'])).toBe(active);
    expect(await resolveVideoStorageDirectory(historical, '/videos/server-id.mp4')).toBe(active);
    expect(await resolveImageStorageDirectory(null, [])).toBe(active);
    expect(await resolveVideoStorageDirectory(null, '/videos/unknown.mp4')).toBe(active);
    await getImageStorage(historical).ensureReady();
    await getVideoStorage(historical).ensureReady();
    expect(await readdir(historical)).toEqual(['thumbnails']);
  });

  it.each([
    '/uploads/../outside.png', '/uploads/%2e%2e%2foutside.png', '/uploads/%2foutside.png',
    '/uploads/%ZZ', '/uploads/', '/uploads-other/file.png', 'https://cdn.example/file.png',
  ])('本地媒体解析拒绝不安全URL：%s', url => {
    expect(localStoragePath(active, url)).toBeNull();
  });

  it('删除拒绝穿越和同前缀旁路，叶子软链接只删除链接而非外部目标', async context => {
    const sentinel = path.join(parent, 'outside.png');
    await writeFile(sentinel, '必须保留');
    await writeFile(path.join(active, 'inside.png'), '可删除');
    try {
      await symlink(sentinel, path.join(active, 'link.png'));
    } catch (error) {
      // Windows file symlinks require Developer Mode or elevated privileges; Linux CI covers the link boundary.
      if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code || '')) {
        context.skip('Windows file symlink privilege unavailable; exercised in Linux verification');
      }
      throw error;
    }
    const storage = new LocalImageStorage(active);
    expect(await storage.remove(['/uploads/../outside.png', '/uploads/%2e%2e%2foutside.png', '/uploads/%ZZ', '/uploads-other/outside.png', '/uploads/link.png', '/uploads/inside.png']))
      .toEqual({ failedPaths: [] });
    expect(await readFile(sentinel, 'utf8')).toBe('必须保留');
    expect(await readdir(active)).toEqual([]);
    expect(localStoragePath(active, '/uploads/thumbnails/server-id.webp?access_token=fixture')).toBe(path.join(active, 'thumbnails', 'server-id.webp'));
  });

  it('图像文件名使用调用者给出的内部ID和解码格式白名单，不接受远端文件名', async () => {
    const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).png().toBuffer();
    const saved = await new LocalImageStorage(active).save('server-uuid-attempt', { imageUrl: `data:image/png;base64,${bytes.toString('base64')}`, duration: 0 });
    expect(saved).toEqual({ imageUrl: '/uploads/server-uuid-attempt.png', thumbnailUrl: '/uploads/thumbnails/server-uuid-attempt.webp' });
    expect(await readFile(path.join(active, 'server-uuid-attempt.png'))).toEqual(bytes);
  });

  it('预设只复用属于同一UUID的严格文件名，拒绝编码路径与跨预设引用', async () => {
    const id = 'e54c5c1a-276e-4ce9-a581-9295abf77fd3';
    const source = 'data:image/jpeg;base64,' + Buffer.from('仅供目录约束测试').toString('base64');
    const stored = await storeProductSuiteReferenceImages(id, [source], active);
    expect(stored.urls).toHaveLength(1);
    expect(stored.urls[0]).toMatch(new RegExp(`^/uploads/suite-presets/${id}/[0-9a-f-]+\\.jpg$`));
    expect(await readProductSuiteReferenceImages(id, stored.urls, active)).toEqual([source]);
    expect(await storeProductSuiteReferenceImages(id, stored.urls, active)).toEqual({ urls: stored.urls, createdUrls: [] });
    for (const filename of ['../outside.jpg', '%2e%2e%2foutside.jpg', '..\\outside.jpg', '/outside.jpg', 'not-uuid.jpg']) {
      const invalid = `/uploads/suite-presets/${id}/${filename}`;
      await expect(storeProductSuiteReferenceImages(id, [invalid], active)).rejects.toThrow('does not belong');
      await expect(readProductSuiteReferenceImages(id, [invalid], active)).rejects.toThrow('invalid');
    }
    await expect(storeProductSuiteReferenceImages('other-preset', stored.urls, active)).rejects.toThrow('does not belong');
    const sentinel = path.join(parent, 'outside.jpg');
    await writeFile(sentinel, '外部文件不受影响');
    await removeProductSuiteReferenceImages(id, [`/uploads/suite-presets/${id}/../../outside.jpg`], active);
    expect(await readFile(sentinel, 'utf8')).toBe('外部文件不受影响');
    await removeProductSuitePresetDirectory(id, active);
    expect(await readdir(path.join(active, 'suite-presets'))).toEqual(['other-preset']);
  });
});

describe('视频百分比解析不是注入净化', () => {
  it.each(['25%%', '%%50', '-99%', '999%', 'Infinity%', '<script>%'])('异常进度%s只能变成有限0至100数值', progress => {
    for (const parse of [parseRemoteVideoTask, parseGrokVideoTask]) {
      const task = parse({ status: 'processing', progress });
      expect(Number.isFinite(task.progress)).toBe(true);
      expect(task.progress).toBeGreaterThanOrEqual(0);
      expect(task.progress).toBeLessThanOrEqual(100);
      expect(parse({ status: 'completed', progress }).progress).toBe(100);
    }
  });
});
