import { HttpError } from '../../utils/httpError';
import { downloadRemoteImageDataUri } from '../imageStorage';
import { searchWeb, type TrendSearchDeps } from '../trendSearch';

export interface AgentWebSource {
  title: string;
  url: string;
  snippet: string;
}

export interface AgentWebImage {
  title: string;
  imageUrl: string;
  sourceUrl: string;
  dataUri: string;
}

export interface AgentWebResearch {
  query: string;
  sources: AgentWebSource[];
  images: AgentWebImage[];
}

const PAGE_LIMIT = 2;
const IMAGE_LIMIT = 2;
const PAGE_CHARS = 1_200;

function clean(value: string, max: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function htmlToText(value: string): string {
  return clean(value
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>'), PAGE_CHARS);
}

async function readPage(url: string, fetchImpl: NonNullable<TrendSearchDeps['fetch']>): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetchImpl(url, { method: 'GET', headers: { Accept: 'text/html,text/plain' }, signal: controller.signal });
    if (!response.ok) return '';
    return htmlToText(await response.text());
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/** SearXNG returns image URLs. Download and validate a few before they can guide generation. */
export async function researchWebForAgent(query: string, deps: TrendSearchDeps = {}): Promise<AgentWebResearch> {
  const result = await searchWeb(query, deps);
  if (deps.signal?.aborted) throw new HttpError(499, '请求已取消');
  // Chat lookup snippets already contain the evidence needed for an answer.
  // Avoid optional page/image downloads keeping a cancelled chat busy.
  if (deps.includeImages === false) return {
    query: clean(query, 200),
    sources: result.hits.slice(0, PAGE_LIMIT).map(hit => ({ title: hit.title, url: hit.url, snippet: clean(hit.snippet, PAGE_CHARS) })),
    images: [],
  };
  const fetchImpl = deps.fetch || (async () => { throw new HttpError(502, 'Web page fetch is not configured'); });
  const sources = await Promise.all(result.hits.slice(0, PAGE_LIMIT).map(async hit => ({
    title: hit.title,
    url: hit.url,
    snippet: clean([hit.snippet, await readPage(hit.url, fetchImpl)].filter(Boolean).join(' '), PAGE_CHARS),
  })));
  const downloaded = await Promise.all(result.images.slice(0, IMAGE_LIMIT).map(async image => {
    try {
      const dataUri = await downloadRemoteImageDataUri(image.url, image.sourceUrl || undefined);
      return dataUri.startsWith('data:image/') ? { title: image.title, imageUrl: image.url, sourceUrl: image.sourceUrl, dataUri } : null;
    } catch {
      return null;
    }
  }));
  return { query: clean(query, 200), sources, images: downloaded.filter((item): item is AgentWebImage => Boolean(item)) };
}
