import axios, { type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUserStore } from '../src/store';
const adapter = vi.fn<(config: InternalAxiosRequestConfig) => Promise<AxiosResponse>>();
const original = axios.defaults.adapter;
let api: typeof import('../src/api');
beforeAll(async () => { axios.defaults.adapter = config => adapter(config); api = await import('../src/api'); });
afterAll(() => { axios.defaults.adapter = original; useUserStore.getState().logout(); });
beforeEach(() => { adapter.mockReset(); useUserStore.getState().setAuth('server-session', 'owner'); });
const response = (config: InternalAxiosRequestConfig, data: unknown): AxiosResponse => ({ config, data, status: 200, statusText: 'OK', headers: {} });
describe('server-only image APIs', () => {
  it('submits and polls through platform APIs without browser claims or external requests', async () => {
    adapter.mockImplementation(async config => response(config, config.method === 'post' ? { id: 'server-task', pending: true, imageUrl: '' } : { id: 'server-task', status: 'running', imageUrl: '' }));
    await api.generate({ provider: 'openai', model: 'gpt-image-1', prompt: '杯子' });
    await api.getGenerateStatus('server-task');
    expect(adapter.mock.calls.map(([config]) => config.url)).toEqual(['/generate', '/generate/status/server-task']);
  });
  it('recovers an accepted request by the persisted key without another generation POST', async () => {
    adapter.mockImplementation(async config => response(config, { id: 'server-task' }));
    expect(await api.getGenerationByIdempotencyKey('saved-key')).toEqual({ id: 'server-task' });
    expect(adapter.mock.calls[0][0].url).toBe('/generate/by-idempotency/saved-key');
    expect(adapter.mock.calls[0][0].method).toBe('get');
  });
  it('accepts backend-synced pixel sizes and ChatGPT2API 1K/2K presets in legacy size mode', async () => {
    adapter.mockImplementation(async config => response(config, { id: 'server-task', pending: true, imageUrl: '' }));
    for (const [width, height] of [
      [1024, 1280], [768, 1024], [1024, 1536], [1024, 768], [1536, 1024], [2048, 1152],
      [1024, 1365], [1365, 1024], [1088, 1920], [1920, 1088], [2560, 1440], [1440, 2560],
    ]) {
      await expect(api.generate({ provider: 'openai', model: 'gpt-image-1', prompt: '杯子', width, height })).resolves.toMatchObject({ id: 'server-task' });
    }
  });
});
