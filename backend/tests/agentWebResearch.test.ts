import { describe, expect, it, vi } from 'vitest';
import { parseAgentWebSearches } from '../src/services/agent/tool-parser';
import { researchWebForAgent } from '../src/services/agent/web-research';

vi.mock('../src/services/imageStorage', () => ({
  downloadRemoteImageDataUri: vi.fn(async (url: string) => url.includes('good') ? 'data:image/jpeg;base64,abc' : Promise.reject(new Error('rejected'))),
}));

describe('agent web research', () => {
  it('parses one web search marker and ignores invalid markers', () => {
    const calls = parseAgentWebSearches('先查一下\n<<<WEB_SEARCH\n{"query":"红色保温杯 商品实拍"}\n>>>\n<<<WEB_SEARCH {"query":}\n>>>');
    expect(calls).toEqual([{ type: 'web_search', query: '红色保温杯 商品实拍', position: 1 }]);
  });

  it('reads page text and keeps only validated SearXNG image URLs', async () => {
    const fetchImpl = async (input: string) => {
      const url = new URL(input);
      if (url.searchParams.get('categories') === 'images') {
        return new Response(JSON.stringify({ results: [
          { title: '可用图', img_src: 'https://cdn.example.com/good.jpg', url: 'https://shop.example.com/item' },
          { title: '无效图', img_src: 'https://cdn.example.com/bad.jpg', url: 'https://shop.example.com/item' },
        ] }), { status: 200 });
      }
      if (url.pathname === '/search') {
        return new Response(JSON.stringify({ results: [
          { title: '商品页', url: 'https://shop.example.com/item', content: '白色背景，侧光' },
        ] }), { status: 200 });
      }
      return new Response('<html><body><p>页面补充：居中构图</p></body></html>', { status: 200 });
    };
    const result = await researchWebForAgent('红色保温杯', {
      env: { WEB_SEARCH_PROVIDER: 'searxng', WEB_SEARCH_BASE_URL: 'https://search.example.com' },
      fetch: fetchImpl,
    });
    expect(result.sources[0].snippet).toContain('居中构图');
    expect(result.images.map(image => image.imageUrl)).toEqual(['https://cdn.example.com/good.jpg']);
    expect(result.images[0].dataUri).toContain('data:image/jpeg');
  });
});
