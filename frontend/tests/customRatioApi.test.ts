import axios, { type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const adapter = vi.fn<(config: InternalAxiosRequestConfig) => Promise<AxiosResponse>>();
const originalAdapter = axios.defaults.adapter;
let api: typeof import('../src/api');

beforeAll(async () => {
  axios.defaults.adapter = config => adapter(config);
  api = await import('../src/api');
});
afterAll(() => { axios.defaults.adapter = originalAdapter; });
beforeEach(() => {
  adapter.mockReset().mockImplementation(config => Promise.resolve({
    config, data: { id: 'generation-1', pending: true }, status: 200, statusText: 'OK', headers: {},
  }));
});

const request = { prompt: ' A panorama ', provider: ' TEST-PROVIDER ', model: ' test-image ' };

describe('custom ratio generation request', () => {
  it('leaves pixel dimensions unset when only a resolution was selected', async () => {
    await api.generate({ ...request, resolution: '2k' });
    const payload = JSON.parse(adapter.mock.calls[0][0].data);
    expect(payload.resolution).toBe('2k');
    expect(payload).not.toHaveProperty('width');
    expect(payload).not.toHaveProperty('height');
  });
  it.each([true, false, undefined])('requests a master only when explicitly selected (%s)', async keepMaster => {
    await api.generate({ ...request, aspectRatio: '3:4', keepMaster });
    const payload = JSON.parse(adapter.mock.calls[0][0].data);
    if (keepMaster) expect(payload.keepMaster).toBe(true);
    else expect(payload).not.toHaveProperty('keepMaster');
  });

  it.each([true, false, undefined])('sends the byte limit only when explicitly selected (%s)', async limitFileSize => {
    await api.generate({ ...request, aspectRatio: '1:1', limitFileSize });
    const payload = JSON.parse(adapter.mock.calls[0][0].data);
    if (limitFileSize) expect(payload.limitFileSize).toBe(true);
    else expect(payload).not.toHaveProperty('limitFileSize');
  });
  it.each(['21:9', '3:1', '1:3'])('sends %s with explicit quality and without obsolete pixel dimensions', async ratio => {
    await api.generate({ ...request, customAspectRatio: ratio, width: 1337, height: 987, quality: 'hd', strength: 0.5, seed: 123 });
    const config = adapter.mock.calls[0][0];
    expect(config.url).toBe('/generate');
    expect(JSON.parse(config.data)).toEqual({
      prompt: 'A panorama', negPrompt: '', provider: 'test-provider', model: 'test-image',
      style: 'default', customAspectRatio: ratio, quality: 'hd',
      // 底层 API 保留显式 seed 兼容调用；常规界面不提交固定种子。
      seed: 123,
    });
  });

  it.each(['0:1', '4:1', '1:4', '1001:1000', '1.5:1', '21:9\n', ''])('rejects invalid custom ratio %j before sending a request', ratio => {
    expect(() => api.generate({ ...request, customAspectRatio: ratio })).toThrow('自定义比例');
    expect(adapter).not.toHaveBeenCalled();
  });

  it('rejects simultaneous custom and fixed ratios instead of silently choosing one', () => {
    expect(() => api.generate({ ...request, aspectRatio: '16:9', customAspectRatio: '21:9' })).toThrow('请选择固定比例或自定义比例');
    expect(adapter).not.toHaveBeenCalled();
  });
});
