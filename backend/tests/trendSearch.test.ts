import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '../src/utils/httpError';
import {
  buildStyleQuery,
  formatTrendBriefForPrompt,
  hitsToStyles,
  loadTrendReferenceImages,
  platformQueryLabel,
  researchPlatformStyles,
  searchWeb,
  webSearchConfigured,
  type TrendBrief,
} from '../src/services/trendSearch';
import {
  callMcpTool,
  listMcpTools,
  mcpWebSearchReady,
  RESEARCH_PLATFORM_STYLES_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
} from '../src/services/mcp/tools';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('web search MCP tool', () => {
  it('performs only the requested text lookup for chat instead of automatically searching images', async () => {
    const fetch = vi.fn(async (_url: string) => jsonResponse({ results: [{ title: 'Source', url: 'https://example.com/source', content: 'Useful facts', thumbnail: 'https://example.com/image.jpg' }] }));
    const result = await searchWeb('a factual question', { env: { WEB_SEARCH_PROVIDER: 'searxng', WEB_SEARCH_BASE_URL: 'https://search.fixture.invalid' }, fetch, includeImages: false });
    expect(fetch).toHaveBeenCalledOnce();
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('categories')).toBe('general');
    expect(result.hits).toHaveLength(1);
    expect(result.images).toEqual([]);
  });
  it('aborts a chat lookup and never starts its optional image query', async () => {
    const controller = new AbortController();
    const fetch = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    }));
    const pending = searchWeb('a factual question', { env: { WEB_SEARCH_PROVIDER: 'searxng', WEB_SEARCH_BASE_URL: 'https://search.fixture.invalid' }, fetch, signal: controller.signal });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ statusCode: 499 });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('lists a versioned in-process catalog without exposing a live Codex MCP', () => {
    const tools = listMcpTools();
    expect(tools.map(tool => tool.name)).toEqual([WEB_SEARCH_TOOL_NAME, RESEARCH_PLATFORM_STYLES_TOOL_NAME]);
    expect(tools.every(tool => tool.version === 1)).toBe(true);
    expect(mcpWebSearchReady({ WEB_SEARCH_API_KEY: '' })).toBe(false);
    expect(mcpWebSearchReady({ WEB_SEARCH_API_KEY: 'tvly-test' })).toBe(true);
    vi.stubEnv('WEB_SEARCH_API_KEY', 'tvly-from-env');
    expect(webSearchConfigured({})).toBe(false);
    expect(webSearchConfigured({ WEB_SEARCH_API_KEY: 'tvly-admin' })).toBe(true);
    vi.unstubAllEnvs();
  });

  it('builds a platform-category style query and keeps copy-safe style cards', () => {
    expect(platformQueryLabel('taobao')).toContain("淘宝");
    expect(buildStyleQuery('taobao', "不锈钢保温杯")).toContain('\u6dd8\u5b9d');
    expect(buildStyleQuery('taobao', '\u4e0d\u9508\u94a2\u4fdd\u6e29\u676f')).toContain('产品实拍');
    const styles = hitsToStyles([
      { title: 'Clean marble hero', url: 'https://example.com/a', snippet: 'Soft side light, 70% product, white negative space' },
    ]);
    expect(styles[0].avoid).toContain('Logo');
    expect(formatTrendBriefForPrompt({
      platform: 'Amazon',
      category: 'bottle',
      queriedAt: '2026-09-21T00:00:00.000Z',
      query: 'Amazon bottle',
      styles,
      hits: [],
      images: [],
    })).toContain('Clean marble hero');
    expect(formatTrendBriefForPrompt(undefined)).toBe('');
  });

  it('calls Tavily through the MCP wrapper and skips when unconfigured', async () => {
    const env = { WEB_SEARCH_PROVIDER: 'tavily', WEB_SEARCH_API_KEY: 'tvly-test' };
    const fetchImpl = async (input: string, init?: RequestInit) => {
      expect(input).toBe('https://api.tavily.com/search');
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body));
      expect(body.query).toContain('Amazon');
      return jsonResponse({
        results: [
          { title: 'Hero lighting', url: 'https://example.com/hero', content: 'Bright key light, centered product, cool marble' },
        ],
      });
    };
    const brief = await callMcpTool(RESEARCH_PLATFORM_STYLES_TOOL_NAME, {
      platform: 'amazon',
      category: 'insulated bottle',
    }, { fetch: fetchImpl, env, now: () => new Date('2026-09-21T00:00:00.000Z') }) as TrendBrief;
    expect(brief.skipped).toBeFalsy();
    expect(brief.styles[0].name).toBe('Hero lighting');
    expect(brief.hits[0].url).toBe('https://example.com/hero');

    const skipped = await researchPlatformStyles({ platform: 'amazon', category: 'bottle', optional: true }, { env: {} });
    expect(skipped.skipped).toBe(true);
    expect(skipped.reason).toBe('not_configured');
    expect(webSearchConfigured({})).toBe(false);
  });

  it('returns Tavily style-reference images and skips when disabled even if configured', async () => {
    const env = { WEB_SEARCH_PROVIDER: 'tavily', WEB_SEARCH_API_KEY: 'tvly-test' };
    const fetchImpl = async () => jsonResponse({
      results: [
        { title: 'Hero lighting', url: 'https://example.com/hero', content: 'Bright key light, centered product' },
      ],
      images: [
        { url: 'https://cdn.example.com/style.jpg', description: 'marble hero', source_url: 'https://example.com/hero' },
        'https://cdn.example.com/plain.png',
      ],
    });
    const brief = await researchPlatformStyles({
      platform: 'amazon',
      category: 'insulated bottle',
      enabled: true,
    }, { fetch: fetchImpl, env, now: () => new Date('2026-09-21T00:00:00.000Z') });
    expect(brief.skipped).toBeFalsy();
    expect(brief.images).toEqual([
      { url: 'https://cdn.example.com/style.jpg', title: 'marble hero', sourceUrl: 'https://example.com/hero' },
      { url: 'https://cdn.example.com/plain.png', title: '', sourceUrl: '' },
    ]);
    expect(formatTrendBriefForPrompt(brief)).toContain('品类实拍');

    const disabled = await researchPlatformStyles({
      platform: 'amazon',
      category: 'bottle',
      enabled: false,
    }, { env });
    expect(disabled.skipped).toBe(true);
    expect(disabled.reason).toBe('disabled');
    expect(disabled.images).toEqual([]);
  });

  it('loads search credentials from site config instead of process env', async () => {
    vi.stubEnv('WEB_SEARCH_API_KEY', 'tvly-from-env');
    const fetchImpl = async (_input: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.api_key).toBe('tvly-admin');
      return jsonResponse({
        results: [{ title: 'Hero lighting', url: 'https://example.com/hero', content: 'Bright key light' }],
        images: [{ url: 'https://cdn.example.com/style.jpg', description: 'marble hero', source_url: 'https://example.com/hero' }],
      });
    };
    const brief = await researchPlatformStyles({
      platform: 'amazon',
      category: 'insulated bottle',
      enabled: true,
    }, {
      fetch: fetchImpl,
      loadEnv: async () => ({ WEB_SEARCH_PROVIDER: 'tavily', WEB_SEARCH_API_KEY: 'tvly-admin' }),
      now: () => new Date('2026-09-21T00:00:00.000Z'),
    });
    expect(brief.skipped).toBeFalsy();
    expect(brief.images[0].url).toBe('https://cdn.example.com/style.jpg');
    vi.unstubAllEnvs();
  });

  it('loads category product photos and skips failed downloads', async () => {
    const brief: TrendBrief = {
      platform: 'Amazon',
      category: 'bottle',
      queriedAt: '2026-09-21T00:00:00.000Z',
      query: 'Amazon bottle',
      styles: [],
      hits: [],
      images: [
        { url: 'https://cdn.example.com/a.jpg', title: 'a', sourceUrl: 'https://example.com/a' },
        { url: 'https://cdn.example.com/b.jpg', title: 'b', sourceUrl: '' },
        { url: 'https://cdn.example.com/c.jpg', title: 'c', sourceUrl: '' },
      ],
    };
    const images = await loadTrendReferenceImages(brief, 2, async url => {
      if (url.endsWith('a.jpg')) throw new Error('blocked');
      return `data:image/jpeg;base64,${Buffer.from(url).toString('base64')}`;
    });
    expect(images).toHaveLength(2);
    expect(images[0]).toContain('data:image/jpeg;base64,');
    expect(await loadTrendReferenceImages({ ...brief, skipped: true }, 2, async () => 'data:image/jpeg;base64,YQ==')).toEqual([]);
    expect(await loadTrendReferenceImages(brief, 2, async () => 'not-an-image')).toEqual([]);
  });

  it('rejects unknown tools and missing search queries', async () => {
    await expect(callMcpTool('browser_open', { url: 'https://example.com' })).rejects.toBeInstanceOf(HttpError);
    await expect(searchWeb('  ', { env: { WEB_SEARCH_API_KEY: 'x' } })).rejects.toThrow('Search query is required');
  });
});
