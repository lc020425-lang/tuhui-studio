import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ folders: vi.fn(), images: vi.fn(), groups: vi.fn(), favorite: vi.fn(), create: vi.fn(), update: vi.fn(), dissolve: vi.fn() }));
vi.mock('../src/api', () => ({ getGalleryFolders: api.folders, getGallery: api.images, getGalleryGroups: api.groups, toggleFavorite: api.favorite, createGalleryGroup: api.create, updateGalleryGroup: api.update, dissolveGalleryGroup: api.dissolve }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
import { GalleryPage } from '../src/pages/GalleryPage';
import { ApplicationProfileContext } from '../src/contexts/ApplicationProfile';
const alice = { ownerId: 'alice-id', ownerName: 'alice', imageCount: 27, isMine: true };
const bob = { ownerId: 'bob-id', ownerName: 'bob', imageCount: 3, isMine: false };
const picture = (id: string, prompt: string) => ({ id, prompt, style: 'default', width: 1024, height: 1024, imageUrl: '/images/' + id + '.png', thumbnailUrl: '/images/' + id + '.webp', provider: 'fixture', createdAt: new Date().toISOString(), lifecycle: 'kept', kept: true, keptAt: null, galleryGroupId: null, ownerName: 'alice', isMine: true, isFavorite: false });
beforeEach(() => {
  vi.resetAllMocks();
  api.folders.mockResolvedValue({ folders: [alice, bob], total: 30 });
  api.images.mockResolvedValue({ items: [picture('a1', 'alice 的杯子')], total: 1, nextCursor: null });
  api.groups.mockResolvedValue([]);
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
    expect(screen.queryByRole('button', { name: '选择图片', exact: true })).not.toBeInTheDocument();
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
    expect(screen.queryByRole('button', { name: '选择图片', exact: true })).not.toBeInTheDocument();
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
