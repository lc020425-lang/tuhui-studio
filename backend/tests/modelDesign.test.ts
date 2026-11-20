import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  siteFindMany: vi.fn(),
  assetFindMany: vi.fn(),
  assetGroupBy: vi.fn(),
}));

vi.mock('../src/utils/prisma', () => ({
  prisma: {
    siteConfig: { findMany: mocks.siteFindMany },
    modelDesignAsset: {
      findMany: mocks.assetFindMany,
      groupBy: mocks.assetGroupBy,
    },
  },
}));

import {
  signExternalMediaUrl,
  signModelAssetUrl,
  verifyExternalMediaSignature,
  verifyModelAssetSignature,
} from '../src/modules/model-design/mediaSign';
import {
  DEFAULT_EXTERNAL_LIBRARY_URL,
  invalidateExternalLibraryCache,
  queryCostumeCatalog,
  queryPoseCatalog,
  validateExternalMediaRef,
} from '../src/modules/model-design/externalLibrary.service';
import { validateSiteConfigPatch } from '../src/modules/admin/siteConfig.service';

describe('model-design media signing & security boundaries', () => {
  it('signs and verifies own asset URLs and rejects tampered/expired signatures', () => {
    const now = Date.now();
    const signed = signModelAssetUrl('asset-1', 'thumb', now);
    const parsed = new URL(signed, 'https://internal.invalid');
    expect(parsed.pathname).toBe('/api/model-design/media/asset/asset-1');
    expect(verifyModelAssetSignature('asset-1', 'thumb', parsed.searchParams.get('sig'), parsed.searchParams.get('exp'))).toBe(true);
    expect(verifyModelAssetSignature('asset-1', 'original', parsed.searchParams.get('sig'), parsed.searchParams.get('exp'))).toBe(false);
    expect(verifyModelAssetSignature('asset-2', 'thumb', parsed.searchParams.get('sig'), parsed.searchParams.get('exp'))).toBe(false);
    expect(verifyModelAssetSignature('asset-1', 'thumb', parsed.searchParams.get('sig'), String(now - 1000))).toBe(false);
  });

  it('signs and verifies external media refs', () => {
    const signed = signExternalMediaUrl('thumbs/pose_01.webp');
    const parsed = new URL(signed, 'https://internal.invalid');
    expect(verifyExternalMediaSignature('thumbs/pose_01.webp', parsed.searchParams.get('sig'), parsed.searchParams.get('exp'))).toBe(true);
    expect(verifyExternalMediaSignature('thumbs/other.webp', parsed.searchParams.get('sig'), parsed.searchParams.get('exp'))).toBe(false);
  });

  it('blocks SSRF domains, path traversal, and non-image paths in validateExternalMediaRef', () => {
    const remoteCfg = { mode: 'remote' as const, localDir: null, sourceUrl: DEFAULT_EXTERNAL_LIBRARY_URL, enabled: true };
    expect(validateExternalMediaRef('thumbs/pose_01.webp', remoteCfg)).toEqual({
      kind: 'remote',
      url: `${DEFAULT_EXTERNAL_LIBRARY_URL}/thumbs/pose_01.webp`,
    });
    expect(validateExternalMediaRef('https://charadb-2fi.pages.dev/img/O001.jpg', remoteCfg)).toEqual({
      kind: 'remote',
      url: 'https://charadb-2fi.pages.dev/img/O001.jpg',
    });
    expect(() => validateExternalMediaRef('https://evil.example/a.png', remoteCfg)).toThrow();
    expect(() => validateExternalMediaRef('http://127.0.0.1:3001/a.png', remoteCfg)).toThrow();
    expect(() => validateExternalMediaRef('thumbs/../../etc/passwd.png', remoteCfg)).toThrow();
    expect(() => validateExternalMediaRef('data/pose-zh.json', remoteCfg)).toThrow();
  });

  it('validates model_library_* site config keys cleanly', () => {
    expect(validateSiteConfigPatch({ model_library_enabled: 'true', model_library_source_url: 'https://ai-pose-gallery.anhao.app' })).toBe(true);
    expect(validateSiteConfigPatch({ model_library_enabled: 'false', model_library_source_url: '' })).toBe(true);
    expect(() => validateSiteConfigPatch({ model_library_enabled: 'yes' })).toThrow();
    expect(() => validateSiteConfigPatch({ model_library_source_url: 'ftp://example.com' })).toThrow();
  });
});

