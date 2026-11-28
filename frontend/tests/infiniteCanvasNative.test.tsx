import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const galleryMocks = vi.hoisted(() => ({
  getGallery: vi.fn(),
  getGalleryVideos: vi.fn(),
}));
const siteState = vi.hoisted(() => ({
  config: { infinite_canvas_enabled: 'true', infinite_canvas_url: '' } as Record<string, string>,
}));

vi.mock('../src/api', () => ({
  getGallery: galleryMocks.getGallery,
  getGalleryVideos: galleryMocks.getGalleryVideos,
}));
vi.mock('../src/hooks/usePublicSiteConfig', () => ({
  usePublicSiteConfig: () => ({ config: siteState.config, loading: false }),
}));
vi.mock('../src/components/layout/PageToolbar', () => ({
  PageToolbar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../src/services/referenceImages', () => ({
  toReferenceDataUrl: vi.fn(async (url: string) => `data:image/png;base64,${btoa(url)}`),
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import { InfiniteCanvasPage } from '../src/pages/InfiniteCanvasPage';
import { takeAssetDraft } from '../src/services/assetHandoff';
import { useUserStore } from '../src/store';

function PathProbe() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  siteState.config = { infinite_canvas_enabled: 'true', infinite_canvas_url: '' };
  useUserStore.setState({
    userId: 'canvas-user',
    token: 'canvas-tok',
    permissions: {
      canUseWorkspace: true,
      canUseProductTools: true,
      canUseProductSuite: true,
      canUseGallery: true,
      canUseSharedPresets: true,
    },
  });
  galleryMocks.getGallery.mockResolvedValue({
    items: [
      {
        id: 'g-1',
        prompt: '黑金香氛正面棚拍',
        style: '',
        width: 1024,
        height: 1024,
        imageUrl: 'https://img.test/1.png',
        thumbnailUrl: 'https://img.test/1.png',
        provider: 'gpt-01',
        createdAt: '2026-11-28T08:00:00Z',
        lifecycle: 'active',
        kept: true,
        keptAt: null,
        galleryGroupId: null,
        isFavorite: false,
      },
      {
        id: 'g-2',
        prompt: '黑金香氛开盖喷雾微距',
        style: '',
        width: 1024,
        height: 1024,
        imageUrl: 'https://img.test/2.png',
        thumbnailUrl: 'https://img.test/2.png',
        provider: 'gemini',
        createdAt: '2026-11-28T08:05:00Z',
        lifecycle: 'active',
        kept: true,
        keptAt: null,
        galleryGroupId: null,
        isFavorite: false,
      },
    ],
    total: 2,
    nextCursor: null,
  });
  galleryMocks.getGalleryVideos.mockResolvedValue({ items: [], total: 0, nextCursor: null });
});

afterEach(() => {
  cleanup();
  useUserStore.getState().logout();
});

describe('NativeInspirationBoard on InfiniteCanvasPage', () => {
  it('opens native inspiration board by default when external URL is unset, imports Gallery images + storyboard notes, and hands off #1->#2 first_last frames to Video Studio', async () => {
    await act(async () => {
      render(
        <MemoryRouter initialEntries={['/canvas']}>
          <Routes>
            <Route path="/canvas" element={<InfiniteCanvasPage />} />
            <Route path="/video" element={<div>视频工坊目标页</div>} />
          </Routes>
          <PathProbe />
        </MemoryRouter>,
      );
    });

    expect(await screen.findByText('图绘灵感白板 · 跨工坊分镜拼盘')).toBeInTheDocument();

    // Open Gallery drawer and import two images onto the board
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '从画廊导入作品' }));
    });
    expect(galleryMocks.getGallery).toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTitle('点击放入白板：黑金香氛正面棚拍'));
      fireEvent.click(screen.getByTitle('点击放入白板：黑金香氛开盖喷雾微距'));
    });

    // Add a storyboard note and write custom camera prompt
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '添加分镜便签' }));
    });
    const noteBox = screen.getByPlaceholderText(/记录分镜运镜/);
    await act(async () => {
      fireEvent.change(noteBox, { target: { value: '微距环绕推进，金色水雾在柔光中绽放' } });
    });

    // Select #1 image, #2 image, and the sticky note in order
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '多选标记 黑金香氛正面棚拍' }));
      fireEvent.click(screen.getByRole('button', { name: '多选标记 黑金香氛开盖喷雾微距' }));
      fireEvent.click(screen.getByRole('button', { name: /多选标记 分镜便签/ }));
    });

    expect(screen.getByText(/#1 首帧 → #2 尾帧/)).toBeInTheDocument();

    // Click 首尾帧生视频 -> hands off ordered pair + sticky note prompt and navigates to /video
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '首尾帧生视频' }));
    });

    expect(screen.getByTestId('path')).toHaveTextContent('/video');
    const draft = takeAssetDraft('canvas-user', 'video');
    expect(draft).toEqual(expect.objectContaining({
      videoMode: 'first_last',
      prompt: '微距环绕推进，金色水雾在柔光中绽放',
      imageDataUrls: [
        `data:image/png;base64,${btoa('https://img.test/1.png')}`,
        `data:image/png;base64,${btoa('https://img.test/2.png')}`,
      ],
    }));
  });
});
