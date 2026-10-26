import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCompanionFetch } from '../src/services/companion';
import { useUserStore } from '../src/store';
const request = vi.fn();
beforeEach(() => { request.mockReset().mockResolvedValue(new Response('{}')); useUserStore.setState({ token: 'fixture-token', userId: 'owner' }); });
afterEach(() => useUserStore.getState().logout());
describe('companion host transport', () => {
  it('attaches the current login only to the allowed same-origin endpoints', async () => {
    const fetcher = createCompanionFetch('owner', 'fixture-token', request);
    await fetcher('/api/companion/chat', { method: 'POST', body: '{}' });
    expect(new Headers(request.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer fixture-token');
    await expect(fetcher('https://other.test/api/companion/chat')).rejects.toThrow('当前站点');
    await expect(fetcher('/api/admin/site-config')).rejects.toThrow('当前站点');
    expect(request).toHaveBeenCalledOnce();
  });
  it('blocks stale widgets after account changes or logout', async () => {
    const fetcher = createCompanionFetch('owner', 'fixture-token', request);
    useUserStore.setState({ userId: 'someone-else', token: 'new-token' });
    await expect(fetcher('/api/companion/config')).rejects.toMatchObject({ name: 'AbortError' });
    expect(request).not.toHaveBeenCalled();
  });
});
