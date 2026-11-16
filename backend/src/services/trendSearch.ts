import { platformLabel } from './platformCatalog';
import { HttpError } from '../utils/httpError';
import { decryptSiteConfigSecret, WEB_SEARCH_KEYS } from '../utils/siteConfigSecret';
import { outboundFetch } from './aiProviders/proxyFetch';
import { downloadRemoteImageDataUri } from './imageStorage';

export const TREND_STYLE_MAX = 6;
const HIT_MAX = 6;
const IMAGE_MAX = 6;
const QUERY_TIMEOUT_MS = 12_000;

export interface TrendSearchHit {
  title: string;
  url: string;
  snippet: string;
  imageUrl?: string;
}

export interface TrendReferenceImage {
  url: string;
  title: string;
  sourceUrl: string;
}

export interface WebSearchResult {
  hits: TrendSearchHit[];
  images: TrendReferenceImage[];
}

export interface TrendStyle {
  id: string;
  name: string;
  cues: string;
  avoid: string;
  sourceTitles: string[];
}

export interface TrendBrief {
  platform: string;
  category: string;
  queriedAt: string;
  query: string;
  skipped?: boolean;
  reason?: string;
  styles: TrendStyle[];
  hits: TrendSearchHit[];
  images: TrendReferenceImage[];
}

export interface ResearchPlatformStylesInput {
  platform: string;
  category: string;
  optional?: boolean;
  enabled?: boolean;
}

export interface TrendSearchEnv {
  WEB_SEARCH_PROVIDER?: string;
  WEB_SEARCH_API_KEY?: string;
  WEB_SEARCH_BASE_URL?: string;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TrendSearchDeps {
  fetch?: FetchLike;
  now?: () => Date;
  env?: TrendSearchEnv;
  loadEnv?: () => Promise<TrendSearchEnv>;
  signal?: AbortSignal;
  /** Conversation lookups need facts, not a second image-search/download chain. */
  includeImages?: boolean;
}

const DEFAULT_AVOID = '不要复制具体商品、店铺、Logo、人物、包装或图上文字';
export const CATEGORY_SHOT_NOTE = '品类实拍只借鉴拍摄方式，保持上传商品身份，不要临摹检索图里的商品、Logo、包装或文字。';

function envValue(env: TrendSearchEnv | undefined, key: keyof TrendSearchEnv): string {
  return (env?.[key] || '').trim();
}

async function loadSiteWebSearchEnv(): Promise<TrendSearchEnv> {
  const { getSiteConfigValue } = await import('../utils/siteConfig');
  const [provider, encrypted, baseUrl] = await Promise.all([
    getSiteConfigValue(WEB_SEARCH_KEYS.provider),
    getSiteConfigValue(WEB_SEARCH_KEYS.apiKey),
    getSiteConfigValue(WEB_SEARCH_KEYS.baseUrl),
  ]);
  let apiKey = '';
  try {
    apiKey = encrypted ? decryptSiteConfigSecret(encrypted, WEB_SEARCH_KEYS.apiKey) : '';
  } catch {
    apiKey = '';
  }
  return {
    WEB_SEARCH_PROVIDER: (provider || 'tavily').trim() || 'tavily',
    WEB_SEARCH_API_KEY: apiKey.trim(),
    WEB_SEARCH_BASE_URL: (baseUrl || '').trim(),
  };
}

async function resolveEnv(deps: TrendSearchDeps): Promise<TrendSearchEnv> {
  if (deps.env) return deps.env;
  if (deps.loadEnv) return deps.loadEnv();
  return loadSiteWebSearchEnv();
}

function clip(value: string, max: number): string {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max).trimEnd();
}


const PLATFORM_QUERY_LABELS: Record<string, string> = {
  "taobao": "淘宝 天猫",
  "jd": "京东",
  "douyin": "抖音电商",
  "xiaohongshu": "小红书",
  "pinduoduo": "拼多多",
  "amazon": "Amazon",
  "shopify": "Shopify 独立站",
  "ebay": "eBay",
  "etsy": "Etsy",
  "tiktok": "TikTok Shop",
  "shopee": "Shopee Lazada"
};

