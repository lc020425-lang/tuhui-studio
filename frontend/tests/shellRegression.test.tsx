import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useRuntimeStatus } from '../src/hooks/useRuntimeStatus';
import { AppLayout } from '../src/components/layout/AppLayout';
import { ErrorBoundary } from '../src/components/common/ErrorBoundary';
import { useAdminStore, useThemeStore, useUserStore } from '../src/store';

const api = vi.hoisted(() => ({ getRuntimeStatus: vi.fn(), getServiceHealth: vi.fn(), getPublicSiteConfig: vi.fn() }));
vi.mock('../src/api', () => api);
vi.mock('../src/components/layout/UserAccountPanel', () => ({ UserAccountPanel: () => null }));

beforeEach(() => {
  api.getRuntimeStatus.mockResolvedValue({ active: 0, limit: 4, queued: 0, images: { active: 0, queued: 0 } });
  api.getPublicSiteConfig.mockResolvedValue({});
  api.getServiceHealth.mockResolvedValue({ version: '1.1.0' });
  useUserStore.setState({ permissions: { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true } });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ version: '1.1.0' }) })));
});
afterEach(() => { cleanup(); useUserStore.setState({ token: null, userId: null, permissions: null, quota: null }); useAdminStore.setState({ token: null }); vi.unstubAllGlobals(); });