describe('model-design dual-track local mount + SFW filtering', () => {
  let tempDir = '';
  const prevEnv = process.env.MODEL_LIBRARY_DIR;

  beforeEach(async () => {
    vi.clearAllMocks();
    invalidateExternalLibraryCache();
    mocks.siteFindMany.mockResolvedValue([{ key: 'model_library_enabled', value: 'true' }]);
    mocks.assetFindMany.mockResolvedValue([]);
    mocks.assetGroupBy.mockResolvedValue([]);

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuhui-pose-lib-'));
    await fs.mkdir(path.join(tempDir, 'data'), { recursive: true });
    await fs.writeFile(path.join(tempDir, 'data', 'pose-zh.json'), JSON.stringify([
      {
        id: 'std_P001_front',
        体系: '全身单人・标准系',
        姿势编号: 'P001',
        分类: '站姿',
        姿势名称: '自然正面站姿',
        角度: '正面',
        缩略图: 'thumbs/std_P001_front.jpg',
        原图: 'img/std_P001_front.png',
      },
      {
        id: 'sexy_P002_front',
        体系: '全身单人・性感系',
        姿势编号: 'P002',
        分类: '站姿',
        姿势名称: '性感侧身',
        角度: '正面',
        缩略图: 'thumbs/sexy_P002_front.jpg',
        原图: 'img/sexy_P002_front.png',
      },
    ]));
    await fs.writeFile(path.join(tempDir, 'data', 'costume-zh.json'), JSON.stringify([
      {
        id: 'SPR-0001',
        分类: '春季穿搭',
        服装名称: '针织开衫',
        标签: ['春季'],
        关键词: 'knit cardigan',
        缩略图: 'thumbs/costume/SPR-0001.webp',
        原图: 'img/costume/SPR-0001.webp',
      },
      {
        id: 'LNG-0001',
        分类: '内衣・睡衣',
        服装名称: '丝绸睡裙',
        标签: ['睡衣'],
        关键词: 'silk sleepwear',
        缩略图: 'thumbs/costume/LNG-0001.webp',
        原图: 'img/costume/LNG-0001.webp',
      },
    ]));
    process.env.MODEL_LIBRARY_DIR = tempDir;
  });

  afterEach(async () => {
    invalidateExternalLibraryCache();
    if (prevEnv === undefined) delete process.env.MODEL_LIBRARY_DIR;
    else process.env.MODEL_LIBRARY_DIR = prevEnv;
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('auto-detects local mount and applies SFW filtering by default while allowing full unlock', async () => {
    const sfwPoses = await queryPoseCatalog('user-1', { sfw: true, grouped: false });
    expect(sfwPoses.externalMode).toBe('local');
    expect(sfwPoses.total).toBe(1);
    expect((sfwPoses.items as Array<{ id: string; hasDepth: boolean }>)[0].id).toBe('std_P001_front');
    expect((sfwPoses.items as Array<{ id: string; hasDepth: boolean }>)[0].hasDepth).toBe(true);

    const allPoses = await queryPoseCatalog('user-1', { sfw: false, grouped: false });
    expect(allPoses.total).toBe(2);

    const sfwCostumes = await queryCostumeCatalog('user-1', { sfw: true });
    expect(sfwCostumes.total).toBe(1);
    expect(sfwCostumes.items[0].id).toBe('SPR-0001');

    const allCostumes = await queryCostumeCatalog('user-1', { sfw: false });
    expect(allCostumes.total).toBe(2);
  });
});
