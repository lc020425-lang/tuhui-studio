import { HttpError } from '../../utils/httpError';
import { combineAbortSignals } from '../aiProviders/proxyFetch';
import { downloadRemoteImageDataUri } from '../imageStorage';
import { searchWeb, type TrendSearchDeps } from '../trendSearch';

export interface AgentWebResearchDeps extends TrendSearchDeps {
  signal?: AbortSignal;
  /** When false, return image URL metadata without downloading/re-encoding remote bytes. */
  downloadImages?: boolean;
}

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
  // Strip internal agent tool markers from untrusted web pages so external text cannot inject markers.
  return value.replace(/<<<|>>>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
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

async function readPage(url: string, fetchImpl: NonNullable<TrendSearchDeps['fetch']>, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return '';
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'text/html,text/plain' },
      signal: combineAbortSignals(8_000, signal),
    });
    if (!response.ok) return '';
    return htmlToText(await response.text());
  } catch {
    return '';
  }
}

/** SearXNG returns image URLs. Download and validate a few before they can guide generation. */
export async function researchWebForAgent(query: string, deps: AgentWebResearchDeps = {}): Promise<AgentWebResearch> {
  const result = await searchWeb(query, deps);
  const fetchImpl = deps.fetch || (async () => { throw new HttpError(502, 'Web page fetch is not configured'); });
  const sources = await Promise.all(result.hits.slice(0, PAGE_LIMIT).map(async hit => ({
    title: clean(hit.title, 200),
    url: hit.url,
    snippet: clean([hit.snippet, await readPage(hit.url, fetchImpl, deps.signal)].filter(Boolean).join(' '), PAGE_CHARS),
  })));
  if (deps.downloadImages === false) {
    const images: AgentWebImage[] = result.images
      .slice(0, IMAGE_LIMIT)
      .filter(image => /^https?:\/\//i.test(image.url))
      .map(image => ({
        title: clean(image.title, 200),
        imageUrl: image.url,
        sourceUrl: image.sourceUrl,
        dataUri: '',
      }));
    return { query: clean(query, 200), sources, images };
  }
  const downloaded = await Promise.all(result.images.slice(0, IMAGE_LIMIT).map(async image => {
    if (deps.signal?.aborted) return null;
    try {
      const dataUri = await downloadRemoteImageDataUri(image.url, image.sourceUrl || undefined);
      return dataUri.startsWith('data:image/') ? { title: clean(image.title, 200), imageUrl: image.url, sourceUrl: image.sourceUrl, dataUri } : null;
    } catch {
      return null;
    }
  }));
  return { query: clean(query, 200), sources, images: downloaded.filter((item): item is AgentWebImage => Boolean(item)) };
}
