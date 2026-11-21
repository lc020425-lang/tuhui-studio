import { createHash } from 'crypto';
import { BuildInfo, PERSONAL_EDITION_CAPABILITY, STABLE_VERSION, validateBuildInfo } from './buildInfo';
import { getApplicationEdition, isPersonalEdition } from '../config/applicationEdition';
import { releaseToken } from './updateCredentials';
import { outboundFetch } from './aiProviders/proxyFetch';
import { HttpError } from '../utils/httpError';

export interface ReleaseManifest extends BuildInfo { image: string }
export interface UpdateRelease {
  version: string; tag: string; name: string; notes: string; url: string; publishedAt: string | null;
  compatible: boolean; reason?: string; manifest?: ReleaseManifest;
}
export interface ReleaseCatalogue {
  state: 'unchecked' | 'ready' | 'error'; checkedAt: string | null; cached: boolean; stale: boolean;
  error?: string; latest: UpdateRelease | null; releases: UpdateRelease[];
}
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 128 * 1024;
const CACHE_MS = 20 * 60 * 1000;
const ERROR_RETRY_MS = 60_000;
const cache = new Map<string, { at: number; value: ReleaseCatalogue }>();
const pending = new Map<string, Promise<ReleaseCatalogue>>();
function cacheKey(current: BuildInfo): string {
  return `${updateRepository()}:${createHash('sha256').update(releaseToken()).digest('hex')}:${current.version}:${current.revision}:${current.schemaFingerprint}:${current.buildType}:${getApplicationEdition()}`;
}
/** Local operation status never waits for external GitHub availability. */
export function readReleaseCatalogue(current: BuildInfo): ReleaseCatalogue {
  const prior = cache.get(cacheKey(current));
  const age = prior ? Date.now() - prior.at : Infinity;
  const expired = age >= (prior?.value.state === 'error' ? ERROR_RETRY_MS : CACHE_MS);
  if (expired) void getReleaseCatalogue(current, true);
  return prior ? { ...prior.value, cached: true, stale: prior.value.stale || expired }
    : { state: 'unchecked', checkedAt: null, cached: false, stale: false, latest: null, releases: [] };
}

export function updateRepository(): string {
  const repo = process.env.UPDATE_GITHUB_REPOSITORY?.trim() || 'lc020425-lang/ai-drawing-platform';
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(repo)) {
    throw new HttpError(503, 'GitHub 仓库配置无效');
  }
  return repo;
}
export function compareVersions(a: string, b: string): number {
  if (!STABLE_VERSION.test(a) || !STABLE_VERSION.test(b)) throw new Error('Invalid stable version');
  const left = a.split('.').map(Number); const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  return 0;
}

async function boundedJson(response: globalThis.Response, maxBytes: number): Promise<unknown> {
  if (Number(response.headers.get('content-length') || 0) > maxBytes) throw new Error('GitHub response too large');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing GitHub response');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('GitHub response too large');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

/** Credentials are sent only to the fixed GitHub API origin; asset redirects lose authorization. */
async function githubJson(endpoint: string, asset = false): Promise<unknown> {
  const repository = updateRepository();
  let url = new URL(`https://api.github.com/repos/${repository}/${endpoint}`);
  const token = releaseToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    for (let hop = 0; hop < 4; hop += 1) {
      const api = url.origin === 'https://api.github.com';
      const response = await outboundFetch(url, { redirect: 'manual', signal: controller.signal,
        headers: { Accept: asset ? 'application/octet-stream' : 'application/vnd.github+json',
          'User-Agent': 'TUHUI-version-manager', ...(api ? { 'X-GitHub-Api-Version': '2022-11-28' } : {}),
          ...(api && token ? { Authorization: `Bearer ${token}` } : {}) } });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!asset || !location) throw new Error('Unexpected GitHub redirect');
        const next = new URL(location, url);
        if (next.protocol !== 'https:' || next.username || next.password || next.port
          || !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(next.hostname)) {
          throw new Error('Untrusted GitHub asset redirect');
        }
        url = next; continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        const message = response.status === 404 ? '无法读取仓库或发布：私有仓库需要只读 GitHub Token，并确认仓库名'
          : response.status === 401 ? 'GitHub Token 无效或已失效'
          : [403, 429].includes(response.status) ? 'GitHub 权限不足或请求额度已用完，请稍后重试'
          : 'GitHub 服务暂时不可用';
        throw new HttpError(502, message);
      }
      return await boundedJson(response, asset ? MAX_MANIFEST_BYTES : MAX_METADATA_BYTES);
    }
    throw new Error('Too many GitHub asset redirects');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'GitHub 检查失败：网络超时、响应过大或发布信息无效，请重试');
  } finally { clearTimeout(timer); }
}

export function validateReleaseManifest(raw: unknown, version: string, repository = updateRepository()): ReleaseManifest {
  const keys = ['format', 'version', 'revision', 'builtAt', 'schemaFingerprint', 'dataEpoch', 'buildType', 'migrations', 'image'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || keys.some(key => !Object.prototype.hasOwnProperty.call(raw, key))
    || Object.keys(raw).some(key => !keys.includes(key) && key !== 'capabilities')) throw new Error('Invalid release manifest fields');
  const build = validateBuildInfo(raw, true);
  const image = (raw as { image?: unknown }).image;
  const prefix = `ghcr.io/${repository.toLowerCase()}@sha256:`;
  if (build.version !== version || typeof image !== 'string' || !image.startsWith(prefix)
    || !/^[a-f0-9]{64}$/.test(image.slice(prefix.length))) throw new Error('Release identity mismatch');
  return { ...build, image };
}

