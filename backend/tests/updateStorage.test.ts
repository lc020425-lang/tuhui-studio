import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ActualPath from 'node:path';
const mocks = vi.hoisted(() => ({ paths: vi.fn(), legacy: vi.fn(), realpath: vi.fn(), upload: vi.fn(), video: vi.fn(), windowsPaths: false }));
// 自动更新控制器只支持Linux的/data挂载；跨平台测试显式模拟目标部署的路径语义。
vi.mock('path', async original => {
  const actual = await original<typeof ActualPath>();
  const selected = () => mocks.windowsPaths ? actual.win32 : actual.posix;
  return { default: {
    ...actual.default,
    resolve: (...parts: string[]) => selected().resolve(...parts),
    dirname: (value: string) => selected().dirname(value),
    join: (...parts: string[]) => selected().join(...parts),
  } };
});
vi.mock('fs/promises', () => ({ realpath: mocks.realpath }));
vi.mock('../src/services/imageStorage', () => ({ getUploadDirectory: mocks.upload }));
vi.mock('../src/services/videoStorage', () => ({ getVideoUploadDirectory: mocks.video }));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  generatedImage: { findMany: mocks.paths }, generatedVideo: { findMany: mocks.paths },
  productSuitePreset: { findMany: mocks.paths }, chatAttachment: { findMany: mocks.paths },
  creativeMessage: { findMany: mocks.legacy },
} }));
import { isPersistentDataPath, isUpdateStorageSafe } from '../src/services/updateStorage';
beforeEach(() => {
  mocks.windowsPaths = false;
  vi.resetAllMocks(); mocks.paths.mockResolvedValue([]); mocks.legacy.mockResolvedValue([]);
  mocks.realpath.mockImplementation(async value => value); mocks.upload.mockReturnValue('/data/uploads');
  mocks.video.mockReturnValue('/data/videos'); vi.stubEnv('CHAT_ATTACHMENT_DIR', '');
});
describe('automatic update media preservation boundary', () => {
  it('accepts active and historical paths confined to the shared data mount', async () => {
    mocks.paths.mockResolvedValue([{ storageDir: '/data/older-uploads' }, { storageDir: '' }]);
    expect(await isUpdateStorageSafe()).toBe(true);
  });
  it('rejects a DB hot directory or retained historical record outside that mount', async () => {
    mocks.upload.mockReturnValue('/app/backend/custom-images'); expect(await isUpdateStorageSafe()).toBe(false);
    mocks.upload.mockReturnValue('/data/uploads'); mocks.paths.mockResolvedValue([{ storageDir: '/app/backend/old-media' }]);
    expect(await isUpdateStorageSafe()).toBe(false);
  });
  it('rejects symlink escapes, traversal and deceptive data prefixes', async () => {
    mocks.realpath.mockResolvedValue('/outside'); expect(await isPersistentDataPath('/data/link')).toBe(false);
    expect(await isPersistentDataPath('/data/../outside')).toBe(false);
    expect(await isPersistentDataPath('/data-other/uploads')).toBe(false);
  });
  it('validates a missing leaf against its actual existing ancestor', async () => {
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
    mocks.realpath.mockRejectedValueOnce(missing).mockResolvedValueOnce('/outside');
    expect(await isPersistentDataPath('/data/escape/new')).toBe(false);
    mocks.realpath.mockRejectedValueOnce(missing).mockResolvedValueOnce('/data/uploads');
    expect(await isPersistentDataPath('/data/uploads/new')).toBe(true);
  });
  it('checks attachment and legacy embedded storage, fails closed on malformed legacy metadata', async () => {
    vi.stubEnv('CHAT_ATTACHMENT_DIR', '/tmp/attachments'); expect(await isUpdateStorageSafe()).toBe(false);
    vi.stubEnv('CHAT_ATTACHMENT_DIR', ''); mocks.legacy.mockResolvedValue([{ attachments: '[{"storageDir":"/outside"}]' }]);
    expect(await isUpdateStorageSafe()).toBe(false);
    mocks.legacy.mockResolvedValue([{ attachments: '{broken' }]); expect(await isUpdateStorageSafe()).toBe(false);
  });
  it('不将Windows本机盘符路径误认为Linux持久化挂载', async () => {
    mocks.windowsPaths = true;
    expect(await isPersistentDataPath('/data/uploads')).toBe(false);
    expect(await isPersistentDataPath('C:/data/uploads')).toBe(false);
    expect(mocks.realpath).not.toHaveBeenCalled();
  });
  it('rejects unbounded inventories and propagates unavailable storage indexes', async () => {
    mocks.paths.mockResolvedValue(Array.from({ length: 257 }, () => ({ storageDir: '/data/uploads' })));
    expect(await isUpdateStorageSafe()).toBe(false);
    mocks.paths.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(isUpdateStorageSafe()).rejects.toThrow();
  });
});
