import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLayout } from '../src/components/layout/AppLayout';
import { OpticalBackdropSwitch, useOpticalBackdrop } from '../src/components/common/OpticalBackdropSwitch';
import { VideoStageAndHistory } from '../src/components/video/VideoStageAndHistory';
import { clearAssetTray, pinAssetToTray, subscribeTrayInject } from '../src/services/assetTray';
import { useAdminStore, useThemeStore, useUserStore } from '../src/store';

const shellApi = vi.hoisted(() => ({
  getRuntimeStatus: vi.fn(),
  getServiceHealth: vi.fn(),
  getPublicSiteConfig: vi.fn(),
}));
vi.mock('../src/api', () => shellApi);
vi.mock('../src/components/layout/UserAccountPanel', () => ({ UserAccountPanel: () => null }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

function LocationDisplay() {
  return <output data-testid="current-route">{useLocation().pathname}</output>;
}

function BackdropProbe() {
  const [mode, setMode] = useOpticalBackdrop();
  return (
    <div data-testid="backdrop-host" data-backdrop={mode}>
      <OpticalBackdropSwitch value={mode} onChange={setMode} compact />
    </div>
  );
}

beforeEach(() => {
  localStorage.clear();
  shellApi.getRuntimeStatus.mockResolvedValue({ active: 0, limit: 4, queued: 0, images: { active: 0, queued: 0 } });
  shellApi.getPublicSiteConfig.mockResolvedValue({ infinite_canvas_enabled: 'true' });
  shellApi.getServiceHealth.mockResolvedValue({ version: '1.4.3' });
  useUserStore.setState({
    userId: 'optical-u1',
    token: 'optical-token',
    permissions: {
      canUseWorkspace: true,
      canUseProductTools: true,
      canUseProductSuite: true,
      canUseGallery: true,
      canUseSharedPresets: true,
    },
  });
  useThemeStore.setState({ theme: 'mono', mode: 'light' });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  clearAssetTray('optical-u1');
  useUserStore.setState({ token: null, userId: null, permissions: null, quota: null });
  useAdminStore.setState({ token: null });
  vi.unstubAllGlobals();
});

describe('Optical Studio 2.0 shell, tray, backdrop, and filmstrip', () => {
  it('supports Ctrl+B magnetic icon rail collapse and Ctrl+K Spotlight command palette navigation', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/workspace']}>
        <AppLayout />
        <LocationDisplay />
      </MemoryRouter>,
    );

    const shell = container.querySelector('.app-shell')!;
    expect(shell).not.toHaveClass('is-rail-collapsed');

    // Ctrl+B collapses rail while keeping accessible navigation intact
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(shell).toHaveClass('is-rail-collapsed');
    expect(within(screen.getByRole('navigation', { name: '创作工具' })).getByRole('link', { name: 'Gemini 创意工坊' })).toBeInTheDocument();

    // Ctrl+K opens Spotlight Command Palette -> search '4K 创意' -> Enter navigates to /gemini-studio
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const cmdDialog = screen.getByRole('dialog', { name: '全局快速指令面板' });
    const searchInput = within(cmdDialog).getByRole('textbox', { name: '输入快速指令' });
    fireEvent.change(searchInput, { target: { value: 'Gemini 4K' } });
    fireEvent.keyDown(cmdDialog, { key: 'Enter' });

    expect(screen.getByTestId('current-route')).toHaveTextContent('/gemini-studio');
  });

  it('pins cross-studio assets into GlobalAssetTray, supports #1->#2 ordering, and injects live into active studio', async () => {
    const injectedHandler = vi.fn();
    const unsub = subscribeTrayInject(injectedHandler);

    render(
      <MemoryRouter initialEntries={['/video']}>
        <AppLayout />
      </MemoryRouter>,
    );

    act(() => {
      pinAssetToTray({ kind: 'image', url: 'https://img.test/a.png', prompt: '透明底保温杯', sourceStudio: 'GPT 工坊' }, 'optical-u1');
      pinAssetToTray({ kind: 'image', url: 'https://img.test/b.png', prompt: '森林溪流石台', sourceStudio: 'Gemini' }, 'optical-u1');
    });

    const trayBtn = screen.getByRole('button', { name: '切换跨工坊中转托盘' });
    expect(trayBtn).toHaveTextContent('2');
    fireEvent.click(trayBtn);

    const tray = screen.getByRole('complementary', { name: '跨工坊中转托盘' });
    fireEvent.click(within(tray).getByRole('button', { name: '选择托盘素材 透明底保温杯' }));
    fireEvent.click(within(tray).getByRole('button', { name: '选择托盘素材 森林溪流石台' }));

    expect(within(tray).getByText('#1')).toBeInTheDocument();
    expect(within(tray).getByText('#2')).toBeInTheDocument();

    fireEvent.click(within(tray).getByRole('button', { name: /填入当前工坊（2）/ }));
    expect(injectedHandler).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ url: 'https://img.test/a.png' }),
        expect.objectContaining({ url: 'https://img.test/b.png' }),
      ]),
    );
    unsub();
  });

  it('switches Optical Backdrop across checker, white, and darkroom modes and renders Video Filmstrip Reel', () => {
    render(
      <>
        <BackdropProbe />
        <VideoStageAndHistory
          loading={false}
          videos={[
            {
              id: 'shot-1',
              userId: 'optical-u1',
              provider: 'custom-gemini-omni-video',
              model: 'gemini-omni-1.2-flash',
              prompt: '镜头一：黑金礼盒推近',
              negativePrompt: '',
              mode: 'text',
              sourceImageUrl: '',
              keyframeUrls: [],
              remoteTaskId: 'inter_1',
              remoteVideoId: 'inter_1',
              status: 'completed',
              progress: 100,
              videoUrl: '/videos/shot-1.mp4',
              storageDir: '.',
              error: null,
              width: 3840,
              height: 2160,
              numFrames: 145,
              frameRate: 24,
              numInferenceSteps: null,
              seed: null,
              completedAt: '2026-11-28T08:00:00Z',
              createdAt: '2026-11-28T08:00:00Z',
              updatedAt: '2026-11-28T08:00:00Z',
              acceptanceState: 'reconciled',
            },
          ]}
          selectedVideo={null}
          mediaInfo={null}
          canEditVideo={true}
          canExtendVideo={true}
          deletingId=""
          onSelectVideo={vi.fn()}
          onLoadedMetadata={vi.fn()}
          onReuseVideo={vi.fn()}
          onEditVideo={vi.fn()}
          onExtendVideo={vi.fn()}
          onContinueFromLastFrame={vi.fn()}
          onSendFrameToStudio={vi.fn()}
          onDeleteVideo={vi.fn()}
        />
      </>,
    );

    fireEvent.click(screen.getByRole('button', { name: '透明格' }));
    expect(screen.getByTestId('backdrop-host')).toHaveAttribute('data-backdrop', 'checker');

    fireEvent.click(screen.getByRole('button', { name: '暗房' }));
    expect(screen.getByTestId('backdrop-host')).toHaveAttribute('data-backdrop', 'darkroom');

    const filmstrip = screen.getByLabelText('胶片分镜轨道');
    expect(within(filmstrip).getByText('#1')).toBeInTheDocument();
    expect(within(filmstrip).getByText('6s')).toBeInTheDocument();
  });
});
