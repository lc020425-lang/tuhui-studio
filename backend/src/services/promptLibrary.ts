import { fetch as undiciFetch } from 'undici';
import { randomUUID } from 'crypto';
import { prisma } from '../utils/prisma';
import { outboundFetch } from './aiProviders/proxyFetch';
import { BUILTIN_PROMPT_LIBRARY_ITEMS } from './builtinPromptCatalog';

const SOURCE_CACHE_TTL_MS = 60 * 60 * 1000;
const SOURCE_ERROR_RETRY_TTL_MS = 60 * 1000;
const SOURCE_FETCH_TIMEOUT_MS = 20_000;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const GITHUB_FETCH_HOSTS = new Set([
  'github.com',
  'githubusercontent.com',
  'raw.githubusercontent.com',
  'gist.githubusercontent.com',
  'objects.githubusercontent.com',
]);

export interface PromptLibrarySource {
  id: string;
  name: string;
  url: string;
  homepage: string;
  enabled?: boolean;
  custom?: boolean;
}

export interface PromptLibrarySourceConfig extends PromptLibrarySource {
  enabled: boolean;
}

export interface PromptLibraryItem {
  id: string;
  sourceId: string;
  category: string;
  title: string;
  prompt: string;
  description: string;
  coverUrl: string;
  referenceImageUrls: string[];
  tags: string[];
  author: string;
  sourceUrl: string;
  createdAt: string;
  imageMode?: string;
  imageModel?: string;
  imageSize?: string;
  imageCount?: number;
}

export interface PromptLibrarySourceStatus {
  id: string;
  name: string;
  homepage: string;
  count: number;
  lastSuccessAt: string;
  lastError: string;
  stale: boolean;
  syncStatus?: 'synced' | 'cached' | 'failed' | 'builtin';
}

export interface PromptLibrarySearchOptions {
  keyword?: string;
  sourceId?: string;
  tags?: string[];
  page?: number;
  pageSize?: number;
  forceRefresh?: boolean;
}

export interface PromptLibrarySearchResult {
  items: PromptLibraryItem[];
  total: number;
  page: number;
  pageSize: number;
  tags: string[];
  sources: PromptLibrarySourceStatus[];
  partial: boolean;
}

export interface PromptLibraryFetchProxyConfig {
  enabled: boolean;
  prefix: string;
}

interface SourceCacheRecord {
  items: PromptLibraryItem[];
  fetchedAt: number;
  lastSuccessAt: string;
  lastError: string;
}

type Fetcher = typeof undiciFetch;

const PROMPT_SOURCE_BASE = 'https://raw.githubusercontent.com/yukkcat/image-prompts/main/dist/sources';
export const PROMPT_LIBRARY_CONFIG_KEY = 'prompt_library_sources';
export const PROMPT_LIBRARY_FETCH_PROXY_KEY = 'prompt_library_fetch_proxy';
export const DEFAULT_PROMPT_LIBRARY_FETCH_PROXY_PREFIX = 'https://ghfast.top/';

function sourceConfig(source: PromptLibrarySource): PromptLibrarySourceConfig {
  return {
    ...source,
    enabled: source.enabled !== false,
    custom: source.custom === true,
  };
}

export function defaultPromptLibrarySources(): PromptLibrarySourceConfig[] {
  return DEFAULT_PROMPT_LIBRARY_SOURCES.map(sourceConfig);
}

export function defaultPromptLibraryFetchProxy(): PromptLibraryFetchProxyConfig {
  return {
    enabled: false,
    prefix: DEFAULT_PROMPT_LIBRARY_FETCH_PROXY_PREFIX,
  };
}

function isGitHubFetchHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return GITHUB_FETCH_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
}

export function normalizePromptLibraryFetchProxy(value: unknown): PromptLibraryFetchProxyConfig {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const fallback = defaultPromptLibraryFetchProxy();
  let prefix = fallback.prefix;
  if (typeof record.prefix === 'string' && record.prefix.trim()) {
    const candidate = record.prefix.trim().slice(0, 300);
    try {
      const url = new URL(candidate);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        prefix = candidate.endsWith('/') ? candidate : `${candidate}/`;
      }
    } catch {
      prefix = fallback.prefix;
    }
  }
  return {
    enabled: record.enabled === true,
    prefix,
  };
}

