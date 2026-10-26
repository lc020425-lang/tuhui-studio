import { describe, expect, it } from 'vitest';
import { agentFileLinks } from '../src/services/agentResources';
import type { AgentChatMessage } from '../src/api/agent';
const message = (content: string): AgentChatMessage => ({ id: 'm', role: 'assistant', content, status: 'completed', error: '', images: [], imageCount: 0, provider: '', model: '', createdAt: '2026-10-25', completedAt: null });
describe('agent file space links', () => {
  it('collects downloadable relative and HTTPS links, keeping signed query strings intact', () => {
    expect(agentFileLinks(message('[方案](/files/brief.pdf?token=preview) [表格](https://example.test/result.xlsx)'))).toEqual([
      { name: '方案', url: '/files/brief.pdf?token=preview' }, { name: '表格', url: 'https://example.test/result.xlsx' },
    ]);
  });
  it('deduplicates links and leaves ordinary navigation and unsupported schemes out', () => {
    expect(agentFileLinks(message('[方案](/brief.pdf) [重复](/brief.pdf) [网页](https://example.test/home) [脚本](javascript:alert.pdf) [本地](file:///tmp/file.pdf) [账号](https://name:secret@example.test/file.pdf) [外链](//example.test/file.pdf)'))).toEqual([{ name: '方案', url: '/brief.pdf' }]);
  });
  it('does not duplicate an image already represented by a generation card', () => {
    const item = message('[图片](/images/result.png)');
    item.images = [{ id: 'i', position: 1, status: 'completed', prompt: '', imageUrl: '/images/result.png', thumbnailUrl: null, error: '', generationId: 'g' }];
    expect(agentFileLinks(item)).toEqual([]);
  });
});
