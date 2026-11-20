import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { fetchSafeRemoteBytes } from '../../utils/safeRemoteUrl';
import { getGlobalOutboundProxyUrl, outboundFetch } from '../../services/aiProviders/proxyFetch';
import { getUploadDirectory } from '../../services/imageStorage';
import { signExternalMediaUrl } from './mediaSign';
import { countVisibleModelAssets, listModelAssets, type ModelAssetView } from './assets.service';

export const DEFAULT_EXTERNAL_LIBRARY_URL = 'https://ai-pose-gallery.anhao.app';

const KNOWN_CATALOG_IMAGE_ORIGINS = new Set([
  'https://ai-pose-gallery.anhao.app',
  'https://ai-pose-gallery.pages.dev',
  'https://ai-pose-depth-gallery.pages.dev',
  'https://ai-costume-gallery.pages.dev',
  'https://ai-costume-anime-gallery.pages.dev',
  'https://ai-portrait-gallery.pages.dev',
  'https://charadb-2fi.pages.dev',
]);

const SENSITIVE_POSE_SYSTEMS = new Set(['全身单人・性感系', '双人缠绵']);
const SENSITIVE_COSTUME_CATEGORIES = new Set(['内衣・睡衣', '性感穿搭']);
const ANGLE_ORDER = ['正面', '斜前', '侧面', '背面', '俯视', '仰视'];

const INDEX_TTL_MS = 30 * 60 * 1000;
const MAX_JSON_BYTES = 12 * 1024 * 1024;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

export type ExternalLibraryMode = 'local' | 'remote' | 'disabled';

interface RawPoseItem {
  id: string;
  体系: string;
  姿势编号: string;
  分类: string;
  姿势名称: string;
  角度: string;
  缩略图: string;
  原图: string;
  检索?: string;
}

interface RawCostumeView {
  id: string;
  label: string;
  缩略图: string;
  预览图?: string;
  原图?: string;
}

interface RawCostumeItem {
  id: string;
  source?: 'gia' | 'shisei' | 'gia-anime' | 'charadb';
  一级分类?: string;
  分类: string;
  服装名称: string;
  日文名称?: string;
  标签?: string[];
  关键词?: string;
  缩略图: string;
  预览图?: string;
  原图?: string;
  views?: RawCostumeView[];
  来源?: string;
  敏感?: boolean;
  检索?: string;
}

interface RawPortraitItem {
  id: string;
  分区: string;
  发长: string;
  发型名称: string;
  标题: string;
  宽?: number;
  高?: number;
  精选?: boolean;
  热门?: boolean;
  缩略图: string;
  原图: string;
  检索?: string;
}

export interface NormalizedPoseItem {
  id: string;
  source: 'external' | 'team';
  assetId?: string;
  ownerName?: string;
  isMine?: boolean;
  scope?: 'team' | 'private';
  system: string;
  poseNumber: string;
  category: string;
  name: string;
  angle: string;
  promptHint: string;
  isNsfw: boolean;
  hasDepth: boolean;
  thumbRef: string;
  imageRef: string;
  depthThumbRef: string;
  depthImageRef: string;
  searchText: string;
}

export interface NormalizedCostumeView {
  id: string;
  label: string;
  thumbRef: string;
  imageRef: string;
}

export interface NormalizedCostumeItem {
  id: string;
  source: 'external' | 'team';
  catalogSource: 'team' | 'gia' | 'shisei' | 'gia-anime' | 'charadb';
  assetId?: string;
  ownerName?: string;
  isMine?: boolean;
  scope?: 'team' | 'private';
  primaryCategory: '现实' | '二次元';
  category: string;
  name: string;
  tags: string[];
  promptHint: string;
  isNsfw: boolean;
  thumbRef: string;
  imageRef: string;
  views?: NormalizedCostumeView[];
  searchText: string;
}

export interface NormalizedPortraitItem {
  id: string;
  source: 'external' | 'team';
  assetId?: string;
  ownerName?: string;
  isMine?: boolean;
  scope?: 'team' | 'private';
  zone: string;
  hairLength: string;
  hairstyle: string;
  title: string;
  promptHint: string;
  featured: boolean;
  popular: boolean;
  isNsfw: boolean;
  width: number;
  height: number;
  thumbRef: string;
  imageRef: string;
  searchText: string;
}

