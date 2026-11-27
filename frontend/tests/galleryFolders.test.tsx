import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ folders: vi.fn(), filters: vi.fn(), images: vi.fn(), videos: vi.fn(), groups: vi.fn(), favorite: vi.fn(), create: vi.fn(), update: vi.fn(), dissolve: vi.fn(), download: vi.fn() }));
vi.mock('../src/services/galleryDownloads', () => ({ downloadGalleryMedia: api.download }));
vi.mock('../src/modules/gallery/filters', () => ({ getGalleryFilterOptions: api.filters }));
vi.mock('../src/api', () => ({ getGalleryFolders: api.folders, getGallery: api.images, getGalleryVideos: api.videos, getGalleryGroups: api.groups, toggleFavorite: api.favorite, createGalleryGroup: api.create, updateGalleryGroup: api.update, dissolveGalleryGroup: api.dissolve }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
import { GalleryPage } from '../src/pages/GalleryPage';
import { ApplicationProfileContext } from '../src/contexts/ApplicationProfile';
const alice = { ownerId: 'alice-id', ownerName: 'alice', imageCount: 27, isMine: true };
const bob = { ownerId: 'bob-id', ownerName: 'bob', imageCount: 3, isMine: false };
const picture = (id: string, prompt: string) => ({ id, prompt, style: 'default', width: 1024, height: 1024, imageUrl: '/images/' + id + '.png', thumbnailUrl: '/images/' + id + '.webp', provider: 'fixture', createdAt: new Date().toISOString(), lifecycle: 'kept', kept: true, keptAt: null, galleryGroupId: null, ownerName: 'alice', isMine: true, isFavorite: false });
beforeEach(() => {
  vi.resetAllMocks();
  api.folders.mockResolvedValue({ folders: [alice, bob], total: 30 });
  api.filters.mockResolvedValue({ providers: [] });
  api.images.mockResolvedValue({ items: [picture('a1', 'alice 的杯子')], total: 1, nextCursor: null });
  api.groups.mockResolvedValue([]);
  api.videos.mockResolvedValue({ items: [], total: 0, nextCursor: null });
  api.download.mockResolvedValue(undefined);
});
afterEach(cleanup);
async function openAlice() {
  render(<GalleryPage />);
  fireEvent.click(await screen.findByRole('button', { name: '打开用户文件夹 alice' }));
  await screen.findByRole('button', { name: '查看图片 alice 的杯子' });
}

describe('gallery user folders', () => {
  it('describes the owner-only personal gallery without offering a redundant member filter', async () => {
    api.folders.mockResolvedValue({ folders: [alice], total: 27 });
    render(<ApplicationProfileContext.Provider value={{ edition: 'personal', label: '个人版', teamName: '', legacy: false }}><GalleryPage /></ApplicationProfileContext.Provider>);
    await screen.findByRole('button', { name: '打开用户文件夹 alice' });
    expect(screen.getByRole('heading', { name: '我的文件夹' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '仅看我的' })).not.toBeInTheDocument();
    expect(screen.getByText(/带访问凭据的图片链接仍可供持有链接者查看/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '打开用户文件夹 alice' }));
    expect(await screen.findByRole('button', { name: '查看图片 alice 的杯子' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '我的文件夹' })).toBeInTheDocument();
  });
  it('shows complete user counts before loading any image pages', async () => {
    render(<GalleryPage />);
    const folder = await screen.findByRole('button', { name: '打开用户文件夹 alice' });
    expect(within(folder).getByText('27 张图片')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '打开用户文件夹 bob' })).toBeInTheDocument();
    expect(api.images).not.toHaveBeenCalled();
    expect(api.groups).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '选择作品', exact: true })).not.toBeInTheDocument();
  });

  it('loads the selected owner, preserves pagination and returns to the folder list', async () => {
    api.images.mockResolvedValueOnce({ items: [picture('a1', 'alice 的杯子')], total: 2, nextCursor: 'a1' }).mockResolvedValueOnce({ items: [picture('a2', 'alice 的水壶')], total: 2, nextCursor: null });
    await openAlice();
    expect(api.images).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'alice-id', limit: 20, cursor: undefined }));
    expect(api.groups).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'alice-id' }));
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    await screen.findByRole('button', { name: '查看图片 alice 的水壶' });
    expect(api.images).toHaveBeenLastCalledWith(expect.objectContaining({ ownerId: 'alice-id', cursor: 'a1' }));
    expect(screen.getByRole('button', { name: '查看图片 alice 的杯子' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '全部用户' }));
    await screen.findByRole('button', { name: '打开用户文件夹 alice' });
    expect(screen.queryByRole('button', { name: '查看图片 alice 的杯子' })).not.toBeInTheDocument();
  });

  it('keeps existing image groups inside a user folder', async () => {
    const img = picture('a3', '已有图组图片');
    api.groups.mockResolvedValue([{ id: 'group', name: '已有商品图组', coverImageId: img.id, createdAt: img.createdAt, updatedAt: img.createdAt, imageCount: 1, isMine: true, cover: img, images: [img] }]);
    await openAlice();
    fireEvent.click(await screen.findByRole('button', { name: '展开图组 已有商品图组' }));
    expect(await screen.findByRole('dialog', { name: '图组 已有商品图组' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查看图片 已有图组图片' })).toBeInTheDocument();
  });

  it('ignores an older user response after switching folders', async () => {
    let resolveAlice!: (value: unknown) => void;
    api.images.mockImplementation(({ ownerId }) => ownerId === 'alice-id' ? new Promise(resolve => { resolveAlice = resolve; }) : Promise.resolve({ items: [picture('b1', 'bob 的图片')], total: 1, nextCursor: null }));
    render(<GalleryPage />);
    fireEvent.click(await screen.findByRole('button', { name: '打开用户文件夹 alice' }));
    await waitFor(() => expect(api.images).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '全部用户' }));
    fireEvent.click(await screen.findByRole('button', { name: '打开用户文件夹 bob' }));
    await screen.findByRole('button', { name: '查看图片 bob 的图片' });
    await act(async () => resolveAlice({ items: [picture('a1', '迟到的 alice 图片')], total: 1, nextCursor: null }));
    expect(screen.queryByRole('button', { name: '查看图片 迟到的 alice 图片' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '选择作品', exact: true })).toBeInTheDocument();
  });

  it('selects and downloads visible public images in another user folder without permitting group edits', async () => {
    api.images.mockResolvedValue({ items: [{ ...picture('b1', 'bob 的图片'), isMine: false, ownerName: 'bob' }], total: 1, nextCursor: null });
    render(<GalleryPage />);
    fireEvent.click(await screen.findByRole('button', { name: '打开用户文件夹 bob' }));
    await screen.findByRole('button', { name: '查看图片 bob 的图片' });
    fireEvent.click(screen.getByRole('button', { name: '选择作品', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '选择图片 bob 的图片' }));
    fireEvent.click(screen.getByRole('button', { name: '下载选中（1）' }));
    await waitFor(() => expect(api.download).toHaveBeenCalledWith([{ id: 'b1', url: '/images/b1.png', kind: 'image' }], expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(screen.queryByRole('button', { name: '创建图组' })).not.toBeInTheDocument();
  });

  it('downloads an original image directly without opening its preview', async () => {
    await openAlice();
    fireEvent.click(screen.getByRole('button', { name: '下载图片 alice 的杯子' }));
    await waitFor(() => expect(api.download).toHaveBeenCalledWith([{ id: 'a1', url: '/images/a1.png', kind: 'image' }], expect.any(Object)));
    expect(screen.queryByRole('dialog', { name: '图片预览' })).not.toBeInTheDocument();
  });

  it('selects loaded pages and group members once, clears selection on filter changes', async () => {
    const grouped = { ...picture('a3', '组内图片'), galleryGroupId: 'group' };
    api.groups.mockResolvedValue([{ id: 'group', name: '商品图组', coverImageId: grouped.id, createdAt: grouped.createdAt, updatedAt: grouped.createdAt, imageCount: 1, isMine: true, cover: grouped, images: [grouped] }]);
    await openAlice();
    fireEvent.click(screen.getByRole('button', { name: '选择作品', exact: true }));
    expect(screen.getByRole('button', { name: '下载选中（0）' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '全选已加载作品' }));
    expect(screen.getByRole('button', { name: '创建图组' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '下载选中（2）' }));
    await waitFor(() => expect(api.download).toHaveBeenCalledWith(expect.arrayContaining([{ id: 'a1', url: '/images/a1.png', kind: 'image' }, { id: 'a3', url: '/images/a3.png', kind: 'image' }]), expect.any(Object)));
    fireEvent.click(screen.getByRole('button', { name: '仅看收藏' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /下载选中/ })).not.toBeInTheDocument());
  });

  it('shows video folders, previews videos and downloads selected videos', async () => {
    const video = { id: 'v1', userId: 'alice-id', prompt: '商品旋转视频', videoUrl: '/videos/v1.mp4?access_token=scoped', provider: 'fixture', model: 'test', width: 1280, height: 720, frameRate: 24, numFrames: 120, createdAt: new Date().toISOString(), ownerName: 'alice', isMine: true };
    api.videos.mockResolvedValue({ items: [video], total: 1, nextCursor: null });
    render(<GalleryPage />);
    await screen.findByRole('button', { name: '打开用户文件夹 alice' });
    fireEvent.click(screen.getByRole('button', { name: '视频', exact: true }));
    await waitFor(() => expect(api.folders).toHaveBeenLastCalledWith(expect.objectContaining({ mediaType: 'video' })));
    fireEvent.click(await screen.findByRole('button', { name: '打开用户文件夹 alice' }));
    fireEvent.click(await screen.findByRole('button', { name: '查看视频 商品旋转视频' }));
    expect(await screen.findByRole('dialog', { name: '视频预览' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭视频预览' }));
    fireEvent.click(screen.getByRole('button', { name: '选择作品', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '选择视频 商品旋转视频' }));
    fireEvent.click(screen.getByRole('button', { name: '下载选中（1）' }));
    await waitFor(() => expect(api.download).toHaveBeenCalledWith([{ id: 'v1', url: video.videoUrl, kind: 'video' }], expect.any(Object)));
    expect(screen.queryByRole('button', { name: '仅看收藏' })).not.toBeInTheDocument();
    expect(api.groups).not.toHaveBeenCalled();
  });

  it('aborts in-flight downloads when leaving a folder and allows retry after failure', async () => {
    let signal: AbortSignal | undefined;
    api.download.mockImplementationOnce((_items, options) => { signal = options.signal; return new Promise(() => {}); });
    await openAlice();
    fireEvent.click(screen.getByRole('button', { name: '下载图片 alice 的杯子' }));
    await waitFor(() => expect(signal).toBeDefined());
    expect(screen.getByRole('button', { name: '下载图片 alice 的杯子' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '全部用户' }));
    await waitFor(() => expect(signal?.aborted).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: '打开用户文件夹 alice' }));
    expect(await screen.findByRole('button', { name: '下载图片 alice 的杯子' })).toBeEnabled();
  });

  it('filters folder counts and retries an unavailable folder list', async () => {
    api.folders.mockRejectedValueOnce(new Error('暂时无法读取用户文件夹'));
    render(<GalleryPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法读取用户文件夹');
    fireEvent.click(screen.getByRole('button', { name: '重试加载文件夹' }));
    await screen.findByRole('button', { name: '打开用户文件夹 alice' });
    fireEvent.click(screen.getByRole('button', { name: '仅看收藏' }));
    await waitFor(() => expect(api.folders).toHaveBeenLastCalledWith(expect.objectContaining({ favorite: true })));
    expect(api.images).not.toHaveBeenCalled();
  });
});
