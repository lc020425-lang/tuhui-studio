import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ folders: vi.fn(), gallery: vi.fn(), assets: vi.fn(), groups: vi.fn() }));
vi.mock('../src/api', () => ({ getGalleryFolders: api.folders, getGallery: api.gallery, getMyAssets: api.assets, getGalleryGroups: api.groups, getGalleryVideos: vi.fn(), getGalleryStudy: vi.fn(), toggleFavorite: vi.fn(), createGalleryGroup: vi.fn(), updateGalleryGroup: vi.fn(), dissolveGalleryGroup: vi.fn() }));
vi.mock('../src/components/layout/PageToolbar', () => ({ PageToolbar: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../src/components/common/ImageLightbox', () => ({ ImageLightbox: () => null }));
vi.mock('../src/components/workspace/AssetActions', () => ({ AssetActions: () => null }));
import { GalleryPage } from '../src/pages/GalleryPage';
beforeEach(() => { vi.resetAllMocks(); api.folders.mockResolvedValue({ folders: [{ ownerId: 'u', ownerName: '本人', imageCount: 0, isMine: true }], total: 0 }); api.groups.mockResolvedValue([]); api.gallery.mockResolvedValue({ items: [], total: 0, nextCursor: null }); api.assets.mockResolvedValue({ items: [], total: 0, nextCursor: null }); });
afterEach(cleanup);
describe('画廊组合筛选与本人保留', () => {
  it('高级筛选默认收起，展开后可操作，收起保留已选条件', async () => {
    render(<GalleryPage />);
    const panel = screen.getByLabelText('资产组合筛选');
    const toggle = screen.getByRole('button', { name: '筛选', exact: true });
    expect(panel).toHaveAttribute('hidden');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(panel).not.toHaveAttribute('hidden');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.change(screen.getByLabelText('模型筛选'), { target: { value: 'fixture-model' } });
    await waitFor(() => expect(api.folders).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'fixture-model' })));
    fireEvent.click(toggle);
    expect(panel).toHaveAttribute('hidden');
    expect(screen.getByLabelText('模型筛选')).toHaveValue('fixture-model');
    expect(screen.getByLabelText('1 项高级筛选')).toHaveTextContent('1');
    expect(screen.getByText('已应用 1 项筛选')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选', exact: true }));
    await waitFor(() => expect(api.folders).toHaveBeenLastCalledWith(expect.objectContaining({ model: undefined })));
    expect(screen.getByLabelText('模型筛选')).toHaveValue('');
  });

  it('组合提示词、标签、模型、日期后传递同一查询', async () => {
    render(<GalleryPage />);
    fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }));
    fireEvent.change(screen.getByLabelText('标签筛选'), { target: { value: '产品' } });
    fireEvent.change(screen.getByLabelText('模型筛选'), { target: { value: 'fixture-model' } });
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-10-29' } });
    fireEvent.change(screen.getByLabelText('搜索提示词'), { target: { value: '陶瓷杯' } });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    await waitFor(() => expect(api.folders).toHaveBeenLastCalledWith(expect.objectContaining({ tag: '产品', model: 'fixture-model', createdFrom: '2026-10-01', createdTo: '2026-10-29', prompt: '陶瓷杯' })));
  });
  it('一次清除组合筛选并保留本人保留视图', async () => {
    render(<GalleryPage />);
    fireEvent.click(screen.getByRole('button', { name: '本人保留' }));
    fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }));
    fireEvent.change(screen.getByLabelText('搜索提示词'), { target: { value: '陶瓷杯' } });
    fireEvent.change(screen.getByLabelText('标签筛选'), { target: { value: '产品' } });
    fireEvent.change(screen.getByLabelText('模型筛选'), { target: { value: 'fixture-model' } });
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-10-29' } });
    fireEvent.change(screen.getByLabelText('资产状态'), { target: { value: 'active' } });
    fireEvent.click(screen.getByRole('button', { name: '仅看收藏' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    fireEvent.click(screen.getByRole('button', { name: '清除筛选', exact: true }));
    for (const label of ['搜索提示词', '标签筛选', '模型筛选', '开始日期', '结束日期', '资产状态']) {
      expect(screen.getByLabelText(label)).toHaveValue('');
    }
    expect(screen.getByRole('button', { name: '本人保留' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '仅看收藏' })).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(api.assets).toHaveBeenLastCalledWith(expect.objectContaining({
      search: undefined, tag: undefined, model: undefined, createdFrom: undefined, createdTo: undefined, lifecycle: undefined, favorite: undefined,
    })));
  });

  it('本人保留使用既有资产接口且明确公共窗口', async () => {
    render(<GalleryPage />);
    fireEvent.click(screen.getByRole('button', { name: '本人保留' }));
    await waitFor(() => expect(api.assets).toHaveBeenCalled());
    expect(screen.getByText(/每 3 天清理一次完成超过 3 天的未收藏图片/)).toBeInTheDocument();
    expect(api.gallery).not.toHaveBeenCalled();
  });
});