interface ExternalCatalogCache {
  key: string;
  loadedAt: number;
  poses: NormalizedPoseItem[];
  costumes: NormalizedCostumeItem[];
  portraits: NormalizedPortraitItem[];
  error: string;
}

let catalogCache: ExternalCatalogCache | null = null;
let inflightLoad: Promise<ExternalCatalogCache> | null = null;

export function invalidateExternalLibraryCache(): void {
  catalogCache = null;
  inflightLoad = null;
}

export function resolveLocalLibraryDir(): string | null {
  const candidates = [
    process.env.MODEL_LIBRARY_DIR?.trim(),
    path.resolve(getUploadDirectory(), '..', 'pose-gallery'),
  ].filter((v): v is string => Boolean(v));

  for (const dir of candidates) {
    const resolved = path.resolve(dir);
    if (existsSync(path.join(resolved, 'data', 'pose-zh.json'))) {
      return resolved;
    }
  }
  return null;
}

export interface ExternalLibraryConfig {
  mode: ExternalLibraryMode;
  localDir: string | null;
  sourceUrl: string;
  enabled: boolean;
}

export async function getExternalLibraryConfig(): Promise<ExternalLibraryConfig> {
  const rows = await prisma.siteConfig.findMany({
    where: { key: { in: ['model_library_enabled', 'model_library_source_url'] } },
    select: { key: true, value: true },
  });
  const map = new Map(rows.map(r => [r.key, r.value]));
  const enabled = map.get('model_library_enabled') !== 'false';
  const configuredUrl = (map.get('model_library_source_url') || '').trim().replace(/\/+$/, '');
  const sourceUrl = configuredUrl || DEFAULT_EXTERNAL_LIBRARY_URL;

  if (!enabled) {
    return { mode: 'disabled', localDir: null, sourceUrl, enabled: false };
  }
  const localDir = resolveLocalLibraryDir();
  if (localDir) {
    return { mode: 'local', localDir, sourceUrl, enabled: true };
  }
  return { mode: 'remote', localDir: null, sourceUrl, enabled: true };
}