describe('shared shell regression', () => {
  it('shows a personal workspace identity and personal gallery on desktop and mobile', async () => {
    api.getPublicSiteConfig.mockResolvedValue({ app_edition: 'personal', site_name: '个人图绘' });
    render(<MemoryRouter initialEntries={['/gallery']}><AppLayout /></MemoryRouter>);
    expect(await screen.findByText('个人版')).toBeInTheDocument();
    expect(screen.getByText('个人图绘')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: '个人画廊' })).toHaveLength(2);
    expect(screen.queryByRole('link', { name: '浏览画廊' })).not.toBeInTheDocument();
  });

  it('shows a configured team name independently of the site brand', async () => {
    useUserStore.setState({ token: 'user-token' });
    api.getPublicSiteConfig.mockResolvedValue({ app_edition: 'team', team_name: '产品设计组', site_name: '图绘工作室' });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    expect(await screen.findByText('团队版')).toHaveAttribute('title', '产品设计组');
    expect(screen.queryByText('产品设计组')).not.toBeInTheDocument();
    expect(screen.getAllByText('图绘工作室').length).toBeGreaterThan(0);
    expect(await screen.findByRole('link', { name: 'v1.1.0' })).toHaveAttribute('href', 'https://github.com/lc020425-lang/tuhui-studio/releases');
  });

  it('shows the release version when anonymous health requests are rejected', async () => {
    useUserStore.setState({ token: 'user-token' });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401 })));
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'v1.1.0' })).toBeInTheDocument();
  });

  it('retries public configuration failures without claiming a personal workspace', async () => {
    api.getPublicSiteConfig.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({ app_edition: 'personal' });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    expect(await screen.findByText('未确认')).toBeInTheDocument();
    expect(screen.queryByText('个人版')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试运行模式' }));
    expect(await screen.findByText('个人版')).toBeInTheDocument();
    expect(screen.queryByText('未确认')).not.toBeInTheDocument();
  });
  it('offers whiteboard and night mode without any palette controls', () => {
    useThemeStore.setState({ theme: 'mono', mode: 'light' });
    const { container } = render(<MemoryRouter><AppLayout /></MemoryRouter>);
    expect(container.querySelector('.theme-swatch')).toBeNull();
    expect(screen.getByRole('button', { name: '切换到白板模式' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '切换到夜间模式' }));
    expect(useThemeStore.getState().mode).toBe('dark');
    expect(container.querySelector('.app-shell')).toHaveAttribute('data-mode', 'dark');
    fireEvent.click(screen.getByRole('button', { name: '切换到白板模式' }));
    expect(useThemeStore.getState().mode).toBe('light');
  });

  it('keeps module task history out of the global sidebar', () => {
    render(<MemoryRouter initialEntries={['/agent']}><AppLayout /></MemoryRouter>);
    expect(screen.queryByRole('region', { name: '最近任务' })).not.toBeInTheDocument();
    expect(screen.queryByText('最近任务')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建对话' })).not.toBeInTheDocument();
  });

  it.each([[3, '今日剩余 3 次'], [49, '今日剩余 17 次'], [0, '全站今日额度已用完']])('shows usable quota in the header with %s site slots', async (remaining, label) => {
    useUserStore.setState({ token: 'user-token', quota: { used: 3, limit: 20, remaining: 17, site: { used: 50 - Number(remaining), limit: 50, remaining: Number(remaining) } } });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it('shares one runtime request between simultaneous subscribers', async () => {
    useUserStore.setState({ token: 'user-token' });
    function Consumer() { useRuntimeStatus(); return null; }
    render(<><Consumer /><Consumer /></>);
    await waitFor(() => expect(api.getRuntimeStatus).toHaveBeenCalledTimes(1));
  });

  it('keeps the global image count visible even while idle', async () => {
    useUserStore.setState({ token: 'user-token' });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByRole('status', { name: '全站正在生图 0 张，排队 0 张' })).toHaveLength(2));
    expect(screen.getByText('正在生图')).toBeInTheDocument();
  });
  it('uses the global image total rather than the mixed AI concurrency number', async () => {
    useUserStore.setState({ token: 'user-token' });
    api.getRuntimeStatus.mockResolvedValue({ active: 12, limit: 20, queued: 8, images: { active: 5, queued: 3 } });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByRole('status', { name: '全站正在生图 5 张，排队 3 张' })).toHaveLength(2));
  });
  it('does not present a missing image counter as zero', async () => {
    useUserStore.setState({ token: 'user-token' });
    api.getRuntimeStatus.mockResolvedValue({ active: 0, limit: 4, queued: 0, images: null });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByRole('status', { name: '全站生图数量暂不可用' })).toHaveLength(2));
  });
  it('reports unavailable workers rather than a healthy idle queue', async () => {
    useUserStore.setState({ token: 'user-token' });
    api.getRuntimeStatus.mockResolvedValue({ active: 0, limit: 4, queued: 3, degraded: true, redis: 'ok', worker: 'unavailable', workers: 0 });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    await waitFor(() => {
      const counters = screen.getAllByRole('status', { name: '全站生图数量暂不可用' });
      expect(counters).toHaveLength(2);
      counters.forEach(counter => expect(counter).toHaveAttribute('title', expect.stringContaining('生成服务异常')));
    });
  });

  it('keeps the product workspace reachable from legacy routes', async () => {
    function Location() { return <output data-testid="route">{useLocation().pathname}</output>; }
    render(<MemoryRouter initialEntries={['/create']}><AppLayout /><Location /></MemoryRouter>);
    fireEvent.click(screen.getAllByRole('link', { name: 'GPT 电商工坊' })[0]);
    await waitFor(() => expect(screen.getByTestId('route')).toHaveTextContent('/workspace'));
  });

  it.each([null, 'admin-token'])('keeps only creation modules in desktop and mobile navigation (admin token: %s)', token => {
    useUserStore.setState({ token: 'user-token', userId: 'user-1' });
    useAdminStore.setState({ token });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    const nav = screen.getByRole('navigation', { name: '创作工具' });
    const names = within(nav).getAllByRole('link').map(link => link.textContent);
    const modules = ['GPT 电商工坊', 'Gemini 创意工坊', '模特设计', 'AI 助手', '蒙版改图', 'AI 视频', '浏览画廊', '图片压缩'];
    expect(names).toEqual(modules);
    expect(within(nav).getByText('核心生图')).toBeInTheDocument();
    expect(within(nav).getByText('专业工具')).toBeInTheDocument();
    expect(within(nav).getByText('资产后期')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '帮助', exact: true })).toBeNull();
    expect(within(nav).getByRole('button', { name: '提示词', exact: true })).toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: '大肥鱼' })).toBeNull();
    expect(document.querySelector('.sidebar-footer [data-companion-toggle]')).not.toBeNull();
    const mobileNames = within(screen.getByRole('navigation', { name: '移动端主导航' })).getAllByRole('link').map(link => link.textContent);
    expect(mobileNames).toEqual(['GPT 电商工坊', 'AI 助手', '蒙版改图', 'AI 视频', '浏览画廊']);
    expect(screen.queryByRole('link', { name: '主图＋子图' })).toBeNull();
    expect(screen.queryByText('管理后台')).toBeNull();
    expect(screen.queryByRole('link', { name: '管理控制台' })).toBeNull();
    expect(screen.queryByRole('link', { name: '平台管理' })).toBeNull();
    expect(screen.queryByRole('link', { name: '电商视觉工坊' })).toBeNull();
    expect(screen.queryByRole('link', { name: '快速生图' })).toBeNull();
    if (token) {
      expect(screen.getAllByRole('link', { name: '管理员后台' }).length).toBeGreaterThan(0);
    } else {
      expect(screen.queryByRole('link', { name: '管理员后台' })).toBeNull();
    }
  });

  it('adds the 无限画布 module inside 创作 navigation when enabled in site config', async () => {
    api.getPublicSiteConfig.mockResolvedValue({ infinite_canvas_enabled: 'true' });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    const canvasLink = await screen.findByRole('link', { name: '无限画布' });
    expect(canvasLink).toHaveAttribute('href', '/canvas');
  });

  it('offers image compression when generation permissions are disabled', () => {
    useUserStore.setState({ permissions: { canUseWorkspace: false, canUseProductTools: false, canUseProductSuite: false, canUseGallery: false, canUseSharedPresets: false } });
    render(<MemoryRouter><AppLayout /></MemoryRouter>);
    const links = within(screen.getByRole('navigation', { name: '创作工具' })).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveTextContent('图片压缩');
    expect(links[0]).toHaveAttribute('href', '/image-compress');
  });

  it('recovers the error boundary after navigation without reloading', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const suppressExpectedBoundaryError = (event: ErrorEvent) => {
      if (event.message === 'page failed') event.preventDefault();
    };
    window.addEventListener('error', suppressExpectedBoundaryError);
    function Page({ fail }: { fail: boolean }) { if (fail) throw new Error('page failed'); return <div>Recovered page</div>; }
    try {
      const view = render(<ErrorBoundary resetKey="/broken"><Page fail /></ErrorBoundary>);
      expect(screen.getByText('page failed')).toBeInTheDocument();
      view.rerender(<ErrorBoundary resetKey="/working"><Page fail={false} /></ErrorBoundary>);
      expect(screen.getByText('Recovered page')).toBeInTheDocument();
    } finally {
      window.removeEventListener('error', suppressExpectedBoundaryError);
    }
  });
});
