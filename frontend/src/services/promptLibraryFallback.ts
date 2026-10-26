import type {
  PromptLibraryItem,
  PromptLibraryQuery,
  PromptLibraryResponse,
  PromptLibrarySourceStatus,
} from '../api';

interface BrowserPromptSource {
  id: string;
  name: string;
  url: string;
  homepage: string;
}

interface BrowserSourceCache {
  items: PromptLibraryItem[];
  fetchedAt: number;
  lastSuccessAt: string;
  lastError: string;
}

const SOURCE_BASE = 'https://raw.githubusercontent.com/yukkcat/image-prompts/main/dist/sources';
const CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_SOURCE_CHARACTERS = 8 * 1024 * 1024;

function source(id: string, name: string, homepage: string): BrowserPromptSource {
  return { id, name, homepage, url: `${SOURCE_BASE}/${id}.json` };
}

const SOURCES = [
  source('banana-prompt-quicker', 'Banana Prompt Quicker', 'https://glidea.github.io/banana-prompt-quicker/'),
  source('davidwu-gpt-image2-prompts', 'DavidWu GPT Image 2', 'https://github.com/davidwuw0811-boop/awesome-gpt-image2-prompts'),
  source('awesome-gpt-image', 'Awesome GPT Image', 'https://github.com/ZeroLu/awesome-gpt-image'),
  source('awesome-gpt4o-image-prompts', 'Awesome GPT-4o', 'https://github.com/ImgEdify/Awesome-GPT4o-Image-Prompts'),
  source('youmind-gpt-image-2', 'YouMind GPT Image 2', 'https://github.com/YouMind-OpenLab/awesome-gpt-image-2'),
  source('youmind-nano-banana-pro', 'YouMind Nano Banana Pro', 'https://github.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts'),
];

const cache = new Map<string, BrowserSourceCache>();
const active = new Map<string, Promise<BrowserSourceCache>>();

export function clearBrowserPromptLibraryCache() {
  cache.clear();
  active.clear();
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(stringValue).map(item => item.trim()).filter(Boolean) : [];
}

function safeUrl(base: string, value: unknown): string {
  const candidate = stringValue(value).trim();
  if (!candidate) return '';
  try {
    const url = new URL(candidate, base);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
  } catch {
    return '';
  }
}

function normalize(data: unknown, promptSource: BrowserPromptSource): PromptLibraryItem[] {
  if (!Array.isArray(data)) throw new Error('提示词 JSON 根节点必须是数组');
  const seen = new Set<string>();
  return data.flatMap((value, index) => {
    const record = recordValue(value);
    const title = stringValue(record.title).trim();
    const prompt = stringValue(record.prompt).trim();
    if (!title || !prompt) return [];
    const id = stringValue(record.id).trim() || `${promptSource.id}-${String(index + 1).padStart(4, '0')}`;
    if (seen.has(id)) return [];
    seen.add(id);
    const referenceImageUrls = stringArray(record.referenceImageUrls).map(url => safeUrl(promptSource.url, url)).filter(Boolean);
    const numberValue = Number(record.imageCount);
    return [{
      id,
      sourceId: promptSource.id,
      category: promptSource.name,
      title,
      prompt,
      description: stringValue(record.description).trim(),
      coverUrl: safeUrl(promptSource.url, record.coverUrl) || referenceImageUrls[0] || '',
      referenceImageUrls,
      tags: stringArray(record.tags).slice(0, 30),
      author: stringValue(record.author).trim(),
      sourceUrl: safeUrl(promptSource.url, record.sourceUrl) || promptSource.homepage,
      createdAt: stringValue(record.createdAt).trim(),
      imageMode: stringValue(record.imageMode).trim() || undefined,
      imageModel: stringValue(record.imageModel).trim() || undefined,
      imageSize: stringValue(record.imageSize).trim() || undefined,
      imageCount: Number.isFinite(numberValue) && numberValue > 0 ? numberValue : undefined,
    }];
  });
}

async function refreshSource(promptSource: BrowserPromptSource): Promise<BrowserSourceCache> {
  const previous = cache.get(promptSource.id);
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(promptSource.url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_SOURCE_CHARACTERS) throw new Error('响应内容过大');
    const items = normalize(JSON.parse(text) as unknown, promptSource);
    if (items.length === 0) throw new Error('没有有效提示词');
    const result = { items, fetchedAt: Date.now(), lastSuccessAt: new Date().toISOString(), lastError: '' };
    cache.set(promptSource.id, result);
    return result;
  } catch (error) {
    const result = {
      items: previous?.items || [],
      fetchedAt: Date.now(),
      lastSuccessAt: previous?.lastSuccessAt || '',
      lastError: `${promptSource.name}: ${error instanceof Error ? error.message : String(error)}`,
    };
    cache.set(promptSource.id, result);
    return result;
  } finally {
    window.clearTimeout(timeout);
  }
}

async function loadSource(promptSource: BrowserPromptSource, force: boolean) {
  const previous = cache.get(promptSource.id);
  if (!force && previous && Date.now() - previous.fetchedAt < CACHE_TTL_MS) return previous;
  const running = active.get(promptSource.id);
  if (running) return running;
  const task = refreshSource(promptSource).finally(() => active.delete(promptSource.id));
  active.set(promptSource.id, task);
  return task;
}

export async function getBrowserPromptLibrary(query: PromptLibraryQuery = {}, force = false): Promise<PromptLibraryResponse> {
  const records = await Promise.all(SOURCES.map(item => loadSource(item, force)));
  const keyword = query.keyword?.trim().toLowerCase() || '';
  const selectedSource = query.source || '';
  const selectedTags = query.tags || [];
  const page = Math.max(1, query.page || 1);
  const pageSize = Math.max(1, Math.min(100, query.pageSize || 20));
  const matchingKeyword = records.flatMap(record => record.items).filter(item => {
    if (selectedSource && item.sourceId !== selectedSource) return false;
    if (!keyword) return true;
    return [item.title, item.prompt, item.description, item.category, item.author, ...item.tags]
      .join(' ').toLowerCase().includes(keyword);
  });
  const filtered = selectedTags.length === 0
    ? matchingKeyword
    : matchingKeyword.filter(item => selectedTags.some(tag => item.tags.includes(tag)));
  const start = (page - 1) * pageSize;
  const statuses: PromptLibrarySourceStatus[] = SOURCES.map((item, index) => ({
    id: item.id,
    name: item.name,
    homepage: item.homepage,
    count: records[index].items.length,
    lastSuccessAt: records[index].lastSuccessAt,
    lastError: records[index].lastError,
    stale: Boolean(records[index].lastError),
  }));
  return {
    items: filtered.slice(start, start + pageSize),
    total: filtered.length,
    page,
    pageSize,
    tags: Array.from(new Set(matchingKeyword.flatMap(item => item.tags))).sort((a, b) => a.localeCompare(b, 'zh-CN')),
    sources: statuses,
    partial: statuses.some(item => Boolean(item.lastError)),
  };
}