function toDepthThumbRef(raw: string): string {
  if (!raw || /^https?:\/\//i.test(raw)) return '';
  const clean = raw.replace(/^\/+/, '');
  if (clean.startsWith('thumbs/depth/')) return clean;
  if (clean.startsWith('thumbs/')) {
    return `thumbs/depth/${clean.slice('thumbs/'.length).replace(/\.(jpe?g|png)$/i, '.webp')}`;
  }
  return '';
}

function toDepthImageRef(raw: string): string {
  if (!raw || /^https?:\/\//i.test(raw)) return '';
  const clean = raw.replace(/^\/+/, '');
  if (clean.startsWith('img/depth/')) return clean;
  if (clean.startsWith('img/')) {
    return `img/depth/${clean.slice('img/'.length).replace(/\.(png|jpe?g)$/i, '.webp')}`;
  }
  return '';
}

function cleanRef(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return trimmed.replace(/^\/+/, '');
}

async function readJsonFromSource<T>(cfg: ExternalLibraryConfig, filename: string): Promise<T | null> {
  const relPath = `data/${filename}`;
  if (cfg.mode === 'local' && cfg.localDir) {
    const full = path.resolve(cfg.localDir, relPath);
    if (!full.startsWith(path.resolve(cfg.localDir) + path.sep) || !existsSync(full)) return null;
    const raw = await fs.readFile(full, 'utf8');
    return JSON.parse(raw) as T;
  }
  if (cfg.mode === 'remote') {
    const targetUrl = `${cfg.sourceUrl}/${relPath}`;
    const proxyEnabled = Boolean(getGlobalOutboundProxyUrl());
    const { response, bytes } = await fetchSafeRemoteBytes(targetUrl, {
      fetcher: outboundFetch,
      maxBytes: MAX_JSON_BYTES,
      skipDnsLookup: proxyEnabled,
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'application/json', 'User-Agent': 'tuhui-model-design/1.0' },
    });
    if (!response.ok) return null;
    return JSON.parse(bytes.toString('utf8')) as T;
  }
  return null;
}

function normalizeExternalPoses(items: RawPoseItem[]): NormalizedPoseItem[] {
  return items
    .filter(item => item && typeof item.id === 'string' && typeof item.原图 === 'string')
    .map(item => {
      const thumbRef = cleanRef(item.缩略图);
      const imageRef = cleanRef(item.原图 || item.缩略图);
      const depthThumbRef = toDepthThumbRef(thumbRef);
      const depthImageRef = toDepthImageRef(imageRef);
      return {
        id: item.id,
        source: 'external' as const,
        system: item.体系 || '全身单人・标准系',
        poseNumber: item.姿势编号 || '',
        category: item.分类 || '其他',
        name: item.姿势名称 || item.id,
        angle: item.角度 || '正面',
        promptHint: `${item.姿势名称 || ''}（${item.角度 || '正面'}）`.trim(),
        isNsfw: SENSITIVE_POSE_SYSTEMS.has(item.体系 || ''),
        hasDepth: Boolean(depthImageRef),
        thumbRef,
        imageRef,
        depthThumbRef,
        depthImageRef,
        searchText: (item.检索 || `${item.id} ${item.体系} ${item.分类} ${item.姿势名称} ${item.角度}`).toLowerCase(),
      };
    });
}

function normalizeExternalCostumes(
  items: RawCostumeItem[],
  defaultCatalogSource: 'gia' | 'shisei' | 'gia-anime' | 'charadb',
  defaultPrimary: '现实' | '二次元',
): NormalizedCostumeItem[] {
  return items
    .filter(item => item && typeof item.id === 'string')
    .map(item => {
      const catalogSource = (item.source || defaultCatalogSource) as 'gia' | 'shisei' | 'gia-anime' | 'charadb';
      const primaryCategory: '现实' | '二次元' = item.一级分类 === '二次元' || defaultPrimary === '二次元' ? '二次元' : '现实';
      const views = Array.isArray(item.views) && item.views.length > 0
        ? item.views.map(v => ({
          id: v.id,
          label: v.label,
          thumbRef: cleanRef(v.缩略图),
          imageRef: cleanRef(v.预览图 || v.原图 || v.缩略图),
        }))
        : undefined;
      const thumbRef = cleanRef(item.缩略图 || views?.[0]?.thumbRef);
      const imageRef = cleanRef(item.预览图 || item.原图 || item.缩略图 || views?.[0]?.imageRef);
      const tags = Array.isArray(item.标签) ? item.标签.filter((t): t is string => typeof t === 'string') : [];
      const isNsfw = Boolean(item.敏感) || SENSITIVE_COSTUME_CATEGORIES.has(item.分类 || '');
      return {
        id: item.id,
        source: 'external' as const,
        catalogSource,
        primaryCategory,
        category: item.分类 || '其他',
        name: item.服装名称 || item.id,
        tags,
        promptHint: (item.关键词 || item.服装名称 || '').trim(),
        isNsfw,
        thumbRef,
        imageRef,
        ...(views ? { views } : {}),
        searchText: (item.检索 || `${item.id} ${item.分类} ${item.服装名称} ${tags.join(' ')} ${item.关键词 || ''}`).toLowerCase(),
      };
    })
    .filter(item => Boolean(item.thumbRef || item.imageRef));
}

function normalizeExternalPortraits(items: RawPortraitItem[]): NormalizedPortraitItem[] {
  return items
    .filter(item => item && typeof item.id === 'string' && typeof item.原图 === 'string')
    .map(item => {
      const thumbRef = cleanRef(item.缩略图 || item.原图);
      const imageRef = cleanRef(item.原图 || item.缩略图);
      return {
        id: item.id,
        source: 'external' as const,
        zone: item.分区 || '正脸参考',
        hairLength: item.发长 || '中发',
        hairstyle: item.发型名称 || '标准款',
        title: item.标题 || `${item.发长 || ''}・${item.发型名称 || item.id}`,
        promptHint: `${item.发长 || ''}${item.发型名称 ? `，${item.发型名称}` : ''}${item.分区 ? `，${item.分区}` : ''}`.trim(),
        featured: Boolean(item.精选),
        popular: Boolean(item.热门),
        isNsfw: false,
        width: Number(item.宽) || 0,
        height: Number(item.高) || 0,
        thumbRef,
        imageRef,
        searchText: (item.检索 || `${item.id} ${item.分区} ${item.发长} ${item.发型名称} ${item.标题}`).toLowerCase(),
      };
    });
}

async function loadExternalCatalog(cfg: ExternalLibraryConfig): Promise<ExternalCatalogCache> {
  const key = `${cfg.mode}:${cfg.localDir || cfg.sourceUrl}`;
  if (catalogCache && catalogCache.key === key && Date.now() - catalogCache.loadedAt < INDEX_TTL_MS) {
    return catalogCache;
  }
  if (cfg.mode === 'disabled') {
    return { key, loadedAt: Date.now(), poses: [], costumes: [], portraits: [], error: '' };
  }
  if (inflightLoad) return inflightLoad;

  inflightLoad = (async () => {
    try {
      const [posesRaw, costumeGia, costumeShisei, costumeGiaAnime, costumeAnime, portraitsRaw] = await Promise.all([
        readJsonFromSource<RawPoseItem[]>(cfg, 'pose-zh.json').catch(() => null),
        readJsonFromSource<RawCostumeItem[]>(cfg, 'costume-zh.json').catch(() => null),
        readJsonFromSource<RawCostumeItem[]>(cfg, 'costume-shisei-zh.json').catch(() => null),
        readJsonFromSource<RawCostumeItem[]>(cfg, 'costume-gia-anime-zh.json').catch(() => null),
        readJsonFromSource<RawCostumeItem[]>(cfg, 'costume-anime-zh.json').catch(() => null),
        readJsonFromSource<RawPortraitItem[]>(cfg, 'portrait-zh.json').catch(() => null),
      ]);

      const poses = Array.isArray(posesRaw) ? normalizeExternalPoses(posesRaw) : [];
      const costumes = [
        ...(Array.isArray(costumeGia) ? normalizeExternalCostumes(costumeGia, 'gia', '现实') : []),
        ...(Array.isArray(costumeShisei) ? normalizeExternalCostumes(costumeShisei, 'shisei', '现实') : []),
        ...(Array.isArray(costumeGiaAnime) ? normalizeExternalCostumes(costumeGiaAnime, 'gia-anime', '二次元') : []),
        ...(Array.isArray(costumeAnime) ? normalizeExternalCostumes(costumeAnime, 'charadb', '二次元') : []),
      ];
      const portraits = Array.isArray(portraitsRaw) ? normalizeExternalPortraits(portraitsRaw) : [];

      const loaded: ExternalCatalogCache = {
        key,
        loadedAt: Date.now(),
        poses,
        costumes,
        portraits,
        error: (!poses.length && !costumes.length && !portraits.length)
          ? '未能读取外部参考图库索引，请检查网络/代理或改用本地挂载目录'
          : '',
      };
      // Only cache non-empty results for full TTL; retry faster on transient load failure.
      if (!loaded.error) {
        catalogCache = loaded;
      }
      return loaded;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`Failed to load external model design library: ${message}`);
      return {
        key,
        loadedAt: Date.now(),
        poses: [],
        costumes: [],
        portraits: [],
        error: '外部参考图库暂时不可达，可直接使用团队自有素材库或在后台配置镜像源',
      };
    } finally {
      inflightLoad = null;
    }
  })();

  return inflightLoad;
}