async function describeRelease(raw: unknown, current: BuildInfo): Promise<UpdateRelease | null> {
  const r = raw as Record<string, unknown>;
  if (!r || r.draft !== false || r.prerelease !== false || typeof r.tag_name !== 'string'
    || !r.tag_name.startsWith('v') || !STABLE_VERSION.test(r.tag_name.slice(1))) return null;
  const version = r.tag_name.slice(1); const repository = updateRepository();
  const item: UpdateRelease = { version, tag: r.tag_name,
    name: typeof r.name === 'string' ? r.name.slice(0, 300) : r.tag_name,
    notes: typeof r.body === 'string' ? r.body.slice(0, 24_000) : '',
    url: `https://github.com/${repository}/releases/tag/${encodeURIComponent(r.tag_name)}`,
    publishedAt: typeof r.published_at === 'string' ? r.published_at : null,
    compatible: false };
  const assets = Array.isArray(r.assets) ? r.assets : [];
  const matches = assets.filter(a => a && a.name === 'tuhui-release.json');
  const asset = matches[0];
  if (matches.length !== 1 || !Number.isSafeInteger(asset?.id) || asset.id < 1
    || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_MANIFEST_BYTES) {
    item.reason = '缺少有效的图绘发布清单，旧 SQLite 发布不能用于当前 PostgreSQL 部署'; return item;
  }
  try { item.manifest = validateReleaseManifest(await githubJson(`releases/assets/${asset.id}`, true), version); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    item.reason = '发布清单校验失败，不能安装此版本'; return item;
  }
  if (!/^[a-f0-9]{40}$/.test(current.revision) || !current.builtAt) item.reason = '当前是未登记的源码构建；先按文档手动部署带完整提交号的基线镜像';
  else if (item.manifest.dataEpoch !== current.dataEpoch || item.manifest.schemaFingerprint !== current.schemaFingerprint) {
    item.reason = '数据库迁移结构不兼容，需要备份并手动升级；不能自动更新或回退';
  } else if (isPersonalEdition() && !item.manifest.capabilities?.includes(PERSONAL_EDITION_CAPABILITY)) {
    item.reason = '此版本不支持个人版访问限制，不能更新或回退；请选择支持个人版的版本';
  } else item.compatible = true;
  return item;
}

export async function freshRelease(version: string, current: BuildInfo): Promise<UpdateRelease> {
  if (!STABLE_VERSION.test(version)) throw new HttpError(400, '版本号必须为 X.Y.Z 正式版');
  const release = await describeRelease(await githubJson(`releases/tags/v${version}`), current);
  if (!release || release.version !== version || !release.compatible || !release.manifest) {
    throw new HttpError(409, release?.reason || '目标发布不是可安装的正式版本');
  }
  return release;
}

export async function getReleaseCatalogue(current: BuildInfo, force = false): Promise<ReleaseCatalogue> {
  const key = cacheKey(current);
  const prior = cache.get(key);
  if (!force && prior && Date.now() - prior.at < (prior.value.state === 'error' ? ERROR_RETRY_MS : CACHE_MS)) return { ...prior.value, cached: true };
  if (pending.has(key)) return pending.get(key)!;
  const request = (async (): Promise<ReleaseCatalogue> => {
    try {
      const raw = await githubJson('releases?per_page=30');
      if (!Array.isArray(raw)) throw new Error('Invalid release list');
      const candidates = raw.filter(r => r?.draft === false && r?.prerelease === false
        && typeof r.tag_name === 'string' && r.tag_name.startsWith('v') && STABLE_VERSION.test(r.tag_name.slice(1)))
        .sort((a, b) => compareVersions(b.tag_name.slice(1), a.tag_name.slice(1))).slice(0, 8);
      const releases: UpdateRelease[] = [];
      // Keep authenticated GitHub traffic bounded; catalogue refreshes share one in-flight request.
      for (let offset = 0; offset < candidates.length; offset += 3) {
        const chunk = await Promise.all(candidates.slice(offset, offset + 3).map(r => describeRelease(r, current)));
        releases.push(...chunk.filter((r): r is UpdateRelease => r !== null));
      }
      const value: ReleaseCatalogue = { state: 'ready', checkedAt: new Date().toISOString(), cached: false,
        stale: false, latest: releases[0] || null, releases };
      if (cache.size >= 4 && !cache.has(key)) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: Date.now(), value }); return value;
    } catch (error) {
      const value: ReleaseCatalogue = { state: 'error', checkedAt: prior?.value.checkedAt || null, cached: Boolean(prior), stale: Boolean(prior),
        error: error instanceof HttpError ? error.message : 'GitHub 发布信息无效，请稍后重试',
        latest: prior?.value.latest || null, releases: prior?.value.releases || [] };
      if (cache.size >= 4 && !cache.has(key)) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: Date.now(), value }); return value;
    }
  })().finally(() => pending.delete(key));
  pending.set(key, request); return request;
}
