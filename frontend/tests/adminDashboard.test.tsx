import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { AccountUsagePage, ModelUsageResponse } from '../src/api';

const api = vi.hoisted(() => ({
  accounts: vi.fn(), models: vi.fn(), logs: vi.fn(), skills: vi.fn(),
  dashboard: vi.fn(), trends: vi.fn(),
  site: vi.fn(), storage: vi.fn(), proxy: vi.fn(), removeUser: vi.fn(), createUser: vi.fn(), saveUser: vi.fn(), savePermissions: vi.fn(), resetPassword: vi.fn(),
  providers: vi.fn(), language: vi.fn(), catalog: vi.fn(), sub2api: vi.fn(), prompts: vi.fn(),
  experience: vi.fn(), feedback: vi.fn(),
  error: vi.fn(), success: vi.fn(),
}));
vi.mock('../src/api', async original => ({
  ...await original<typeof import('../src/api')>(),
  getAccountUsage: api.accounts, getModelUsageRankings: api.models, getLogs: api.logs,
  getAdminAgentSkills: api.skills, getSiteConfig: api.site, getStorageInfo: api.storage,
  getOutboundProxy: api.proxy, deleteManagedUser: api.removeUser,
  createManagedUser: api.createUser, updateManagedUser: api.saveUser, resetManagedUserPassword: api.resetPassword,
  updateManagedUserPermissions: api.savePermissions, getGenerationExperience: api.experience,
  getAdminProviders: api.providers, getAdminLanguageModel: api.language,
  getAdminLanguageProviders: api.catalog, getSub2ApiSyncConfig: api.sub2api,
   getAdminPromptLibrarySources: api.prompts, getAdminFeedback: api.feedback,
   getDashboard: api.dashboard, getModelTrends: api.trends,
}));
vi.mock('react-hot-toast', () => ({ default: { error: api.error, success: api.success } }));
vi.mock('../src/hooks/useRuntimeStatus', () => ({ useRuntimeStatus: () => null }));
vi.mock('../src/components/layout/ThemeModeControl', () => ({ ThemeModeControl: () => null }));
import { AdminDashboard } from '../src/pages/AdminDashboard';