export function validateExternalMediaRef(ref: string, cfg: ExternalLibraryConfig): { kind: 'local'; filePath: string } | { kind: 'remote'; url: string } {
  const trimmed = (ref || '').trim();
  if (!trimmed || trimmed.length > 512) {
    throw new HttpError(400, '无效的参考图路径');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try { parsed = new URL(trimmed); } catch { throw new HttpError(400, '无效的参考图地址'); }
    const allowedOrigins = new Set(KNOWN_CATALOG_IMAGE_ORIGINS);
    try { allowedOrigins.add(new URL(cfg.sourceUrl).origin); } catch { /* ignore */ }
    if (!allowedOrigins.has(parsed.origin)) {
      throw new HttpError(403, '该远程地址不在受信任的参考图库域名白名单内');
    }
    if (!/\.(webp|png|jpe?g)$/i.test(parsed.pathname)) {
      throw new HttpError(400, '仅支持图片资源');
    }
    return { kind: 'remote', url: parsed.toString() };
  }

  const normalized = trimmed.replace(/^\/+/, '');
  if (!/^(?:thumbs|img)\/[a-zA-Z0-9._/-]+\.(?:webp|png|jpe?g)$/i.test(normalized) || normalized.includes('..')) {
    throw new HttpError(400, '非法的参考图相对路径');
  }
  if (cfg.mode === 'local' && cfg.localDir) {
    const resolvedRoot = path.resolve(cfg.localDir);
    const full = path.resolve(resolvedRoot, normalized);
    if (!full.startsWith(resolvedRoot + path.sep)) {
      throw new HttpError(400, '非法的参考图路径');
    }
    return { kind: 'local', filePath: full };
  }
  if (cfg.mode === 'disabled') {
    throw new HttpError(404, '外部参考图库已关闭');
  }
  return { kind: 'remote', url: `${cfg.sourceUrl}/${normalized}` };
}

