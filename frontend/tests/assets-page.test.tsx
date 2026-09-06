import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AssetsPage } from '../src/pages/AssetsPage';
import { useUserStore } from '../src/store';
import * as assetsApi from '../src/features/assets/api';
import type { AssetDTO, AssetListDTO, AssetVersionDTO } from '../src/features/assets/types';

vi.mock('../src/features/assets/api', () => ({
  listAssets: vi.fn(), getAsset: vi.fn(), uploadAsset: vi.fn(), updateAsset: vi.fn(),
  appendAssetVersion: vi.fn(), recycleAsset: vi.fn(), getAssetBlob: vi.fn(), listAssetProjects: vi.fn(),
}));

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const assetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const versionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const oldVersionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const projectId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const permissions = { canUseWorkspace: true, canUseGallery: true, canUseProductTools: false, canUseProductSuite: false, canUseSharedPresets: false };
const version = (id = versionId, number = 2): AssetVersionDTO => ({
  id, assetId, number, name: '原始名称', description: '上传时说明', mime: 'image/png', width: 800, height: 600,
  bytes: 2048, checksum: 'test-checksum', createdById: owner, createdAt: '2026-09-06T00:00:00.000Z',
  contentPath: `/api/assets/${assetId}/versions/${id}/content`, previewPath: `/api/assets/${assetId}/versions/${id}/preview`,
});
const asset = (patch: Partial<AssetDTO> = {}): AssetDTO => ({
  id: assetId, name: '产品正面', description: '真实产品图', visibility: 'private', ownerId: owner, createdById: owner,
  projectId: null, schemeId: null, createdAt: '2026-09-06T00:00:00.000Z', updatedAt: '2026-09-06T00:00:00.000Z',
  versions: [version(), version(oldVersionId, 1)], ...patch,
});
const page = (items: AssetDTO[] = [asset()], current = 1, hasMore = false): AssetListDTO => ({ items, page: current, pageSize: 20, hasMore });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
let urlCounter = 0;

beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
  if (!originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
});
afterAll(() => {
  for (const [target, name, descriptor] of [[URL, 'createObjectURL', originalCreate], [URL, 'revokeObjectURL', originalRevoke], [HTMLElement.prototype, 'scrollIntoView', originalScroll]] as const) {
    if (descriptor) Object.defineProperty(target, name, descriptor); else Reflect.deleteProperty(target, name);
  }
});
beforeEach(() => {
  Object.values(assetsApi).forEach(method => vi.mocked(method).mockReset());
  createObjectURL.mockReset().mockImplementation(() => `blob:formal-asset-${++urlCounter}`);
  revokeObjectURL.mockReset();
  useUserStore.setState({ userId: owner, token: 'test-owner-token', permissions });
  vi.mocked(assetsApi.listAssets).mockResolvedValue(page());
  vi.mocked(assetsApi.getAsset).mockResolvedValue(asset());
  vi.mocked(assetsApi.getAssetBlob).mockResolvedValue(new Blob(['test image'], { type: 'image/webp' }));
  vi.mocked(assetsApi.listAssetProjects).mockResolvedValue({ items: [{ id: projectId, name: '水杯', sku: 'CUP-1' }], hasMore: false });
  vi.mocked(assetsApi.uploadAsset).mockResolvedValue(asset({ name: '新素材' }));
  vi.mocked(assetsApi.updateAsset).mockResolvedValue(asset({ name: '更新名称' }));
  vi.mocked(assetsApi.appendAssetVersion).mockResolvedValue(asset({ versions: [version('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 3), version(), version(oldVersionId, 1)] }));
  vi.mocked(assetsApi.recycleAsset).mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); useUserStore.setState({ userId: null, token: null, permissions: null }); });
function mount() { return render(<MemoryRouter><AssetsPage /></MemoryRouter>); }
async function openDetails(name = '产品正面') {
  const trigger = await screen.findByRole('button', { name: `查看${name}` });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: '素材详情' });
  await within(dialog).findByRole('combobox', { name: '文件版本' });
  return dialog;
}
async function choose(label: string, option: string, root: HTMLElement = document.body) {
  fireEvent.keyDown(within(root).getByRole('combobox', { name: label }), { key: 'ArrowDown' });
  fireEvent.keyDown(await screen.findByRole('option', { name: option }), { key: 'Enter' });
}
function attach(root: HTMLElement, file = new File(['image'], 'photo.png', { type: 'image/png' })) {
  fireEvent.change(within(root).getByLabelText('图片文件'), { target: { files: [file] } });
}

describe('formal asset library', () => {
  it('shows server assets and authenticated blob thumbnails without pretending history was imported', async () => {
    mount();
    const image = await screen.findByRole('img', { name: '产品正面预览' });
    expect(image.getAttribute('src')).toMatch(/^blob:/);
    expect(assetsApi.getAssetBlob).toHaveBeenCalledWith(expect.objectContaining({ id: versionId }), 'preview', expect.any(AbortSignal));
    expect(screen.getByRole('link', { name: '查看历史图库' })).toHaveAttribute('href', '/gallery');
    expect(screen.queryByRole('button', { name: /生成|用于创作|引用到创作/ })).not.toBeInTheDocument();
    expect(screen.getByText(/历史图片不会自动转为正式素材/)).toBeInTheDocument();
  });

  it('uploads one file with a private default and refreshes the server list after success', async () => {
    vi.mocked(assetsApi.listAssets).mockResolvedValueOnce(page([])).mockResolvedValue(page([asset({ name: '新素材' })]));
    mount(); await screen.findByText('暂无正式素材');
    const opener = screen.getByRole('button', { name: '上传素材' });
    fireEvent.click(opener); // Deliberately do not focus first: CUA clicks can leave body active.
    const dialog = screen.getByRole('dialog', { name: '上传素材' });
    expect(within(dialog).getByRole('combobox', { name: '可见范围' })).toHaveTextContent('私有');
    fireEvent.change(within(dialog).getByRole('textbox', { name: '素材名称' }), { target: { value: '新素材' } });
    attach(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: '保存素材' }));
    await waitFor(() => expect(assetsApi.uploadAsset).toHaveBeenCalledWith(expect.objectContaining({ name: '新素材', description: '', visibility: 'private' }), expect.any(File), expect.any(AbortSignal)));
    await screen.findByRole('button', { name: '查看新素材' });
    expect(assetsApi.listAssets).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('accepts explicit internal visibility and an actual project selection', async () => {
    mount(); await screen.findByRole('button', { name: '查看产品正面' });
    fireEvent.click(screen.getByRole('button', { name: '上传素材' }));
    const dialog = screen.getByRole('dialog', { name: '上传素材' });
    await waitFor(() => expect(assetsApi.listAssetProjects).toHaveBeenCalled());
    fireEvent.change(within(dialog).getByRole('textbox', { name: '素材名称' }), { target: { value: '项目素材' } });
    await choose('可见范围', '内部共享', dialog);
    await choose('所属项目（可选）', 'CUP-1 · 水杯', dialog);
    attach(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: '保存素材' }));
    await waitFor(() => expect(assetsApi.uploadAsset).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'internal', projectId }), expect.any(File), expect.any(AbortSignal)));
  });

  it.each([
    ['不支持的格式', () => new File(['svg'], 'x.svg', { type: 'image/svg+xml' })],
    ['大于 5 MiB', () => new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' })],
  ])('rejects %s before uploading', async (_label, makeFile) => {
    mount(); fireEvent.click(screen.getByRole('button', { name: '上传素材' }));
    const dialog = screen.getByRole('dialog', { name: '上传素材' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '素材名称' }), { target: { value: '素材' } });
    attach(dialog, makeFile());
    fireEvent.click(within(dialog).getByRole('button', { name: '保存素材' }));
    expect(assetsApi.uploadAsset).not.toHaveBeenCalled();
    expect(within(dialog).getAllByRole('alert').some(alert => /PNG|5 MiB/.test(alert.textContent || ''))).toBe(true);
  });

  it('keeps metadata controlled and updates only from an owner mutation response', async () => {
    const saving = deferred<AssetDTO>(); vi.mocked(assetsApi.updateAsset).mockReturnValue(saving.promise);
    mount(); const detail = await openDetails();
    fireEvent.click(within(detail).getByRole('button', { name: '编辑信息' }));
    const editor = screen.getByRole('dialog', { name: '编辑素材信息' });
    const name = within(editor).getByRole('textbox', { name: '素材名称' });
    expect(name).toHaveValue('产品正面');
    fireEvent.change(name, { target: { value: '更新名称' } });
    fireEvent.click(within(editor).getByRole('button', { name: '保存信息' }));
    expect(within(editor).getByRole('button', { name: '保存信息' })).toBeDisabled();
    expect(name).toHaveValue('更新名称');
    expect(assetsApi.updateAsset).toHaveBeenCalledWith(assetId, { name: '更新名称', description: '真实产品图', visibility: 'private' }, expect.any(AbortSignal));
    vi.mocked(assetsApi.getAsset).mockResolvedValue(asset({ name: '更新名称' }));
    await act(async () => saving.resolve(asset({ name: '更新名称' })));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑素材信息' })).not.toBeInTheDocument());
    expect(within(screen.getByRole('dialog', { name: '素材详情' })).getByText('更新名称')).toBeInTheDocument();
  });

  it('retains edited fields after a metadata conflict, without silently retrying a write', async () => {
    vi.mocked(assetsApi.updateAsset).mockRejectedValue({ response: { status: 409 } });
    mount(); const detail = await openDetails();
    fireEvent.click(within(detail).getByRole('button', { name: '编辑信息' }));
    const editor = screen.getByRole('dialog', { name: '编辑素材信息' });
    fireEvent.change(within(editor).getByRole('textbox', { name: '素材名称' }), { target: { value: '保留我的草稿' } });
    fireEvent.click(within(editor).getByRole('button', { name: '保存信息' }));
    expect(await within(editor).findByRole('alert')).toHaveTextContent('冲突');
    expect(within(editor).getByRole('textbox', { name: '素材名称' })).toHaveValue('保留我的草稿');
    expect(assetsApi.updateAsset).toHaveBeenCalledTimes(1);
    expect(assetsApi.listAssets).toHaveBeenCalledTimes(1);
  });

  it('ignores a submitted upload response after the actor switches', async () => {
    const pending = deferred<AssetDTO>(); vi.mocked(assetsApi.uploadAsset).mockReturnValue(pending.promise);
    mount(); await screen.findByRole('button', { name: '查看产品正面' });
    fireEvent.click(screen.getByRole('button', { name: '上传素材' }));
    const dialog = screen.getByRole('dialog', { name: '上传素材' });
    attach(dialog); fireEvent.change(within(dialog).getByRole('textbox', { name: '素材名称' }), { target: { value: '旧账号上传' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存素材' }));
    await waitFor(() => expect(assetsApi.uploadAsset).toHaveBeenCalled());
    const signal = vi.mocked(assetsApi.uploadAsset).mock.calls[0][2];
    vi.mocked(assetsApi.listAssets).mockResolvedValue(page([asset({ name: '新账号素材', ownerId: other })]));
    act(() => useUserStore.setState({ userId: other, token: 'second-test-token' }));
    await screen.findByRole('button', { name: '查看新账号素材' });
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(asset({ name: '旧账号上传' })));
    expect(screen.queryByText(/已保存素材/)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(assetsApi.listAssets).toHaveBeenCalledTimes(2);
  });

  it('keeps upload available without project association when the optional project API is forbidden', async () => {
    vi.mocked(assetsApi.listAssetProjects).mockRejectedValue({ response: { status: 403 } });
    mount(); fireEvent.click(screen.getByRole('button', { name: '上传素材' }));
    const dialog = screen.getByRole('dialog', { name: '上传素材' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('仍可选择不关联项目');
    attach(dialog); fireEvent.change(within(dialog).getByRole('textbox', { name: '素材名称' }), { target: { value: '独立素材' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存素材' }));
    await waitFor(() => expect(assetsApi.uploadAsset).toHaveBeenCalled());
    expect(vi.mocked(assetsApi.uploadAsset).mock.calls[0][0]).not.toHaveProperty('projectId');
  });

  it('rejects multi-file input and empty files without creating an asset', async () => {
    mount(); fireEvent.click(screen.getByRole('button', { name: '上传素材' }));
    const dialog = screen.getByRole('dialog', { name: '上传素材' });
    const input = within(dialog).getByLabelText('图片文件');
    const file = new File(['image'], 'one.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file, file] } });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('一次只能上传一张图片');
    attach(dialog, new File([], 'empty.png', { type: 'image/png' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('不能为空');
    expect(assetsApi.uploadAsset).not.toHaveBeenCalled();
  });

  it('lists immutable version snapshots, switches the protected preview and revokes its old URL', async () => {
    mount(); const detail = await openDetails();
    const image = await within(detail).findByRole('img', { name: '产品正面 · v2' });
    const firstUrl = image.getAttribute('src');
    await choose('文件版本', 'v1 · 原始名称', detail);
    const oldImage = await within(detail).findByRole('img', { name: '产品正面 · v1' });
    expect(oldImage.getAttribute('src')).toMatch(/^blob:/);
    expect(oldImage.getAttribute('src')).not.toBe(firstUrl);
    expect(assetsApi.getAssetBlob).toHaveBeenCalledWith(expect.objectContaining({ id: oldVersionId }), 'content', expect.any(AbortSignal));
    expect(revokeObjectURL).toHaveBeenCalledWith(firstUrl);
    expect(within(detail).getByText('上传时说明')).toBeInTheDocument();
  });

  it('appends a file version without replacing history', async () => {
    mount(); const detail = await openDetails();
    fireEvent.click(within(detail).getByRole('button', { name: '添加版本' }));
    const editor = screen.getByRole('dialog', { name: '添加文件版本' }); attach(editor);
    const updated = asset({ versions: [version('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 3), version(), version(oldVersionId, 1)] });
    vi.mocked(assetsApi.getAsset).mockResolvedValue(updated);
    fireEvent.click(within(editor).getByRole('button', { name: '保存新版本' }));
    await waitFor(() => expect(assetsApi.appendAssetVersion).toHaveBeenCalledWith(assetId, expect.any(File), expect.any(AbortSignal)));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '添加文件版本' })).not.toBeInTheDocument());
    const selector = screen.getByRole('combobox', { name: '文件版本' });
    expect(selector).toHaveTextContent('v3');
    fireEvent.keyDown(selector, { key: 'ArrowDown' });
    expect(await screen.findByRole('option', { name: 'v1 · 原始名称' })).toBeInTheDocument();
  });

  it('downloads authenticated bytes rather than navigating to a protected URL', async () => {
    let downloaded = '';
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloaded = this.href; expect(this.download).toMatch(/v2\.png$/); });
    const { unmount } = mount(); const detail = await openDetails();
    fireEvent.click(within(detail).getByRole('button', { name: '下载原文件' }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(downloaded).toMatch(/^blob:/);
    unmount(); expect(revokeObjectURL).toHaveBeenCalledWith(downloaded);
  });

  it('does not remove a referenced asset when recycling is rejected', async () => {
    vi.mocked(assetsApi.recycleAsset).mockRejectedValue({ response: { status: 409 } });
    mount(); const detail = await openDetails();
    fireEvent.click(within(detail).getByRole('button', { name: '回收素材' }));
    const confirmation = screen.getByRole('dialog', { name: '回收素材' });
    fireEvent.click(within(confirmation).getByRole('button', { name: '确认回收' }));
    await within(confirmation).findByRole('alert');
    expect(confirmation).toHaveTextContent(/引用|冲突/);
    expect(screen.getByRole('dialog', { name: '回收素材' })).toBeInTheDocument();
    expect(assetsApi.listAssets).toHaveBeenCalledTimes(1);
    fireEvent.click(within(confirmation).getByRole('button', { name: '关闭对话框' }));
    expect(screen.getByRole('dialog', { name: '素材详情' })).toHaveTextContent('产品正面');
  });

  it('refreshes from the server only after successful soft recycling', async () => {
    mount(); const detail = await openDetails();
    fireEvent.click(within(detail).getByRole('button', { name: '回收素材' }));
    vi.mocked(assetsApi.listAssets).mockResolvedValue(page([]));
    fireEvent.click(within(screen.getByRole('dialog', { name: '回收素材' })).getByRole('button', { name: '确认回收' }));
    await screen.findByText('暂无正式素材');
    expect(screen.queryByRole('button', { name: '查看产品正面' })).not.toBeInTheDocument();
    expect(assetsApi.recycleAsset).toHaveBeenCalledWith(assetId, expect.any(AbortSignal));
  });

  it('hides owner operations and the legacy gallery link when permissions do not allow them', async () => {
    useUserStore.setState({ permissions: { ...permissions, canUseGallery: false } });
    vi.mocked(assetsApi.listAssets).mockResolvedValue(page([asset({ ownerId: other, visibility: 'internal' })]));
    vi.mocked(assetsApi.getAsset).mockResolvedValue(asset({ ownerId: other, visibility: 'internal' }));
    mount(); const detail = await openDetails();
    expect(screen.queryByRole('link', { name: '查看历史图库' })).not.toBeInTheDocument();
    for (const name of ['编辑信息', '添加版本', '回收素材']) expect(within(detail).queryByRole('button', { name })).not.toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: '下载原文件' })).toBeInTheDocument();
  });

  it('uses server search and pagination, discarding an older search response', async () => {
    const slow = deferred<AssetListDTO>();
    vi.mocked(assetsApi.listAssets).mockImplementation(async query => query.search === '旧搜索' ? slow.promise : page([asset({ name: query.search || '产品正面' })], query.page, true));
    mount(); await screen.findByRole('button', { name: '查看产品正面' });
    const input = screen.getByRole('searchbox', { name: '搜索素材' });
    fireEvent.change(input, { target: { value: '旧搜索' } }); fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    await waitFor(() => expect(assetsApi.listAssets).toHaveBeenCalledWith(expect.objectContaining({ search: '旧搜索', page: 1 }), expect.any(AbortSignal)));
    const oldSignal = vi.mocked(assetsApi.listAssets).mock.calls.at(-1)![1];
    fireEvent.change(input, { target: { value: '新搜索' } }); fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    await screen.findByRole('button', { name: '查看新搜索' });
    expect(oldSignal.aborted).toBe(true);
    await act(async () => slow.resolve(page([asset({ name: '过期数据' })])));
    expect(screen.queryByRole('button', { name: '查看过期数据' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(assetsApi.listAssets).toHaveBeenCalledWith(expect.objectContaining({ page: 2, search: '新搜索' }), expect.any(AbortSignal)));
  });

  it('clears the prior actor immediately, aborts its requests and ignores late responses', async () => {
    const slow = deferred<AssetListDTO>(); vi.mocked(assetsApi.listAssets).mockReturnValueOnce(slow.promise).mockResolvedValue(page([asset({ name: '新用户素材', ownerId: other })]));
    mount(); await waitFor(() => expect(assetsApi.listAssets).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(assetsApi.listAssets).mock.calls[0][1];
    act(() => useUserStore.setState({ userId: other, token: 'test-other-token' }));
    await screen.findByRole('button', { name: '查看新用户素材' });
    expect(signal.aborted).toBe(true);
    await act(async () => slow.resolve(page([asset({ name: '旧用户私有素材' })])));
    expect(screen.queryByText('旧用户私有素材')).not.toBeInTheDocument();
  });

  it('ignores a closed selection response and revokes all blob URLs on token change/unmount', async () => {
    const slow = deferred<AssetDTO>(); vi.mocked(assetsApi.getAsset).mockReturnValueOnce(slow.promise).mockResolvedValue(asset({ name: '重新选择' }));
    const { unmount } = mount(); await screen.findByRole('img', { name: '产品正面预览' });
    const thumbnail = screen.getByRole('img').getAttribute('src');
    fireEvent.click(screen.getByRole('button', { name: '查看产品正面' }));
    const dialog = await screen.findByRole('dialog', { name: '素材详情' });
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭对话框' }));
    await openDetails();
    await act(async () => slow.resolve(asset({ name: '旧详情' })));
    expect(screen.queryByText('旧详情')).not.toBeInTheDocument();
    act(() => useUserStore.setState({ token: 'test-refreshed-token' }));
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith(thumbnail));
    unmount();
    for (const result of createObjectURL.mock.results) expect(revokeObjectURL).toHaveBeenCalledWith(result.value);
  });

  it('does not allocate object URLs for a late aborted blob response', async () => {
    const slow = deferred<Blob>(); vi.mocked(assetsApi.getAssetBlob).mockReturnValue(slow.promise);
    const { unmount } = mount(); await waitFor(() => expect(assetsApi.getAssetBlob).toHaveBeenCalled());
    unmount(); await act(async () => slow.resolve(new Blob(['old'], { type: 'image/png' })));
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('offers retry after a list error and reloads immutable versions after reconnect', async () => {
    vi.mocked(assetsApi.listAssets).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(page());
    mount(); const error = await screen.findByRole('alert'); expect(error).toHaveTextContent(/连接|加载/);
    fireEvent.click(within(error).getByRole('button', { name: '重试' }));
    const detail = await openDetails();
    const updated = asset({ versions: [version('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 3), version(), version(oldVersionId, 1)] });
    vi.mocked(assetsApi.getAsset).mockResolvedValue(updated);
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(assetsApi.getAsset).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(within(detail).getByRole('combobox', { name: '文件版本' }), { key: 'ArrowDown' });
    expect(await screen.findByRole('option', { name: 'v3 · 原始名称' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'v1 · 原始名称' })).toBeInTheDocument();
  });

  it('does not start asset requests for a signed-out or unauthorized user', () => {
    useUserStore.setState({ userId: null, token: null }); const first = mount();
    expect(screen.getByRole('alert')).toHaveTextContent('请先登录');
    expect(assetsApi.listAssets).not.toHaveBeenCalled(); first.unmount();
    useUserStore.setState({ userId: owner, token: 'no-permission-token', permissions: { ...permissions, canUseWorkspace: false, canUseGallery: false } });
    mount(); expect(screen.getByRole('alert')).toHaveTextContent('暂无素材访问权限');
    expect(assetsApi.listAssets).not.toHaveBeenCalled();
  });

  it('restores drawer focus to the actual clicked card button even when body was active', async () => {
    mount(); const trigger = await screen.findByRole('button', { name: '查看产品正面' });
    fireEvent.click(trigger);
    const drawer = await screen.findByRole('dialog', { name: '素材详情' });
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭对话框' }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it.each([404, 410])('shows unavailable/deleted detail for %s without exposing a protected image URL', async status => {
    vi.mocked(assetsApi.getAsset).mockRejectedValue({ response: { status } });
    mount(); fireEvent.click(await screen.findByRole('button', { name: '查看产品正面' }));
    const dialog = screen.getByRole('dialog', { name: '素材详情' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/不存在|回收|不可访问/);
    expect(within(dialog).queryByRole('img')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: '下载原文件' })).not.toBeInTheDocument();
  });
});