export function applyPromptLibraryFetchProxy(
  sourceUrl: string,
  proxy: PromptLibraryFetchProxyConfig,
): string {
  if (!proxy.enabled) return sourceUrl;
  const prefix = proxy.prefix.endsWith('/') ? proxy.prefix : `${proxy.prefix}/`;
  if (!prefix || sourceUrl.startsWith(prefix)) return sourceUrl;
  try {
    const url = new URL(sourceUrl);
    if (!isGitHubFetchHost(url.hostname)) return sourceUrl;
  } catch {
    return sourceUrl;
  }
  return `${prefix}${sourceUrl}`;
}

function validHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizePromptLibrarySources(value: unknown): PromptLibrarySourceConfig[] {
  if (!Array.isArray(value)) return defaultPromptLibrarySources();
  const seen = new Set<string>();
  const sources: PromptLibrarySourceConfig[] = [];
  for (const item of value) {
    const record = item && typeof item === 'object' && !Array.isArray(item)
      ? item as Record<string, unknown>
      : {};
    const name = typeof record.name === 'string' ? record.name.trim().slice(0, 100) : '';
    const url = typeof record.url === 'string' ? record.url.trim() : '';
    const homepage = typeof record.homepage === 'string' ? record.homepage.trim() : '';
    if (!name || !validHttpUrl(url) || (homepage && !validHttpUrl(homepage))) continue;
    const idValue = typeof record.id === 'string' ? record.id.trim().toLowerCase() : '';
    const id = /^[a-z0-9][a-z0-9_-]{1,63}$/.test(idValue) ? idValue : `custom-${randomUUID()}`;
    if (seen.has(id)) continue;
    seen.add(id);
    sources.push({
      id,
      name,
      url,
      homepage: homepage || url,
      enabled: record.enabled !== false,
      custom: record.custom === true || id.startsWith('custom-'),
    });
  }
  return sources;
}

function builtInSource(id: string, name: string, homepage: string): PromptLibrarySource {
  return {
    id,
    name,
    url: `${PROMPT_SOURCE_BASE}/${id}.json`,
    homepage,
  };
}

export const DEFAULT_PROMPT_LIBRARY_SOURCES = Object.freeze([
  builtInSource('banana-prompt-quicker', 'Banana Prompt Quicker', 'https://glidea.github.io/banana-prompt-quicker/'),
  builtInSource('davidwu-gpt-image2-prompts', 'DavidWu GPT Image 2', 'https://github.com/davidwuw0811-boop/awesome-gpt-image2-prompts'),
  builtInSource('awesome-gpt-image', 'Awesome GPT Image', 'https://github.com/ZeroLu/awesome-gpt-image'),
  builtInSource('awesome-gpt4o-image-prompts', 'Awesome GPT-4o', 'https://github.com/ImgEdify/Awesome-GPT4o-Image-Prompts'),
  builtInSource('youmind-gpt-image-2', 'YouMind GPT Image 2', 'https://github.com/YouMind-OpenLab/awesome-gpt-image-2'),
  builtInSource('youmind-nano-banana-pro', 'YouMind Nano Banana Pro', 'https://github.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts'),
] satisfies PromptLibrarySource[]);

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

export function cleanPromptDisplayText(value: unknown): string {
  const raw = stringValue(value);
  if (!raw) return '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function optionalString(value: unknown): string | undefined {
  const normalized = stringValue(value).trim();
  return normalized || undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(stringValue).map(item => item.trim()).filter(Boolean)
    : [];
}

function optionalPositiveNumber(value: unknown): number | undefined {
  const normalized = Number(value);
  return Number.isFinite(normalized) && normalized > 0 ? normalized : undefined;
}