export async function fetchExternalMediaBytes(ref: string): Promise<{ bytes: Buffer; mimeType: string }> {
  const cfg = await getExternalLibraryConfig();
  const target = validateExternalMediaRef(ref, cfg);
  const ext = path.extname(target.kind === 'local' ? target.filePath : new URL(target.url).pathname).toLowerCase();
  const fallbackMime = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/webp';

  if (target.kind === 'local') {
    try {
      const bytes = await fs.readFile(target.filePath);
      return { bytes, mimeType: fallbackMime };
    } catch {
      throw new HttpError(404, '本地参考图不存在');
    }
  }

  const proxyEnabled = Boolean(getGlobalOutboundProxyUrl());
  const { response, bytes } = await fetchSafeRemoteBytes(target.url, {
    fetcher: outboundFetch,
    maxBytes: MAX_IMAGE_BYTES,
    skipDnsLookup: proxyEnabled,
    signal: AbortSignal.timeout(20_000),
    headers: { Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8', 'User-Agent': 'tuhui-model-design/1.0' },
  });
  if (!response.ok || !bytes.length) {
    throw new HttpError(404, '参考图加载失败');
  }
  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim() || fallbackMime;
  if (!contentType.startsWith('image/')) {
    throw new HttpError(400, '上游返回非图片内容');
  }
  return { bytes, mimeType: contentType };
}

function assetToPose(asset: ModelAssetView): NormalizedPoseItem {
  return {
    id: `team:${asset.id}`,
    source: 'team',
    assetId: asset.id,
    ownerName: asset.ownerName,
    isMine: asset.isMine,
    scope: asset.scope,
    system: asset.subCategory || '团队自有',
    poseNumber: '',
    category: asset.category || '自有姿势',
    name: asset.name,
    angle: '自定义',
    promptHint: asset.promptHint || asset.name,
    isNsfw: asset.isNsfw,
    hasDepth: asset.hasDepth,
    thumbRef: asset.thumbUrl,
    imageRef: asset.imageUrl,
    depthThumbRef: asset.depthUrl,
    depthImageRef: asset.depthUrl,
    searchText: `${asset.name} ${asset.category} ${asset.subCategory} ${asset.tags.join(' ')} ${asset.promptHint}`.toLowerCase(),
  };
}

function assetToCostume(asset: ModelAssetView): NormalizedCostumeItem {
  return {
    id: `team:${asset.id}`,
    source: 'team',
    catalogSource: 'team',
    assetId: asset.id,
    ownerName: asset.ownerName,
    isMine: asset.isMine,
    scope: asset.scope,
    primaryCategory: asset.subCategory === '二次元' ? '二次元' : '现实',
    category: asset.category || '自有服装',
    name: asset.name,
    tags: asset.tags,
    promptHint: asset.promptHint || asset.name,
    isNsfw: asset.isNsfw,
    thumbRef: asset.thumbUrl,
    imageRef: asset.imageUrl,
    searchText: `${asset.name} ${asset.category} ${asset.subCategory} ${asset.tags.join(' ')} ${asset.promptHint}`.toLowerCase(),
  };
}

function assetToPortrait(asset: ModelAssetView): NormalizedPortraitItem {
  return {
    id: `team:${asset.id}`,
    source: 'team',
    assetId: asset.id,
    ownerName: asset.ownerName,
    isMine: asset.isMine,
    scope: asset.scope,
    zone: asset.category || '正脸参考',
    hairLength: asset.subCategory || '自有模特',
    hairstyle: asset.tags[0] || asset.name,
    title: asset.name,
    promptHint: asset.promptHint || asset.name,
    featured: true,
    popular: false,
    isNsfw: asset.isNsfw,
    width: asset.width,
    height: asset.height,
    thumbRef: asset.thumbUrl,
    imageRef: asset.imageUrl,
    searchText: `${asset.name} ${asset.category} ${asset.subCategory} ${asset.tags.join(' ')} ${asset.promptHint}`.toLowerCase(),
  };
}

function resolveSignedUrl(source: 'external' | 'team', ref: string): string {
  if (!ref) return '';
  return source === 'external' ? signExternalMediaUrl(ref) : ref;
}

function matchesQuery(searchText: string, q: string): boolean {
  if (!q) return true;
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.every(term => searchText.includes(term));
}

export async function getModelDesignStatus(userId: string) {
  const [cfg, teamCounts] = await Promise.all([
    getExternalLibraryConfig(),
    countVisibleModelAssets(userId),
  ]);
  const external = await loadExternalCatalog(cfg);
  return {
    external: {
      mode: cfg.mode,
      enabled: cfg.enabled,
      sourceUrl: cfg.mode === 'remote' ? cfg.sourceUrl : '',
      localMounted: cfg.mode === 'local',
      error: external.error,
      counts: {
        poses: external.poses.length,
        costumes: external.costumes.length,
        portraits: external.portraits.length,
      },
    },
    team: {
      counts: teamCounts,
    },
  };
}

export interface CatalogQueryParams {
  source?: 'all' | 'team' | 'external';
  q?: string;
  category?: string;
  subCategory?: string;
  catalogSource?: string;
  primaryCategory?: string;
  angle?: string;
  tag?: string;
  featured?: boolean;
  popular?: boolean;
  sfw?: boolean;
  grouped?: boolean;
  page?: number;
  pageSize?: number;
}

function paginate<T>(items: T[], page = 1, pageSize = 36) {
  const safePageSize = Math.min(Math.max(pageSize, 12), 120);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const safePage = Math.min(Math.max(page, 1), totalPages);
  const start = (safePage - 1) * safePageSize;
  return {
    items: items.slice(start, start + safePageSize),
    page: safePage,
    pageSize: safePageSize,
    total,
    totalPages,
  };
}

function countSortedFacets(values: string[], limit = 60): Array<{ value: string; count: number }> {
  const map = new Map<string, number>();
  for (const value of values) {
    if (!value) continue;
    map.set(value, (map.get(value) || 0) + 1);
  }
  return [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh-CN'))
    .slice(0, limit);
}

export async function queryPoseCatalog(userId: string, params: CatalogQueryParams) {
  const sfw = params.sfw !== false;
  const sourceFilter = params.source || 'all';
  const [cfg, teamAssets] = await Promise.all([
    getExternalLibraryConfig(),
    sourceFilter === 'external' ? Promise.resolve([]) : listModelAssets(userId, { kind: 'pose', sfw }),
  ]);
  const external = sourceFilter === 'team' ? null : await loadExternalCatalog(cfg);

  const allItems: NormalizedPoseItem[] = [
    ...teamAssets.map(assetToPose),
    ...(external?.poses || []),
  ].filter(item => (!sfw || !item.isNsfw));

  const facets = {
    systems: countSortedFacets(allItems.map(i => i.system)),
    categories: countSortedFacets(allItems.map(i => i.category)),
    angles: countSortedFacets(allItems.map(i => i.angle)),
  };

  const q = (params.q || '').trim();
  const filtered = allItems.filter(item => {
    if (params.subCategory && item.system !== params.subCategory) return false;
    if (params.category && item.category !== params.category) return false;
    if (params.angle && item.angle !== params.angle) return false;
    return matchesQuery(item.searchText, q);
  });

  const toClientPose = (item: NormalizedPoseItem) => ({
    id: item.id,
    source: item.source,
    assetId: item.assetId,
    ownerName: item.ownerName,
    isMine: item.isMine,
    scope: item.scope,
    system: item.system,
    poseNumber: item.poseNumber,
    category: item.category,
    name: item.name,
    angle: item.angle,
    promptHint: item.promptHint,
    isNsfw: item.isNsfw,
    hasDepth: item.hasDepth,
    thumbUrl: resolveSignedUrl(item.source, item.thumbRef),
    imageUrl: resolveSignedUrl(item.source, item.imageRef),
    depthThumbUrl: item.depthThumbRef ? resolveSignedUrl(item.source, item.depthThumbRef) : '',
    depthImageUrl: item.depthImageRef ? resolveSignedUrl(item.source, item.depthImageRef) : '',
    rawImageRef: item.source === 'external' ? item.imageRef : '',
    rawDepthRef: item.source === 'external' ? item.depthImageRef : '',
  });

  if (params.grouped !== false) {
    const groupMap = new Map<string, NormalizedPoseItem[]>();
    for (const item of filtered) {
      const key = item.source === 'team' ? item.id : `${item.system}::${item.poseNumber || item.name}`;
      const list = groupMap.get(key) || [];
      list.push(item);
      groupMap.set(key, list);
    }
    const groups = [...groupMap.entries()].map(([key, list]) => {
      list.sort((a, b) => {
        const ia = ANGLE_ORDER.indexOf(a.angle);
        const ib = ANGLE_ORDER.indexOf(b.angle);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });
      const lead = list[0];
      return {
        key,
        source: lead.source,
        system: lead.system,
        poseNumber: lead.poseNumber,
        category: lead.category,
        name: lead.name,
        isNsfw: lead.isNsfw,
        variants: list.map(toClientPose),
      };
    });
    const paged = paginate(groups, params.page, params.pageSize);
    return {
      ...paged,
      grouped: true,
      facets,
      externalMode: cfg.mode,
      externalError: external?.error || '',
    };
  }

  const paged = paginate(filtered, params.page, params.pageSize);
  return {
    ...paged,
    items: paged.items.map(toClientPose),
    grouped: false,
    facets,
    externalMode: cfg.mode,
    externalError: external?.error || '',
  };
}

export async function queryCostumeCatalog(userId: string, params: CatalogQueryParams) {
  const sfw = params.sfw !== false;
  const sourceFilter = params.source || 'all';
  const [cfg, teamAssets] = await Promise.all([
    getExternalLibraryConfig(),
    sourceFilter === 'external' ? Promise.resolve([]) : listModelAssets(userId, { kind: 'costume', sfw }),
  ]);
  const external = sourceFilter === 'team' ? null : await loadExternalCatalog(cfg);

  const allItems: NormalizedCostumeItem[] = [
    ...teamAssets.map(assetToCostume),
    ...(external?.costumes || []),
  ].filter(item => (!sfw || !item.isNsfw));

  const primaryFiltered = params.primaryCategory
    ? allItems.filter(i => i.primaryCategory === params.primaryCategory)
    : allItems;
  const sourceScoped = params.catalogSource
    ? primaryFiltered.filter(i => i.catalogSource === params.catalogSource)
    : primaryFiltered;

  const facets = {
    primaryCategories: countSortedFacets(allItems.map(i => i.primaryCategory)),
    catalogSources: countSortedFacets(allItems.map(i => i.catalogSource)),
    categories: countSortedFacets(sourceScoped.map(i => i.category)),
    tags: countSortedFacets(sourceScoped.flatMap(i => i.tags), 36),
  };

  const q = (params.q || '').trim();
  const filtered = sourceScoped.filter(item => {
    if (params.category && item.category !== params.category) return false;
    if (params.tag && !item.tags.includes(params.tag)) return false;
    return matchesQuery(item.searchText, q);
  });

  const paged = paginate(filtered, params.page, params.pageSize);
  return {
    ...paged,
    items: paged.items.map(item => ({
      id: item.id,
      source: item.source,
      catalogSource: item.catalogSource,
      assetId: item.assetId,
      ownerName: item.ownerName,
      isMine: item.isMine,
      scope: item.scope,
      primaryCategory: item.primaryCategory,
      category: item.category,
      name: item.name,
      tags: item.tags,
      promptHint: item.promptHint,
      isNsfw: item.isNsfw,
      thumbUrl: resolveSignedUrl(item.source, item.thumbRef),
      imageUrl: resolveSignedUrl(item.source, item.imageRef),
      rawImageRef: item.source === 'external' ? item.imageRef : '',
      ...(item.views ? {
        views: item.views.map(v => ({
          id: v.id,
          label: v.label,
          thumbUrl: resolveSignedUrl(item.source, v.thumbRef),
          imageUrl: resolveSignedUrl(item.source, v.imageRef),
          rawImageRef: item.source === 'external' ? v.imageRef : '',
        })),
      } : {}),
    })),
    facets,
    externalMode: cfg.mode,
    externalError: external?.error || '',
  };
}

export async function queryPortraitCatalog(userId: string, params: CatalogQueryParams) {
  const sfw = params.sfw !== false;
  const sourceFilter = params.source || 'all';
  const [cfg, teamAssets] = await Promise.all([
    getExternalLibraryConfig(),
    sourceFilter === 'external' ? Promise.resolve([]) : listModelAssets(userId, { kind: 'portrait', sfw }),
  ]);
  const external = sourceFilter === 'team' ? null : await loadExternalCatalog(cfg);

  const allItems: NormalizedPortraitItem[] = [
    ...teamAssets.map(assetToPortrait),
    ...(external?.portraits || []),
  ].filter(item => (!sfw || !item.isNsfw));

  const facets = {
    zones: countSortedFacets(allItems.map(i => i.zone)),
    hairLengths: countSortedFacets(allItems.map(i => i.hairLength)),
    hairstyles: countSortedFacets(allItems.map(i => i.hairstyle), 60),
  };

  const q = (params.q || '').trim();
  const filtered = allItems.filter(item => {
    if (params.category && item.zone !== params.category) return false;
    if (params.subCategory && item.hairLength !== params.subCategory) return false;
    if (params.tag && item.hairstyle !== params.tag) return false;
    if (params.featured && !item.featured) return false;
    if (params.popular && !item.popular) return false;
    return matchesQuery(item.searchText, q);
  });

  const paged = paginate(filtered, params.page, params.pageSize);
  return {
    ...paged,
    items: paged.items.map(item => ({
      id: item.id,
      source: item.source,
      assetId: item.assetId,
      ownerName: item.ownerName,
      isMine: item.isMine,
      scope: item.scope,
      zone: item.zone,
      hairLength: item.hairLength,
      hairstyle: item.hairstyle,
      title: item.title,
      promptHint: item.promptHint,
      featured: item.featured,
      popular: item.popular,
      isNsfw: item.isNsfw,
      width: item.width,
      height: item.height,
      thumbUrl: resolveSignedUrl(item.source, item.thumbRef),
      imageUrl: resolveSignedUrl(item.source, item.imageRef),
      rawImageRef: item.source === 'external' ? item.imageRef : '',
    })),
    facets,
    externalMode: cfg.mode,
    externalError: external?.error || '',
  };
}
