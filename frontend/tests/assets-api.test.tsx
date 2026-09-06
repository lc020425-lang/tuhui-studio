import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { appendAssetVersion, getAssetBlob, listAssets, recycleAsset, updateAsset, uploadAsset } from '../src/features/assets/api';
import type { AssetVersionDTO } from '../src/features/assets/types';
vi.mock('../src/api', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
const assetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const file = new File(['image'], 'product.png', { type: 'image/png' });
const version: AssetVersionDTO = { id, assetId, number: 1, name: '产品', description: '', mime: 'image/png', width: 1, height: 1, bytes: 5, checksum: 'fixture', createdById: 'owner', createdAt: '2026-09-06T00:00:00Z', previewPath: `/api/assets/${assetId}/versions/${id}/preview`, contentPath: `/api/assets/${assetId}/versions/${id}/content` };
beforeEach(() => { for (const method of [api.get, api.post, api.patch, api.delete]) vi.mocked(method).mockReset().mockResolvedValue({ data: {} }); });
describe('formal asset shared-client contract', () => {
  it('sends server search and paging with an AbortSignal', async () => {
    const signal = new AbortController().signal;
    await listAssets({ search: '水杯', page: 2, pageSize: 20 }, signal);
    expect(api.get).toHaveBeenCalledWith('/assets', { params: { search: '水杯', page: 2, pageSize: 20 }, signal });
  });
  it('uploads multipart with exactly one file and no base64 or actor credentials', async () => {
    const signal = new AbortController().signal;
    await uploadAsset({ name: '产品', description: '', visibility: 'private' }, file, signal);
    const [path, form, config] = vi.mocked(api.post).mock.calls[0];
    expect(path).toBe('/assets'); expect(form).toBeInstanceOf(FormData);
    if (!(form instanceof FormData)) throw new Error('Expected a multipart form');
    expect([...form.keys()].sort()).toEqual(['description', 'file', 'name', 'visibility']);
    expect(form.get('file')).toBe(file); expect(form.get('visibility')).toBe('private');
    expect(config).toEqual({ signal }); // Axios/browser must supply the multipart boundary.
  });
  it('appends only a file and uses PATCH / DELETE for metadata / soft recycle', async () => {
    const signal = new AbortController().signal;
    await appendAssetVersion(assetId, file, signal);
    const form = vi.mocked(api.post).mock.calls[0][1];
    if (!(form instanceof FormData)) throw new Error('Expected a multipart form');
    expect([...form.keys()]).toEqual(['file']);
    await updateAsset(assetId, { name: '新名称', description: '', visibility: 'private' }, signal);
    expect(api.patch).toHaveBeenCalledWith(`/assets/${assetId}`, { name: '新名称', description: '', visibility: 'private' }, { signal });
    await recycleAsset(assetId, signal);
    expect(api.delete).toHaveBeenCalledWith(`/assets/${assetId}`, { signal });
  });
  it('fetches protected blobs through the shared client without duplicating /api', async () => {
    const signal = new AbortController().signal;
    const blob = new Blob(['image'], { type: 'image/png' }); vi.mocked(api.get).mockResolvedValue({ data: blob });
    expect(await getAssetBlob(version, 'content', signal)).toBe(blob);
    expect(api.get).toHaveBeenCalledWith(`/assets/${assetId}/versions/${id}/content`, { responseType: 'blob', signal });
  });
  it('refuses an unrelated/absolute content URL rather than forwarding bearer credentials', async () => {
    await expect(getAssetBlob({ ...version, contentPath: 'https://example.invalid/image' }, 'content', new AbortController().signal)).rejects.toThrow(/路径/);
    expect(api.get).not.toHaveBeenCalled();
  });
  it('rejects path-segment identifiers before constructing an authenticated request', async () => {
    await expect(getAssetBlob({ ...version, assetId: '..', contentPath: `/api/assets/../versions/${id}/content` }, 'content', new AbortController().signal)).rejects.toThrow(/标识/);
    expect(api.get).not.toHaveBeenCalled();
  });
  it('does not treat an HTML/login response as a usable image', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: new Blob(['login'], { type: 'text/html' }) });
    await expect(getAssetBlob(version, 'preview', new AbortController().signal)).rejects.toThrow(/图片/);
  });
});