function safeHttpUrl(baseUrl: string, value: unknown): string {
  const candidate = stringValue(value).trim();
  if (!candidate) return '';
  try {
    const url = new URL(candidate, baseUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
}

export function normalizePromptSource(
  data: unknown,
  source: PromptLibrarySource,
): PromptLibraryItem[] {
  if (!Array.isArray(data)) {
    throw new Error(`${source.name} returned an invalid prompt list`);
  }

  const seen = new Set<string>();
  const items: PromptLibraryItem[] = [];
  data.forEach((value, index) => {
    const record = recordValue(value);
    const title = cleanPromptDisplayText(record.title);
    const prompt = stringValue(record.prompt).trim();
    if (!title || !prompt) return;

    const id = stringValue(record.id).trim()
      || `${source.id}-${String(index + 1).padStart(4, '0')}`;
    if (seen.has(id)) return;
    seen.add(id);

    const referenceImageUrls = stringArray(record.referenceImageUrls ?? record.reference_image_urls)
      .map(value => safeHttpUrl(source.url, value))
      .filter(Boolean);
    const coverUrl = safeHttpUrl(source.url, record.coverUrl ?? record.preview)
      || referenceImageUrls[0]
      || '';

    items.push({
      id,
      sourceId: source.id,
      category: cleanPromptDisplayText(record.category) || source.name,
      title,
      prompt,
      description: cleanPromptDisplayText(record.description),
      coverUrl,
      referenceImageUrls,
      tags: stringArray(record.tags).slice(0, 30),
      author: cleanPromptDisplayText(record.author),
      sourceUrl: safeHttpUrl(source.url, record.sourceUrl ?? record.link) || source.homepage,
      createdAt: stringValue(record.createdAt).trim(),
      imageMode: optionalString(record.imageMode ?? record.mode),
      imageModel: optionalString(record.imageModel ?? record.model),
      imageSize: optionalString(record.imageSize ?? record.image_size),
      imageCount: optionalPositiveNumber(record.imageCount ?? record.image_count),
    });
  });
  return items;
}

export class PromptLibraryService {
  private readonly cache = new Map<string, SourceCacheRecord>();
  private readonly activeRefreshes = new Map<string, Promise<SourceCacheRecord>>();

  private sources: readonly PromptLibrarySourceConfig[];
  private fetchProxy: PromptLibraryFetchProxyConfig;

  constructor(
    sources: readonly PromptLibrarySource[] = DEFAULT_PROMPT_LIBRARY_SOURCES,
    private readonly fetcher: Fetcher = ((input, init) => outboundFetch(String(input), init as RequestInit)) as Fetcher,
    private readonly now: () => number = Date.now,
  ) {
    this.sources = sources.map(sourceConfig);
    this.fetchProxy = defaultPromptLibraryFetchProxy();
  }

  getSources(): PromptLibrarySourceConfig[] {
    return this.sources.map(source => ({ ...source }));
  }

  getFetchProxy(): PromptLibraryFetchProxyConfig {
    return { ...this.fetchProxy };
  }

  setSources(sources: PromptLibrarySourceConfig[]): void {
    this.sources = sources.map(sourceConfig);
    this.clearCache();
  }

  setFetchProxy(proxy: PromptLibraryFetchProxyConfig): void {
    this.fetchProxy = normalizePromptLibraryFetchProxy(proxy);
    this.clearCache();
  }

  async loadConfiguredSources(): Promise<PromptLibrarySourceConfig[]> {
    const [stored, proxyStored] = await Promise.all([
      prisma.siteConfig.findUnique({ where: { key: PROMPT_LIBRARY_CONFIG_KEY } }),
      prisma.siteConfig.findUnique({ where: { key: PROMPT_LIBRARY_FETCH_PROXY_KEY } }),
    ]);
    if (stored?.value) {
      const parsed: unknown = (() => {
        try { return JSON.parse(stored.value); } catch { return null; }
      })();
      this.sources = normalizePromptLibrarySources(parsed);
    }
    if (proxyStored?.value) {
      const parsed: unknown = (() => {
        try { return JSON.parse(proxyStored.value); } catch { return null; }
      })();
      this.fetchProxy = normalizePromptLibraryFetchProxy(parsed);
    } else {
      this.fetchProxy = defaultPromptLibraryFetchProxy();
    }
    return this.getSources();
  }

  async search(options: PromptLibrarySearchOptions = {}): Promise<PromptLibrarySearchResult> {
    await this.loadConfiguredSources();
    const activeSources = this.sources.filter(source => source.enabled);
    const records = await Promise.all(
      activeSources.map(source => this.loadSource(source, options.forceRefresh === true)),
    );
    const remoteItems = records.flatMap(record => record.items);
    const allItems = remoteItems.length > 0 ? remoteItems : [...BUILTIN_PROMPT_LIBRARY_ITEMS];
    const keyword = options.keyword?.trim().toLowerCase() || '';
    const sourceId = options.sourceId?.trim() || '';
    const requestedTags = (options.tags || []).map(tag => tag.trim()).filter(Boolean);
    const page = Math.max(1, options.page || 1);
    const pageSize = Math.max(1, Math.min(100, options.pageSize || 20));

    const matchingKeywordAndSource = allItems.filter(item => {
      if (sourceId && item.sourceId !== sourceId) return false;
      if (!keyword) return true;
      return [item.title, item.prompt, item.description, item.category, item.author, ...item.tags]
        .join(' ')
        .toLowerCase()
        .includes(keyword);
    });
    const filtered = requestedTags.length === 0
      ? matchingKeywordAndSource
      : matchingKeywordAndSource.filter(item => requestedTags.some(tag => item.tags.includes(tag)));
    const start = (page - 1) * pageSize;

    const recordsBySource = new Map(activeSources.map((source, index) => [source.id, records[index]]));
    return {
      items: filtered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
      tags: Array.from(new Set(matchingKeywordAndSource.flatMap(item => item.tags))).sort((a, b) => a.localeCompare(b, 'zh-CN')),
      sources: activeSources.map(source => this.sourceStatus(source, recordsBySource.get(source.id)!)),
      partial: records.some(record => Boolean(record.lastError)),
    };
  }

  clearCache(): void {
    this.cache.clear();
    this.activeRefreshes.clear();
  }

  private sourceStatus(
    source: PromptLibrarySource,
    record: SourceCacheRecord,
  ): PromptLibrarySourceStatus {
    const stale = Boolean(record.lastError) || this.now() - record.fetchedAt >= SOURCE_CACHE_TTL_MS;
    const syncStatus: PromptLibrarySourceStatus['syncStatus'] = record.lastError
      ? (record.items.length > 0 ? 'cached' : 'failed')
      : (stale ? 'cached' : 'synced');
    return {
      id: source.id,
      name: source.name,
      homepage: source.homepage,
      count: record.items.length,
      lastSuccessAt: record.lastSuccessAt,
      lastError: record.lastError,
      stale,
      syncStatus,
    };
  }

  private async loadSource(
    source: PromptLibrarySource,
    forceRefresh: boolean,
  ): Promise<SourceCacheRecord> {
    const cached = this.cache.get(source.id);
    if (!forceRefresh && cached) {
      const ttl = cached.lastError ? SOURCE_ERROR_RETRY_TTL_MS : SOURCE_CACHE_TTL_MS;
      if (this.now() - cached.fetchedAt < ttl) {
        return cached;
      }
    }

    const active = this.activeRefreshes.get(source.id);
    if (active) return active;

    const refresh = this.refreshSource(source, cached)
      .finally(() => this.activeRefreshes.delete(source.id));
    this.activeRefreshes.set(source.id, refresh);
    return refresh;
  }

  private async refreshSource(
    source: PromptLibrarySource,
    cached: SourceCacheRecord | undefined,
  ): Promise<SourceCacheRecord> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SOURCE_FETCH_TIMEOUT_MS);
    timeout.unref();
    try {
      const response = await this.fetcher(applyPromptLibraryFetchProxy(source.url, this.fetchProxy), {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_SOURCE_BYTES) {
        throw new Error('response is too large');
      }
      const items = normalizePromptSource(JSON.parse(text) as unknown, source);
      if (items.length === 0) throw new Error('no valid prompts were found');
      const record: SourceCacheRecord = {
        items,
        fetchedAt: this.now(),
        lastSuccessAt: new Date(this.now()).toISOString(),
        lastError: '',
      };
      this.cache.set(source.id, record);
      return record;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const record: SourceCacheRecord = {
        items: cached?.items || [],
        fetchedAt: this.now(),
        lastSuccessAt: cached?.lastSuccessAt || '',
        lastError: `${source.name}: ${message}`,
      };
      this.cache.set(source.id, record);
      return record;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export const promptLibraryService = new PromptLibraryService();