const accounts = (username = 'alpha'): AccountUsagePage => ({
  items: [{ id: 'user-1', username, isActive: true, dailyGenerationQuota: 50, imageExecution: 'server',
    createdAt: '2026-09-01', permissions: {
      canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true,
      canUseGallery: true, canUseSharedPresets: true,
    },
    usage: { today: 1, total: 1, completed: 1, failed: 0, pending: 0, lastGeneratedAt: null } }],
  total: 1, page: 1, totalPages: 1,
});
const models = (total = 1): ModelUsageResponse => ({
  models: [{ provider: 'p', model: 'm' }],
  rankings: [{ provider: 'p', model: 'm', total, users: [] }], filter: null,
});
function deferred<T>() {
  let resolve!: (data: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const backendError = (message: string, extra = {}) => Object.assign(new Error('Request failed with status code 503'), {
  isAxiosError: true, response: { status: 503, data: { error: message, ...extra } },
});
function mount(tab = 'accounts') {
  const router = createMemoryRouter([{ path: '/admin', element: <AdminDashboard /> }], {
    initialEntries: [`/admin?tab=${tab}`],
  });
  const view = render(<RouterProvider router={router} />);
  return { ...view, router };
}

describe('real admin tab request lifecycle', () => {
  beforeEach(() => {
    api.accounts.mockReset().mockResolvedValue(accounts());
    api.models.mockReset().mockResolvedValue(models());
    api.dashboard.mockReset().mockResolvedValue({
      range: { start: '2026-09-01', end: '2026-09-14', days: 14 },
      todayImages: 2,
      rangeSummary: { total: 12, imageSuccess: 9, kept: 3, failed: 2, pending: 1, keepRate: 33.33 },
      providers: [{ provider: 'platform', isActive: true }],
      recentImages: [],
    });
    api.trends.mockReset().mockResolvedValue({
      range: { start: '2026-09-01', end: '2026-09-14', days: 14 },
      models: [],
      points: [],
    });
    api.logs.mockReset().mockResolvedValue({ items: [], page: 1, total: 0, totalPages: 1 });
    api.skills.mockReset().mockResolvedValue({ skills: [] });
    api.site.mockReset().mockResolvedValue({ site_name: 'Test site' });
    api.storage.mockReset().mockResolvedValue({ uploadDir: '/images', videoUploadDir: '/videos' });
    api.proxy.mockReset().mockResolvedValue({ url: '', username: '', enabled: false, passwordConfigured: false });
    api.removeUser.mockReset().mockResolvedValue({ success: true, username: 'alpha', retainedImages: 1 });
    api.createUser.mockReset().mockResolvedValue({ id: 'created' });
    api.saveUser.mockReset().mockResolvedValue({ success: true });
    api.feedback.mockReset().mockResolvedValue({ items: [] });
    api.experience.mockReset().mockResolvedValue({ range: { start: '2026-09-01', end: '2026-09-30', days: 30 }, items: [] });
    api.savePermissions.mockReset().mockResolvedValue({ success: true });
    api.resetPassword.mockReset().mockResolvedValue({ success: true });
    api.providers.mockReset().mockResolvedValue([]);
    api.language.mockReset().mockResolvedValue({ group: 'language', apiKey: '', apiKeyConfigured: false, models: [], model: '', baseUrl: '' });
    api.catalog.mockReset().mockResolvedValue({ providers: [], models: [], labels: {}, defaultModel: '' });
    api.sub2api.mockReset().mockResolvedValue({ baseUrl: '', adminKey: '', adminKeyConfigured: false, userId: 1, models: [], catalog: [] });
    api.prompts.mockReset().mockResolvedValue({ sources: [] });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });
  afterEach(cleanup);

  it('shows the first three account models and an overflow count with every model in the tooltip', async () => {
    const data = accounts();
    data.items[0].usage.models = [1, 2, 3, 4].map(index => ({ provider: 'custom-test', providerLabel: '团队渠道', model: 'model-' + index, count: index }));
    api.accounts.mockResolvedValue(data);
    mount();
    expect(await screen.findByText('+1')).toBeInTheDocument();
    expect(screen.getByText('团队渠道/model-1×1')).toBeInTheDocument();
    expect(screen.getByText('团队渠道/model-3×3')).toBeInTheDocument();
    expect(screen.queryByText('团队渠道/model-4×4')).toBeNull();
    expect(screen.getByText('+1').closest('td')).toHaveAttribute('title', '团队渠道/model-1×1、团队渠道/model-2×2、团队渠道/model-3×3、团队渠道/model-4×4');
  });

  it('shows the named supplier in recent activity', async () => {
    const data = await api.dashboard();
    api.dashboard.mockResolvedValue({ ...data, recentImages: [{ id: 'recent-1', prompt: '最近生成', provider: 'custom-test', providerLabel: 'test', status: 'completed', createdAt: '2026-10-19T00:00:00Z' }] });
    mount('operations');
    expect(await screen.findByText('test')).toBeInTheDocument();
    expect(screen.queryByText('自定义渠道')).toBeNull();
  });

  it('opens the operations board first and loads operational statistics', async () => {
    const { router } = mount('operations');
    await screen.findByText('区间请求');
    await waitFor(() => {
      expect(api.dashboard).toHaveBeenCalledWith(expect.objectContaining({ start: expect.any(String), end: expect.any(String) }));
      expect(api.trends).toHaveBeenCalledWith(expect.objectContaining({ start: expect.any(String), end: expect.any(String) }));
    });
    expect(screen.getByText('区间请求')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(router.state.location.search).toContain('tab=operations');
  });

  it('account search does not invalidate a slow model refresh or strand its loading state', async () => {
    mount();
    await screen.findByText('alpha');
    const slow = deferred<ModelUsageResponse>();
    api.models.mockReturnValueOnce(slow.promise);
    fireEvent.click(screen.getByRole('button', { name: '刷新', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '查询', exact: true }));
    await waitFor(() => expect(api.accounts).toHaveBeenCalledTimes(2));
    await act(async () => { slow.resolve(models(87)); });
    expect(screen.getByRole('button', { name: '刷新', exact: true })).toBeEnabled();
    expect(screen.getByRole('cell', { name: '87' })).toBeInTheDocument();
  });

  it('model refresh does not invalidate a slow account search or strand account loading', async () => {
    mount();
    await screen.findByText('alpha');
    const slow = deferred<AccountUsagePage>();
    api.accounts.mockReturnValueOnce(slow.promise);
    fireEvent.click(screen.getByRole('button', { name: '查询', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '刷新', exact: true }));
    await waitFor(() => expect(api.models).toHaveBeenCalledTimes(2));
    await act(async () => { slow.resolve(accounts('search-result')); });
    expect(screen.getByText('search-result')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '应用时间' })).toBeEnabled();
  });

  it('leaving and returning to a tab cannot revive old model data or a stuck spinner', async () => {
    const { router } = mount();
    await screen.findByText('alpha');
    const slow = deferred<ModelUsageResponse>();
    api.models.mockReturnValueOnce(slow.promise);
    fireEvent.click(screen.getByRole('button', { name: '刷新', exact: true }));
    await act(() => router.navigate('/admin?tab=logs'));
    await screen.findByText('暂无日志');
    await act(() => router.navigate('/admin?tab=accounts'));
    await waitFor(() => expect(api.accounts).toHaveBeenCalledTimes(2));
    await act(async () => { slow.resolve(models(99)); });
    expect(screen.getByRole('button', { name: '刷新', exact: true })).toBeEnabled();
    expect(screen.queryByRole('cell', { name: '99' })).toBeNull();
  });

  it('unmount suppresses late request errors', async () => {
    const slow = deferred<AccountUsagePage>();
    api.accounts.mockReturnValueOnce(slow.promise);
    const { unmount } = mount();
    unmount();
    await act(async () => { slow.reject(backendError('old account failed')); });
    expect(api.error).not.toHaveBeenCalled();
  });

  it('an account search during the initial tab load cannot discard the initial model response', async () => {
    const slow = deferred<ModelUsageResponse>();
    api.models.mockReturnValueOnce(slow.promise);
    mount();
    await screen.findByText('alpha');
    fireEvent.click(screen.getByRole('button', { name: '查询', exact: true }));
    await waitFor(() => expect(api.accounts).toHaveBeenCalledTimes(2));
    await act(async () => { slow.resolve(models(57)); });
    expect(screen.getByRole('cell', { name: '57' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '应用时间' })).toBeEnabled();
  });

  it('the latest same-section search wins even when a cancelled server request completes last', async () => {
    mount();
    await screen.findByText('alpha');
    const slow = deferred<AccountUsagePage>();
    api.accounts.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(accounts('latest-search'));
    fireEvent.click(screen.getByRole('button', { name: '查询', exact: true }));
    fireEvent.change(screen.getByRole('textbox', { name: '搜索用户名' }), { target: { value: 'latest' } });
    fireEvent.click(screen.getByRole('button', { name: '查询', exact: true }));
    await screen.findByText('latest-search');
    await act(async () => { slow.resolve(accounts('outdated-search')); });
    expect(screen.queryByText('outdated-search')).toBeNull();
    expect(screen.getByText('latest-search')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '应用时间' })).toBeEnabled();
  });

  it('range application updates both lanes and keeps unsaved per-account quota edits', async () => {
    mount();
    await screen.findByText('alpha');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'alpha 每日额度' }), { target: { value: '123' } });
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-01-31' } });
    fireEvent.click(screen.getByRole('button', { name: '应用时间' }));
    await waitFor(() => expect(api.accounts).toHaveBeenCalledWith(expect.objectContaining({ start: '2026-01-01', end: '2026-01-31' })));
    await waitFor(() => expect(api.models).toHaveBeenCalledWith(expect.objectContaining({ start: '2026-01-01', end: '2026-01-31' })));
    expect(screen.getByRole('spinbutton', { name: 'alpha 每日额度' })).toHaveValue(123);
  });

  it('a failed section shows the backend reason while a healthy section finishes and can be retried', async () => {
    api.accounts.mockRejectedValueOnce(backendError('Usage database unavailable'));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('Usage database unavailable');
    expect(screen.getByRole('cell', { name: 'p', exact: true })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'm', exact: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试账户消耗' }));
    await screen.findByText('alpha');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tabs load on demand and a slow provider request is not invalidated by another tab', async () => {
    const slow = deferred<unknown[]>();
    api.providers.mockReturnValueOnce(slow.promise);
    const { router } = mount();
    await screen.findByText('alpha');
    expect(api.providers).not.toHaveBeenCalled();
    expect(api.site).not.toHaveBeenCalled();
    expect(api.prompts).not.toHaveBeenCalled();
    await act(() => router.navigate('/admin?tab=providers&keep=yes'));
    await waitFor(() => expect(api.providers).toHaveBeenCalledOnce());
    await act(() => router.navigate('/admin?tab=logs'));
    await screen.findByText('暂无日志');
    await act(async () => { slow.resolve([{ provider: 'dalle', displayName: 'Independent provider', models: [], apiKey: '', kind: 'built-in', isActive: false }]); });
    await act(() => router.navigate('/admin?tab=providers&keep=yes'));
    expect(screen.getByRole('heading', { name: 'Independent provider' })).toBeInTheDocument();
    expect(api.providers).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '提示词库', exact: true }));
    expect(router.state.location.search).toContain('keep=yes');
    await screen.findByRole('heading', { name: '提示词库配置' });
    await waitFor(() => expect(api.prompts).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: '站点设置' }));
    await screen.findByText('/images');
    expect(api.proxy).toHaveBeenCalledOnce();
  });

  it('settings shows independent backend errors and retries without hiding healthy sections', async () => {
    api.storage.mockRejectedValueOnce(backendError('Storage volume unavailable'));
    mount('settings');
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage volume unavailable');
    expect(screen.getByDisplayValue('Test site')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试存储信息' }));
    await screen.findByText('/images');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retains managed-user creation, quota/status edits and recoverable password reset', async () => {
    mount();
    await screen.findByText('alpha');
    fireEvent.change(screen.getByLabelText('新增用户名'), { target: { value: 'new-user' } });
    fireEvent.change(screen.getByLabelText('初始密码'), { target: { value: 'new-password-123' } });
    fireEvent.click(screen.getByRole('button', { name: '新增用户' }));
    await waitFor(() => expect(api.createUser).toHaveBeenCalledWith({ username: 'new-user', password: 'new-password-123', dailyGenerationQuota: 50, isActive: true }));
    await waitFor(() => expect(screen.getByRole('button', { name: '保存 alpha 的配置' })).toBeEnabled());
    fireEvent.change(screen.getByRole('spinbutton', { name: 'alpha 每日额度' }), { target: { value: '77' } });
    fireEvent.click(screen.getByRole('checkbox', { name: '正常' }));
    expect(screen.queryByRole('combobox', { name: 'alpha 生图方式' })).toBeNull();
    expect(screen.queryByText('体验对比：浏览器直连 / 服务器生成')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '保存 alpha 的配置' }));
    await waitFor(() => expect(api.saveUser).toHaveBeenCalledWith('user-1', { dailyGenerationQuota: 77, isActive: false }));
    await waitFor(() => expect(screen.getByRole('button', { name: '重置 alpha 的密码' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '重置 alpha 的密码' }));
    fireEvent.change(screen.getByLabelText('新密码', { exact: true }), { target: { value: 'reset-password-123' } });
    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'reset-password-123' } });
    api.resetPassword.mockRejectedValueOnce(backendError('Password reset unavailable'));
    fireEvent.click(screen.getByRole('button', { name: '重置密码', exact: true }));
    await waitFor(() => expect(screen.getAllByRole('alert').some(alert => alert.textContent?.includes('Password reset unavailable'))).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: '重置密码', exact: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.resetPassword).toHaveBeenLastCalledWith('user-1', 'reset-password-123');
  });

  it('updates managed-user permissions from the account row', async () => {
    mount();
    await screen.findByText('alpha');
    expect(screen.queryByRole('checkbox', { name: 'alpha 主图＋子图权限' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'alpha 画廊权限' }));
    fireEvent.click(screen.getByRole('button', { name: '保存权限' }));
    await waitFor(() => expect(api.savePermissions).toHaveBeenCalledWith('user-1', {
      canUseWorkspace: true,
      canUseProductTools: true,
      canUseProductSuite: true,
      canUseGallery: false,
      canUseSharedPresets: true,
    }));
  });

  it('a 503 after account deletion removes active actions and retries cleanup with the same ID', async () => {
    api.removeUser.mockRejectedValueOnce(backendError('Worker cleanup unavailable', {
      userDeleted: true, cleanupPending: true, retryable: true,
    }));
    const { router } = mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('账号已删除');
    expect(screen.getByRole('alert')).toHaveTextContent('Worker cleanup unavailable');
    expect(screen.queryByRole('button', { name: '保存 alpha 的配置' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重置 alpha 的密码' })).toBeNull();
    await act(() => router.navigate('/admin?tab=logs'));
    await screen.findByText('暂无日志');
    await act(() => router.navigate('/admin?tab=accounts'));
    expect(screen.getByRole('alert')).toHaveTextContent('账号已删除');
    expect(screen.queryByRole('button', { name: '保存 alpha 的配置' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试清理 alpha' }));
    await waitFor(() => expect(api.removeUser.mock.calls).toEqual([['user-1'], ['user-1']]));
    await waitFor(() => expect(screen.queryByRole('button', { name: '重试清理 alpha' })).toBeNull());
    expect(screen.queryByRole('button', { name: '保存 alpha 的配置' })).toBeNull();
  });
});