export function platformQueryLabel(platform: string): string {
  const key = platform.trim().toLowerCase();
  return PLATFORM_QUERY_LABELS[key] || clip(platformLabel(platform), 40);
}

export function buildStyleQuery(platform: string, category: string): string {
  const platformName = platformQueryLabel(platform);
  const categoryName = clip(category, 80);
  if (!platformName || !categoryName) throw new HttpError(400, 'platform and category are required');
  return `${platformName} ${categoryName} 电商产品实拍 product photo 主图 白底 详情图`;
}

export function webSearchConfigured(env?: TrendSearchEnv): boolean {
  const kind = envValue(env, 'WEB_SEARCH_PROVIDER').toLowerCase() || 'tavily';
  return kind === 'searxng' ? Boolean(envValue(env, 'WEB_SEARCH_BASE_URL')) : Boolean(envValue(env, 'WEB_SEARCH_API_KEY'));
}

function provider(env?: TrendSearchEnv): 'tavily' | 'brave' | 'searxng' {
  const value = envValue(env, 'WEB_SEARCH_PROVIDER').toLowerCase() || 'tavily';
  if (value !== 'tavily' && value !== 'brave' && value !== 'searxng') throw new HttpError(400, 'WEB_SEARCH_PROVIDER must be tavily, brave or searxng');
  return value;
}

function searxngEndpoint(env: TrendSearchEnv | undefined, query: string, categories: 'general' | 'images'): URL {
  const root = envValue(env, 'WEB_SEARCH_BASE_URL');
  let endpoint: URL;
  try { endpoint = new URL('/search', root.endsWith('/') ? root : `${root}/`); }
  catch { throw new HttpError(400, 'SearXNG base URL is invalid'); }
  if (!['http:', 'https:'].includes(endpoint.protocol)) throw new HttpError(400, 'SearXNG base URL must use HTTP or HTTPS');
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('format', 'json');
  endpoint.searchParams.set('categories', categories);
  endpoint.searchParams.set('safesearch', '1');
  return endpoint;
}

function skippedBrief(platform: string, category: string, query: string, reason: string, now: Date): TrendBrief {
  return {
    platform: clip(platform, 40),
    category: clip(category, 80),
    queriedAt: now.toISOString(),
    query,
    skipped: true,
    reason,
    styles: [],
    hits: [],
    images: [],
  };
}

