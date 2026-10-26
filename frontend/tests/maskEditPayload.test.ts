import type * as ActualAxios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('axios', async original => {
  const axios = await original<typeof ActualAxios>();
  return { ...axios, default: { ...axios.default, create: () => ({ post: http.post, interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }) } };
});
import { generate } from '../src/api';
const payload = { provider: 'custom-test', model: 'qa-image', prompt: '修改选区', sourceImage: 'data:image/png;base64,c291cmNl', mask: 'data:image/png;base64,bWFzaw==' };
beforeEach(() => { http.post.mockReset().mockResolvedValue({ data: { id: 'task', pending: true } }); });
describe('actual generation HTTP payload', () => {
  it.each(['guided', 'native'] as const)('retains %s mode after request normalization', async maskMode => {
    await generate({ ...payload, maskMode, customAspectRatio: '4:5' });
    expect(http.post.mock.calls[0][1]).toMatchObject({ ...payload, maskMode, customAspectRatio: '4:5' });
  });
  it('keeps legacy native-mask calls without inventing a guided mode', async () => {
    await generate(payload);
    expect(http.post.mock.calls[0][1]).not.toHaveProperty('maskMode');
  });
  it('rejects a guided-mode call missing its mask before any HTTP request', () => {
    expect(() => generate({ ...payload, mask: undefined, maskMode: 'guided' })).toThrow('Mask');
    expect(http.post).not.toHaveBeenCalled();
  });
});
