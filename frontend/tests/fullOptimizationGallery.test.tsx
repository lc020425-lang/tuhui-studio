import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ folders: vi.fn(), filters: vi.fn(), gallery: vi.fn(), assets: vi.fn(), groups: vi.fn() }));
vi.mock('../src/modules/gallery/filters', () => ({ getGalleryFilterOptions: api.filters }));
vi.mock('../src/api', () => ({ getGalleryFolders: api.folders, getGallery: api.gallery, getMyAssets: api.assets, getGalleryGroups: api.groups, getGalleryVideos: vi.fn(), getGalleryStudy: vi.fn(), toggleFavorite: vi.fn(), createGalleryGroup: vi.fn(), updateGalleryGroup: vi.fn(), dissolveGalleryGroup: vi.fn() }));
vi.mock('../src/components/layout/PageToolbar', () => ({ PageToolbar: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../src/components/common/ImageLightbox', () => ({ ImageLightbox: () => null }));
vi.mock('../src/components/workspace/AssetActions', () => ({ AssetActions: () => null }));
import { GalleryPage } from '../src/pages/GalleryPage';
const defaultFilterOptions = {
  providers: [
    {
      provider: 'custom-fixture',
      providerLabel: '测试渠道',
      count: 7,
      models: [
        { model: 'fixture-model', count: 5 },
        { model: 'other-model', count: 2 },
      ],
    },
    {
      provider: 'gemini',
      providerLabel: 'Google Gemini',
      count: 3,
      models: [
        { model: 'gemini-2.5-flash-image', count: 3 },
      ],
    },
  ],
};
beforeEach(() => {
  vi.resetAllMocks();
  api.folders.mockResolvedValue({ folders: [{ ownerId: 'u', ownerName: '本人', imageCount: 0, isMine: true }], total: 0 });
  api.filters.mockResolvedValue(defaultFilterOptions);
  api.groups.mockResolvedValue([]);
  api.gallery.mockResolvedValue({ items: [], total: 0, nextCursor: null });
  api.assets.mockResolvedValue({ items: [], total: 0, nextCursor: null });
});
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
    await waitFor(() => expect(within(screen.getByLabelText('模型筛选')).getByRole('option', { name: /fixture-model/ })).toBeInTheDocument());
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

  it('选择渠道后联动过滤对应模型，切换渠道自动清空不匹配模型', async () => {
    render(<GalleryPage />);
    fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }));
    const providerSelect = screen.getByLabelText('渠道筛选');
    const modelSelect = screen.getByLabelText('模型筛选');
    await waitFor(() => expect(within(providerSelect).getByRole('option', { name: '测试渠道 (7)' })).toBeInTheDocument());

    fireEvent.change(providerSelect, { target: { value: 'custom-fixture' } });
    await waitFor(() => expect(api.folders).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'custom-fixture', model: undefined })));
    expect(within(modelSelect).getByRole('option', { name: 'fixture-model (5)' })).toBeInTheDocument();
    expect(within(modelSelect).queryByRole('option', { name: /gemini-2.5-flash-image/ })).toBeNull();

    fireEvent.change(modelSelect, { target: { value: 'fixture-model' } });
    await waitFor(() => expect(api.folders).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'custom-fixture', model: 'fixture-model' })));

    fireEvent.change(providerSelect, { target: { value: 'gemini' } });
    expect(modelSelect).toHaveValue('');
    expect(within(modelSelect).getByRole('option', { name: 'gemini-2.5-flash-image (3)' })).toBeInTheDocument();
    expect(within(modelSelect).queryByRole('option', { name: /fixture-model/ })).toBeNull();
    await waitFor(() => expect(api.folders).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'gemini', model: undefined })));
  });

  it('组合提示词、标签、渠道、模型、日期后传递同一查询', async () => {
    render(<GalleryPage />);
    fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }));
    await waitFor(() => expect(within(screen.getByLabelText('渠道筛选')).getByRole('option', { name: '测试渠道 (7)' })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('渠道筛选'), { target: { value: 'custom-fixture' } });
    fireEvent.change(screen.getByLabelText('标签筛选'), { target: { value: '产品' } });
    fireEvent.change(screen.getByLabelText('模型筛选'), { target: { value: 'fixture-model' } });
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-10-29' } });
    fireEvent.change(screen.getByLabelText('搜索提示词'), { target: { value: '陶瓷杯' } });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    await waitFor(() => expect(api.folders).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'custom-fixture', tag: '产品', model: 'fixture-model', createdFrom: '2026-10-01', createdTo: '2026-10-29', prompt: '陶瓷杯' })));
  });
  it('一次清除组合筛选并保留本人保留视图', async () => {
    render(<GalleryPage />);
    fireEvent.click(screen.getByRole('button', { name: '本人保留' }));
    fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }));
    await waitFor(() => expect(within(screen.getByLabelText('渠道筛选')).getByRole('option', { name: '测试渠道 (7)' })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('搜索提示词'), { target: { value: '陶瓷杯' } });
    fireEvent.change(screen.getByLabelText('渠道筛选'), { target: { value: 'custom-fixture' } });
    fireEvent.change(screen.getByLabelText('标签筛选'), { target: { value: '产品' } });
    fireEvent.change(screen.getByLabelText('模型筛选'), { target: { value: 'fixture-model' } });
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-10-29' } });
    fireEvent.change(screen.getByLabelText('资产状态'), { target: { value: 'active' } });
    fireEvent.click(screen.getByRole('button', { name: '仅看收藏' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    fireEvent.click(screen.getByRole('button', { name: '清除筛选', exact: true }));
    for (const label of ['搜索提示词', '渠道筛选', '标签筛选', '模型筛选', '开始日期', '结束日期', '资产状态']) {
      expect(screen.getByLabelText(label)).toHaveValue('');
    }
    expect(screen.getByRole('button', { name: '本人保留' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '仅看收藏' })).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(api.assets).toHaveBeenLastCalledWith(expect.objectContaining({
      search: undefined, provider: undefined, tag: undefined, model: undefined, createdFrom: undefined, createdTo: undefined, lifecycle: undefined, favorite: undefined,
    })));
  });

  it('本人保留使用既有资产接口且明确公共窗口', async () => {
    render(<GalleryPage />);
    fireEvent.click(screen.getByRole('button', { name: '本人保留' }));
    await waitFor(() => expect(api.assets).toHaveBeenCalled());
    expect(screen.getByText(/公共画廊仅展示近 7 天作品/)).toBeInTheDocument();
    expect(api.gallery).not.toHaveBeenCalled();
  });
});