function asHit(title: unknown, url: unknown, snippet: unknown, imageUrl?: unknown): TrendSearchHit | null {
  if (typeof title !== 'string' || typeof url !== 'string') return null;
  const cleanTitle = clip(title, 120);
  const cleanUrl = clip(url, 300);
  if (!cleanTitle || !/^https?:\/\//i.test(cleanUrl)) return null;
  const image = asImageUrl(imageUrl);
  return {
    title: cleanTitle,
    url: cleanUrl,
    snippet: typeof snippet === 'string' ? clip(snippet, 220) : '',
    ...(image ? { imageUrl: image } : {}),
  };
}

function asImageUrl(value: unknown): string {
  if (typeof value === 'string') {
    const url = clip(value, 400);
    return /^https:\/\//i.test(url) ? url : '';
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const row = value as Record<string, unknown>;
    return asImageUrl(row.url || row.src || row.image || row.thumbnail);
  }
  return '';
}

function asReferenceImage(url: unknown, title: unknown, sourceUrl: unknown): TrendReferenceImage | null {
  const cleanUrl = asImageUrl(url);
  if (!cleanUrl) return null;
  return {
    url: cleanUrl,
    title: typeof title === 'string' ? clip(title, 80) : '',
    sourceUrl: typeof sourceUrl === 'string' && /^https?:\/\//i.test(sourceUrl) ? clip(sourceUrl, 300) : '',
  };
}

function uniqueImages(images: TrendReferenceImage[]): TrendReferenceImage[] {
  const seen = new Set<string>();
  const out: TrendReferenceImage[] = [];
  for (const image of images) {
    if (seen.has(image.url)) continue;
    seen.add(image.url);
    out.push(image);
    if (out.length >= IMAGE_MAX) break;
  }
  return out;
}

export function hitsToStyles(hits: TrendSearchHit[]): TrendStyle[] {
  return hits.slice(0, TREND_STYLE_MAX).map((hit, index) => ({
    id: `style-${index + 1}`,
    name: clip(hit.title, 40) || `风格 ${index + 1}`,
    cues: clip(hit.snippet, 160) || '参考该平台同类目常见构图、光线和背景，不复制商品本身',
    avoid: DEFAULT_AVOID,
    sourceTitles: [hit.title],
  }));
}

export function formatTrendBriefForPrompt(brief?: TrendBrief | null): string {
  if (!brief || brief.skipped || !brief.styles.length) return '';
  const lines = [
    `平台品类风格调研（仅作风格类型，禁止临摹具体商品）：${brief.platform} / ${brief.category}`,
    ...brief.styles.map((style, index) => `${index + 1}. ${style.name}：${style.cues}。避开：${style.avoid}`),
    brief.images?.length ? `已检索到 ${brief.images.length} 张品类实拍。只可借鉴光线、背景和构图，禁止临摹其中商品、人物、Logo、包装或文字。` : '',
  ].filter(Boolean);
  return clip(lines.join('\n'), 1_800);
}

function parseTavily(payload: unknown): TrendSearchHit[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  return results.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    return asHit(row.title, row.url, row.content || row.snippet, row.image || row.thumbnail);
  }).filter((item): item is TrendSearchHit => Boolean(item)).slice(0, HIT_MAX);
}

function parseTavilyImages(payload: unknown): TrendReferenceImage[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const images = (payload as { images?: unknown }).images;
  if (!Array.isArray(images)) return [];
  return uniqueImages(images.map(item => {
    if (typeof item === 'string') return asReferenceImage(item, '', '');
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    return asReferenceImage(row.url, row.description || row.title, row.source_url || row.page_url);
  }).filter((item): item is TrendReferenceImage => Boolean(item)));
}

function parseBrave(payload: unknown): TrendSearchHit[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const web = (payload as { web?: { results?: unknown } }).web;
  const results = web?.results;
  if (!Array.isArray(results)) return [];
  return results.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    return asHit(row.title, row.url, row.description, row.thumbnail);
  }).filter((item): item is TrendSearchHit => Boolean(item)).slice(0, HIT_MAX);
}

function parseSearxng(payload: unknown): TrendSearchHit[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  return results.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    return asHit(row.title, row.url, row.content, row.thumbnail || row.img_src);
  }).filter((item): item is TrendSearchHit => Boolean(item)).slice(0, HIT_MAX);
}

function parseSearxngImages(payload: unknown): TrendReferenceImage[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  return uniqueImages(results.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    return asReferenceImage(row.img_src || row.thumbnail_src, row.title, row.url);
  }).filter((item): item is TrendReferenceImage => Boolean(item)));
}

function parseBraveImages(payload: unknown): TrendReferenceImage[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  return uniqueImages(results.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    const properties = row.properties && typeof row.properties === 'object' && !Array.isArray(row.properties)
      ? row.properties as Record<string, unknown>
      : {};
    return asReferenceImage(properties.url || row.thumbnail || row.url, row.title, row.url);
  }).filter((item): item is TrendReferenceImage => Boolean(item)));
}

function imagesFromHits(hits: TrendSearchHit[]): TrendReferenceImage[] {
  return uniqueImages(hits.map(hit => asReferenceImage(hit.imageUrl, hit.title, hit.url)).filter((item): item is TrendReferenceImage => Boolean(item)));
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(502, 'Web search returned invalid JSON');
  }
}

export async function searchWeb(query: string, deps: TrendSearchDeps = {}): Promise<WebSearchResult> {
  if (deps.signal?.aborted) throw new HttpError(499, '请求已取消');
  const q = clip(query, 200);
  if (!q) throw new HttpError(400, 'Search query is required');
  const env = await resolveEnv(deps);
  if (deps.signal?.aborted) throw new HttpError(499, '请求已取消');
  const key = envValue(env, 'WEB_SEARCH_API_KEY');
  const kind = provider(env);
  if (!webSearchConfigured(env)) throw new HttpError(503, 'Web search is not configured');
  const fetchImpl = deps.fetch || ((input: string, init?: RequestInit) => outboundFetch(input, init));
  const controller = new AbortController();
  const cancel = () => controller.abort(deps.signal?.reason);
  deps.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), QUERY_TIMEOUT_MS);
  try {
    const response = kind === 'searxng'
      ? await fetchImpl(searxngEndpoint(env, q, 'general').toString(), {
        method: 'GET',
        headers: { Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        signal: controller.signal,
      })
      : kind === 'brave'
      ? await fetchImpl(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${HIT_MAX}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'X-Subscription-Token': key },
        signal: controller.signal,
      })
      : await fetchImpl('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: key,
          query: q,
          max_results: HIT_MAX,
          search_depth: 'basic',
          include_answer: false,
          include_images: deps.includeImages !== false,
          include_image_descriptions: deps.includeImages !== false,
        }),
        signal: controller.signal,
      });
    if (!response.ok) throw new HttpError(502, 'Web search request failed');
    const payload = await readJson(response);
    const hits = kind === 'searxng' ? parseSearxng(payload) : kind === 'brave' ? parseBrave(payload) : parseTavily(payload);
    if (!hits.length) throw new HttpError(502, 'Web search returned no usable results');
    if (deps.includeImages === false) return { hits, images: [] };
    let images = kind === 'searxng' ? imagesFromHits(hits) : kind === 'brave' ? imagesFromHits(hits) : parseTavilyImages(payload);
    if (kind === 'searxng') {
      const imageResponse = await fetchImpl(searxngEndpoint(env, q, 'images').toString(), {
        method: 'GET',
        headers: { Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        signal: controller.signal,
      });
      if (imageResponse.ok) images = parseSearxngImages(await readJson(imageResponse));
    }
    if (kind === 'brave' && !images.length) {
      const imageResponse = await fetchImpl(`https://api.search.brave.com/res/v1/images/search?q=${encodeURIComponent(q)}&count=${IMAGE_MAX}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'X-Subscription-Token': key },
        signal: controller.signal,
      });
      if (imageResponse.ok) images = parseBraveImages(await readJson(imageResponse));
    }
    return { hits, images: images.length ? images : imagesFromHits(hits) };
  } catch (error) {
    if (deps.signal?.aborted) throw new HttpError(499, '请求已取消');
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'Web search request failed');
  } finally {
    clearTimeout(timer);
    deps.signal?.removeEventListener('abort', cancel);
  }
}

export type TrendImageDownloader = (url: string, referer?: string) => Promise<string>;

export async function loadTrendReferenceImages(
  brief: TrendBrief | null | undefined,
  limit = 2,
  download: TrendImageDownloader = downloadRemoteImageDataUri,
): Promise<string[]> {
  if (!brief || brief.skipped || !brief.images?.length || limit < 1) return [];
  const downloaded = await Promise.all(brief.images.slice(0, IMAGE_MAX).map(async image => {
    try {
      const dataUri = await download(image.url, image.sourceUrl || undefined);
      return dataUri.startsWith('data:image/') ? dataUri : '';
    } catch {
      return '';
    }
  }));
  return downloaded.filter(Boolean).slice(0, limit);
}

export async function researchPlatformStyles(input: ResearchPlatformStylesInput, deps: TrendSearchDeps = {}): Promise<TrendBrief> {
  const platform = clip(input.platform || '', 40);
  const category = clip(input.category || '', 80);
  const now = (deps.now || (() => new Date()))();
  if (!platform || !category) throw new HttpError(400, 'platform and category are required');
  const query = buildStyleQuery(platform, category);
  if (input.enabled === false) return skippedBrief(platform, category, query, 'disabled', now);
  const env = await resolveEnv(deps);
  if (!webSearchConfigured(env)) {
    if (input.optional) return skippedBrief(platform, category, query, 'not_configured', now);
    throw new HttpError(503, 'Web search is not configured');
  }
  try {
    const result = await searchWeb(query, { ...deps, env });
    return {
      platform,
      category,
      queriedAt: now.toISOString(),
      query,
      styles: hitsToStyles(result.hits),
      hits: result.hits,
      images: result.images,
    };
  } catch (error) {
    if (input.optional) {
      const reason = error instanceof HttpError ? error.message : 'search_failed';
      return skippedBrief(platform, category, query, clip(reason, 120), now);
    }
    throw error;
  }
}

export function normalizeTrendBrief(value: unknown): TrendBrief | undefined {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Invalid trendBrief');
  const item = value as Record<string, unknown>;
  const platform = typeof item.platform === 'string' ? clip(item.platform, 40) : '';
  const category = typeof item.category === 'string' ? clip(item.category, 80) : '';
  const query = typeof item.query === 'string' ? clip(item.query, 200) : '';
  const queriedAt = typeof item.queriedAt === 'string' ? clip(item.queriedAt, 40) : '';
  if (!platform || !category) throw new HttpError(400, 'Invalid trendBrief');
  const hits = Array.isArray(item.hits) ? item.hits.map(hit => {
    if (!hit || typeof hit !== 'object' || Array.isArray(hit)) return null;
    const row = hit as Record<string, unknown>;
    return asHit(row.title, row.url, row.snippet);
  }).filter((hit): hit is TrendSearchHit => Boolean(hit)).slice(0, HIT_MAX) : [];
  const styles = Array.isArray(item.styles) && item.styles.length
    ? item.styles.slice(0, TREND_STYLE_MAX).map((style, index) => {
      if (!style || typeof style !== 'object' || Array.isArray(style)) throw new HttpError(400, 'Invalid trendBrief style');
      const row = style as Record<string, unknown>;
      return {
        id: typeof row.id === 'string' && row.id ? clip(row.id, 32) : `style-${index + 1}`,
        name: typeof row.name === 'string' ? clip(row.name, 40) : `风格 ${index + 1}`,
        cues: typeof row.cues === 'string' ? clip(row.cues, 160) : '',
        avoid: typeof row.avoid === 'string' ? clip(row.avoid, 80) : DEFAULT_AVOID,
        sourceTitles: Array.isArray(row.sourceTitles) ? row.sourceTitles.filter(title => typeof title === 'string').map(title => clip(title, 120)).filter(Boolean).slice(0, 3) : [],
      };
    })
    : hitsToStyles(hits);
  const images = Array.isArray(item.images) ? uniqueImages(item.images.map(image => {
    if (!image || typeof image !== 'object' || Array.isArray(image)) return asReferenceImage(image, '', '');
    const row = image as Record<string, unknown>;
    return asReferenceImage(row.url, row.title, row.sourceUrl);
  }).filter((image): image is TrendReferenceImage => Boolean(image))) : imagesFromHits(hits);
  return {
    platform,
    category,
    queriedAt: queriedAt || new Date().toISOString(),
    query,
    skipped: item.skipped === true,
    reason: typeof item.reason === 'string' ? clip(item.reason, 120) : undefined,
    styles,
    hits,
    images,
  };
}
