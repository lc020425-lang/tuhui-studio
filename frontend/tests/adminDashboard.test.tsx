import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { AccountUsagePage, ModelUsageResponse } from '../src/api';

const api = vi.hoisted(() => ({
  accounts: vi.fn(), models: vi.fn(), logs: vi.fn(), monitorSnapshot: vi.fn(), skills: vi.fn(),
  dashboard: vi.fn(), trends: vi.fn(),
  site: vi.fn(), saveSite: vi.fn(), publicSite: vi.fn(), storage: vi.fn(), proxy: vi.fn(), removeUser: vi.fn(), deletionOptions: vi.fn(), createUser: vi.fn(), saveUser: vi.fn(), savePermissions: vi.fn(), resetPassword: vi.fn(), note: vi.fn(),
  providers: vi.fn(), language: vi.fn(), catalog: vi.fn(), sub2api: vi.fn(), prompts: vi.fn(),
  experience: vi.fn(), feedback: vi.fn(), groups: vi.fn(), createGroup: vi.fn(), deleteGroup: vi.fn(),
  approveUser: vi.fn(), rejectUser: vi.fn(),
  error: vi.fn(), success: vi.fn(),
}));
vi.mock('../src/api', async original => ({
  ...await original<typeof ActualApi>(),
  getAccountUsage: api.accounts, getModelUsageRankings: api.models, getLogs: api.logs, getRealtimeMonitorSnapshot: api.monitorSnapshot,
  getAdminAgentSkills: api.skills, getSiteConfig: api.site, updateSiteConfig: api.saveSite, getStorageInfo: api.storage,
  getPublicSiteConfig: api.publicSite,
  getOutboundProxy: api.proxy, deleteManagedUser: api.removeUser, getManagedUserDeletionOptions: api.deletionOptions,
  createManagedUser: api.createUser, updateManagedUser: api.saveUser, resetManagedUserPassword: api.resetPassword,
  approveManagedUser: api.approveUser, rejectManagedUser: api.rejectUser,
  updateManagedUserPermissions: api.savePermissions, updateManagedUserNote: api.note, getGenerationExperience: api.experience,
  getAdminProviders: api.providers, getAdminLanguageModel: api.language,
  getAdminLanguageProviders: api.catalog, getSub2ApiSyncConfig: api.sub2api,
   getAdminPromptLibrarySources: api.prompts, getAdminFeedback: api.feedback,
  getAdminUserGroups: api.groups, createAdminUserGroup: api.createGroup, deleteAdminUserGroup: api.deleteGroup,
   getDashboard: api.dashboard, getModelTrends: api.trends,
}));
vi.mock('react-hot-toast', () => ({ default: { error: api.error, success: api.success } }));
vi.mock('../src/hooks/useRuntimeStatus', () => ({ useRuntimeStatus: () => null }));
vi.mock('../src/api/updates', () => ({ getUpdatesStatus: async () => ({
  current: { version: '1.1.0', revision: null, builtAt: null, schemaFingerprint: null, dataEpoch: 'postgres-v1' },
  repository: { name: 'lc020425-lang/tuhui-studio', url: 'https://github.com/lc020425-lang/tuhui-studio' },
  catalog: { state: 'unchecked', checkedAt: null, cached: false, stale: false, latest: null, releases: [] },
  updater: { available: false, reason: '未连接更新服务', rollback: { available: false }, recoveryRequired: false },
}) }));
vi.mock('../src/api/repoUpdates', () => ({
  getRepoUpdateStatus: async () => ({
    current_tag: 'v1.1.1',
    latest_tag: 'v1.1.1',
    update_available: false,
    release_url: 'https://github.com/lc020425-lang/tuhui-studio/releases',
    status_label: '已至最新',
    status_message: '当前版本 v1.1.1 无需更新。',
    tone: 'muted',
    changelog: '## v1.1.1 - 2026-11-16\n\n- [优化] 统一版本更新弹窗',
    can_update: true,
    update_mode: 'release_bundle',
    update_mode_label: 'Release 发布包在线更新',
    checked_at: '2026-11-16T00:00:00.000Z',
    config: { repository: 'lc020425-lang/tuhui-studio', branch: 'main', proxyPrefix: '', autoBackup: true },
  }),
  getRepoUpdateTask: async () => ({
    task_id: '',
    state: 'idle',
    stage: 'idle',
    current: 0,
    total: 6,
    status_label: '未开始',
    message: '',
    tone: 'info',
    busy: false,
    current_tag: 'v1.1.1',
    latest_tag: 'v1.1.1',
    error: '',
    updated_at: '2026-11-16T00:00:00.000Z',
    events: [],
  }),
  startRepoUpdate: vi.fn(),
  saveRepoUpdateConfig: vi.fn(),
}));
vi.mock('../src/components/layout/ThemeModeControl', () => ({ ThemeModeControl: () => null }));
import { AdminDashboard } from '../src/pages/AdminDashboard';
import { useAdminStore } from '../src/store';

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
const backendError = (message: string, extra = {}, status = 503) => Object.assign(new Error(`Request failed with status code ${status}`), {
  isAxiosError: true, response: { status, data: { error: message, ...extra } },
});
const transferRequired = () => backendError('请先选择接收用户，移交关联项目与创作方案后删除账号', {
  code: 'ACCOUNT_TRANSFER_REQUIRED', references: { projects: 2, schemes: 3 },
}, 409);
const deletionOptions = (username = 'beta', id = 'user-2', hasMore = false) => ({
  references: { projects: 2, schemes: 3 }, candidates: [{ id, username }], hasMore,
});
async function openAccountManagement() {
  fireEvent.click(await screen.findByRole('tab', { name: '用户数据与权限' }));
}
function mount(tab = 'accounts', view: 'manage' | 'today' = 'manage') {
  const router = createMemoryRouter([{ path: '/admin', element: <AdminDashboard /> }], {
    initialEntries: [`/admin?tab=${tab}`],
  });
  const rendered = render(<RouterProvider router={router} />);
  if (tab === 'accounts' && view === 'manage') fireEvent.click(screen.getByRole('tab', { name: '用户数据与权限' }));
  return { ...rendered, router };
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
    api.monitorSnapshot.mockReset().mockResolvedValue({ updated_at: '12:00:00', diagnostic_groups: [], active: [], recent: [], slow: [] });
    api.skills.mockReset().mockResolvedValue({ skills: [] });
    api.site.mockReset().mockResolvedValue({ site_name: 'Test site', register_auto_approve: 'false' });
    api.saveSite.mockReset().mockResolvedValue({ success: true });
    api.publicSite.mockReset().mockResolvedValue({ app_edition: 'team', team_name: '测试团队' });
    useAdminStore.setState({ username: 'owner' });
    api.storage.mockReset().mockResolvedValue({ uploadDir: '/images', videoUploadDir: '/videos' });
    api.proxy.mockReset().mockResolvedValue({ url: '', username: '', enabled: false, passwordConfigured: false });
    api.removeUser.mockReset().mockResolvedValue({ success: true, username: 'alpha', retainedImages: 1 });
    api.deletionOptions.mockReset().mockResolvedValue(deletionOptions());
    api.createUser.mockReset().mockResolvedValue({ id: 'created' });
    api.saveUser.mockReset().mockResolvedValue({ success: true });
    api.feedback.mockReset().mockResolvedValue({ items: [] });
    api.experience.mockReset().mockResolvedValue({ range: { start: '2026-09-01', end: '2026-09-30', days: 30 }, items: [] });
    api.savePermissions.mockReset().mockResolvedValue({ success: true });
    api.resetPassword.mockReset().mockResolvedValue({ success: true });
    api.note.mockReset().mockImplementation(async (userId: string, note: string) => ({ userId, adminNote: note, updatedAt: new Date().toISOString() }));
    api.providers.mockReset().mockResolvedValue([]);
    api.language.mockReset().mockResolvedValue({ group: 'language', apiKey: '', apiKeyConfigured: false, models: [], model: '', baseUrl: '' });
    api.catalog.mockReset().mockResolvedValue({ providers: [], models: [], labels: {}, defaultModel: '' });
    api.sub2api.mockReset().mockResolvedValue({ baseUrl: '', adminKey: '', adminKeyConfigured: false, userId: 1, models: [], catalog: [] });
    api.prompts.mockReset().mockResolvedValue({ sources: [] });
    api.groups.mockReset().mockResolvedValue([]);
    api.createGroup.mockReset().mockResolvedValue({ id: 'group-1', name: '测试组' });
    api.deleteGroup.mockReset().mockResolvedValue({ success: true, releasedUsers: 0, deletedUsers: 0 });
    api.approveUser.mockReset().mockResolvedValue({ id: 'pending-1', username: 'newbie@example.com', approvalStatus: 'approved', isActive: true, dailyGenerationQuota: 80 });
    api.rejectUser.mockReset().mockResolvedValue({ id: 'pending-1', username: 'newbie@example.com', approvalStatus: 'rejected', isActive: false, dailyGenerationQuota: 0 });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });
  afterEach(() => { cleanup(); useAdminStore.setState({ username: null }); });

  it('shows the team identity and keeps member creation and version management available', async () => {
    mount();
    expect(await screen.findByRole('button', { name: '账户管理' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '今日消耗' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '用户数据与权限' }));
    expect(screen.getByRole('button', { name: '新增用户' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '版本管理', exact: true })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查看版本更新' })).toBeInTheDocument();
    expect(screen.getByText('一个实例对应一个团队。')).toBeInTheDocument();
  });

  it('blocks personal edition member creation while preserving existing accounts and cleanup', async () => {
    api.publicSite.mockResolvedValue({ app_edition: 'personal', team_name: '' });
    mount();
    await openAccountManagement();
    await openAccountManagement();
    expect(await screen.findByRole('tab', { name: '用户数据与权限' })).toBeInTheDocument();
    await screen.findByText('alpha');
    expect(screen.getByRole('button', { name: '新增用户' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: '新增用户名' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: '新增成员' }));
    expect(api.createUser).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '删除用户 alpha' })).toBeEnabled();
    expect(screen.getByText('个人版不可登录')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查看版本更新' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看版本更新' }));
    expect(await screen.findByRole('dialog', { name: '版本更新' })).toBeInTheDocument();
  });

  it('does not send a status reactivation while editing a historical account quota in personal edition', async () => {
    api.publicSite.mockResolvedValue({ app_edition: 'personal' });
    mount();
    await screen.findByText('alpha');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'alpha 每日额度' }), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: '保存 alpha 的配置' }));
    await waitFor(() => expect(api.saveUser).toHaveBeenCalledWith('user-1', { dailyGenerationQuota: 42 }));
  });

  it('asks before deleting a populated group and sends the selected mode', async () => {
    const openConflict = async () => {
      cleanup();
      api.groups.mockResolvedValue([{ id: 'group-1', name: '设计组' }]);
      api.deleteGroup.mockReset().mockRejectedValueOnce(backendError('分组内仍有用户，请选择解放分组或连同用户删除', {}, 409));
      mount();
      await openAccountManagement();
      fireEvent.click(await screen.findByRole('button', { name: '删除分组 设计组' }));
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('解放分组只移除分组关系');
    };

    await openConflict();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.deleteGroup).toHaveBeenCalledTimes(1);
    expect(api.deleteGroup).toHaveBeenCalledWith('group-1');

    await openConflict();
    api.deleteGroup.mockResolvedValueOnce({ success: true, releasedUsers: 2, deletedUsers: 0 });
    fireEvent.click(screen.getByRole('button', { name: '解放分组' }));
    await waitFor(() => expect(api.deleteGroup).toHaveBeenLastCalledWith('group-1', 'release'));
    expect(api.success).toHaveBeenCalledWith('分组已删除，用户已保留');

    await openConflict();
    api.deleteGroup.mockResolvedValueOnce({ success: true, releasedUsers: 0, deletedUsers: 2 });
    fireEvent.click(screen.getByRole('button', { name: '删除分组' }));
    await waitFor(() => expect(api.deleteGroup).toHaveBeenLastCalledWith('group-1', 'delete-users'));
    expect(api.success).toHaveBeenCalledWith('分组及组内用户已删除');
  });

  it('blocks owner deactivation and another account activation in personal edition', async () => {
    api.publicSite.mockResolvedValue({ app_edition: 'personal' });
    const data = accounts('owner');
    data.items.push({ ...accounts('inactive-member').items[0], id: 'user-2', isActive: false });
    data.total = 2;
    api.accounts.mockResolvedValue(data);
    mount();
    expect(await screen.findByRole('checkbox', { name: 'owner 账户启用状态' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'inactive-member 账户启用状态' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '删除用户 owner' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '删除用户 inactive-member' })).toBeEnabled();
  });

  it('makes an unknown mode visible without inventing personal restrictions', async () => {
    api.publicSite.mockRejectedValueOnce(new Error('network unavailable')).mockResolvedValueOnce({ app_edition: 'personal' });
    mount();
    expect(await screen.findByText('运行模式尚未确认。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新增用户' })).toBeEnabled();
    cleanup();
    mount();
    expect(await screen.findByText('当前为个人版。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新增用户' })).toBeDisabled();
  });

  it('renders the personal deployment mode as read-only settings', async () => {
    api.publicSite.mockResolvedValue({ app_edition: 'personal' });
    mount('settings');
    const mode = await screen.findByRole('region', { name: '部署运行模式' });
    await waitFor(() => expect(within(mode).getByText('个人版')).toBeInTheDocument());
    expect(within(mode).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(mode).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(mode).getByText('站点拥有者个人使用')).toBeInTheDocument();
  });

  it('shows the first three account models and an overflow count with every model in the tooltip', async () => {
    const data = accounts();
    data.items[0].usage.models = [1, 2, 3, 4].map(index => ({ provider: 'custom-test', providerLabel: '团队渠道', model: 'model-' + index, count: index }));
    api.accounts.mockResolvedValue(data);
    mount('accounts', 'today');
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
    const today = new Date();
    const todayValue = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
    expect(api.dashboard).toHaveBeenCalledWith({ start: todayValue, end: todayValue });
    expect(screen.getByRole('button', { name: '今天', pressed: true })).toBeInTheDocument();
    expect(screen.getByText('区间请求')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(router.state.location.search).toContain('tab=operations');
  });

  it('account search does not invalidate a slow model refresh or strand its loading state', async () => {
    mount('accounts', 'today');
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
    mount('accounts', 'today');
    await screen.findByText('alpha');
    const slow = deferred<AccountUsagePage>();
    api.accounts.mockReturnValueOnce(slow.promise);
    fireEvent.click(screen.getByRole('button', { name: '查询', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '刷新', exact: true }));
    await waitFor(() => expect(api.models).toHaveBeenCalledTimes(2));
    await act(async () => { slow.resolve(accounts('search-result')); });
    expect(screen.getByText('search-result')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /至/ })).toBeEnabled();
  });

  it('leaving and returning to a tab cannot revive old model data or a stuck spinner', async () => {
    const { router } = mount('accounts', 'today');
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
    mount('accounts', 'today');
    await screen.findByText('alpha');
    fireEvent.click(screen.getByRole('button', { name: '查询', exact: true }));
    await waitFor(() => expect(api.accounts).toHaveBeenCalledTimes(2));
    await act(async () => { slow.resolve(models(57)); });
    expect(screen.getByRole('cell', { name: '57' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /至/ })).toBeEnabled();
  });

  it('the latest same-section search wins even when a cancelled server request completes last', async () => {
    mount('accounts', 'today');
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
    expect(screen.getByRole('button', { name: /至/ })).toBeEnabled();
  });

  it('range application updates both lanes and keeps unsaved quota edits across views', async () => {
    mount('accounts', 'today');
    await screen.findByText('alpha');
    fireEvent.click(screen.getByRole('button', { name: /至/ }));
    // The panel opens on the month of the current value, which depends on the
    // clock and on the preset range. Step back one month so every cell is
    // selectable, then read the month the grid actually rendered.
    fireEvent.click(screen.getByRole('button', { name: '上个月' }));
    const label = screen.getByRole('grid').getAttribute('aria-label') || '';
    const parts = /^(\d{4})年(\d{1,2})月$/.exec(label);
    expect(parts).not.toBeNull();
    const month = `${parts![1]}-${String(parts![2]).padStart(2, '0')}`;
    const start = `${month}-05`;
    const end = `${month}-20`;
    fireEvent.click(screen.getByRole('button', { name: /开始日期/ }));
    fireEvent.click(screen.getByRole('gridcell', { name: start }));
    fireEvent.click(screen.getByRole('gridcell', { name: end }));
    fireEvent.click(screen.getByRole('button', { name: '应用时间' }));
    await waitFor(() => expect(api.accounts).toHaveBeenCalledWith(expect.objectContaining({ start, end })));
    await waitFor(() => expect(api.models).toHaveBeenCalledWith(expect.objectContaining({ start, end })));
    fireEvent.click(screen.getByRole('tab', { name: '用户数据与权限' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'alpha 每日额度' }), { target: { value: '123' } });
    fireEvent.click(screen.getByRole('tab', { name: '今日消耗' }));
    fireEvent.click(screen.getByRole('tab', { name: '用户数据与权限' }));
    expect(screen.getByRole('spinbutton', { name: 'alpha 每日额度' })).toHaveValue(123);
  });

  it('a failed section shows the backend reason while a healthy section finishes and can be retried', async () => {
    api.accounts.mockRejectedValueOnce(backendError('Usage database unavailable'));
    mount('accounts', 'today');
    expect(await screen.findByRole('alert')).toHaveTextContent('Usage database unavailable');
    expect(screen.getByRole('cell', { name: 'p', exact: true })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'm', exact: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试账户管理' }));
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
    fireEvent.click(screen.getByRole('checkbox', { name: 'alpha 账户启用状态' }));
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

  it('removes personal image-key controls while keeping platform provider configuration', async () => {
    mount();
    await screen.findByText('alpha');
    expect(screen.queryByRole('button', { name: /配置 .* 的生图 API Key/ })).not.toBeInTheDocument();
    expect(screen.queryByText('生图 Key', { exact: true })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'API 配置', exact: true })).toBeInTheDocument();
  });

  it('promotes API 配置 in sidebar hierarchy and unifies 生成日志 + 实时监控 under 监控与日志', async () => {
    const { router } = mount('monitor');
    const navButtons = within(screen.getByRole('navigation', { name: '后台导航' })).getAllByRole('button');
    expect(navButtons.map(btn => btn.textContent)).toEqual([
      '运维看板', 'API 配置', '账户管理', '监控与日志', '团队 Skill', '提示词库', '站点设置',
    ]);
    expect(screen.getByRole('button', { name: '监控与日志', exact: true })).toHaveAttribute('aria-current', 'page');
    const viewGroup = screen.getByRole('group', { name: '监控与日志视图' });
    expect(within(viewGroup).getByRole('button', { name: '实时监控' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(viewGroup).getByRole('button', { name: '生成日志' }));
    expect(router.state.location.search).toBe('?tab=logs');
    await screen.findByText('暂无日志');

    const shell = document.querySelector('.admin-redesign')!;
    expect(shell).not.toHaveClass('admin-sidebar-rail');
    fireEvent.click(screen.getByRole('button', { name: '收起侧边栏' }));
    expect(shell).toHaveClass('admin-sidebar-rail');
    fireEvent.click(screen.getByRole('button', { name: '展开侧边栏' }));
    expect(shell).not.toHaveClass('admin-sidebar-rail');
  });

  it('adds and edits an administrator-only account note without changing quota or permissions', async () => {
    mount(); await screen.findByText('alpha');
    fireEvent.click(screen.getByRole('button', { name: '编辑 alpha 的管理员备注' }));
    const dialog = screen.getByRole('dialog', { name: '编辑管理员备注' });
    expect(within(dialog).getByText(/仅管理员可见/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '保存备注' })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox', { name: '账号备注' }), { target: { value: '  设计组 / 客户 A  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存备注' }));
    await waitFor(() => expect(api.note).toHaveBeenCalledWith('user-1', '设计组 / 客户 A'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑管理员备注' })).not.toBeInTheDocument());
    expect(screen.getByText('设计组 / 客户 A')).toBeInTheDocument();
    expect(api.saveUser).not.toHaveBeenCalled(); expect(api.savePermissions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '编辑 alpha 的管理员备注' }));
    expect(screen.getByRole('textbox', { name: '账号备注' })).toHaveValue('设计组 / 客户 A');
  });

  it('clears a saved note and keeps failed saves editable for retry', async () => {
    const data = accounts(); data.items[0].adminNote = '旧备注'; api.accounts.mockResolvedValue(data);
    mount(); await screen.findByText('alpha');
    fireEvent.click(screen.getByRole('button', { name: '编辑 alpha 的管理员备注' }));
    fireEvent.click(screen.getByRole('button', { name: '清空备注' }));
    expect(screen.getByRole('textbox', { name: '账号备注' })).toHaveValue('');
    api.note.mockRejectedValueOnce(backendError('备注服务暂时不可用'));
    fireEvent.click(screen.getByRole('button', { name: '保存备注' }));
    const dialog = screen.getByRole('dialog', { name: '编辑管理员备注' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('备注服务暂时不可用');
    expect(within(dialog).getByRole('textbox', { name: '账号备注' })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: '保存备注' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑管理员备注' })).not.toBeInTheDocument());
    expect(api.note).toHaveBeenLastCalledWith('user-1', '');
    expect(screen.queryByText('旧备注')).not.toBeInTheDocument();
  });

  it('guards unsaved note drafts and discards stale account responses after a note save', async () => {
    const old = deferred<AccountUsagePage>();
    mount(); await screen.findByText('alpha');
    api.accounts.mockReturnValueOnce(old.promise);
    fireEvent.click(screen.getByRole('button', { name: '查询', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '编辑 alpha 的管理员备注' }));
    fireEvent.change(screen.getByRole('textbox', { name: '账号备注' }), { target: { value: '私有备注' } });
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '取消', exact: true }));
    expect(screen.getByRole('textbox', { name: '账号备注' })).toHaveValue('私有备注');
    // An old account read started before the save must not restore its old note.
    fireEvent.click(screen.getByRole('button', { name: '保存备注' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑管理员备注' })).not.toBeInTheDocument());
    await act(async () => old.resolve(accounts()));
    expect(screen.getByText('私有备注')).toBeInTheDocument();
  });

  it('locks note fields while saving and ignores a result after the dashboard unmounts', async () => {
    const pending = deferred<{ userId: string; adminNote: string; updatedAt: string }>();
    api.note.mockReturnValueOnce(pending.promise);
    const view = mount(); await screen.findByText('alpha');
    fireEvent.click(screen.getByRole('button', { name: '编辑 alpha 的管理员备注' }));
    fireEvent.change(screen.getByRole('textbox', { name: '账号备注' }), { target: { value: '私有草稿' } });
    fireEvent.click(screen.getByRole('button', { name: '保存备注' }));
    expect(screen.getByRole('textbox', { name: '账号备注' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '关闭管理员备注' })).toBeDisabled();
    api.success.mockClear(); view.unmount();
    await act(async () => pending.resolve({ userId: 'user-1', adminNote: '私有草稿', updatedAt: new Date().toISOString() }));
    expect(api.success).not.toHaveBeenCalled();
  });

  it('updates only quota without resubmitting an unchanged activation state', async () => {
    mount();
    await screen.findByText('alpha');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'alpha 每日额度' }), { target: { value: '88' } });
    fireEvent.click(screen.getByRole('button', { name: '保存 alpha 的配置' }));
    await waitFor(() => expect(api.saveUser).toHaveBeenCalledWith('user-1', { dailyGenerationQuota: 88 }));
  });

  it('saves visible preset permission without overwriting hidden legacy permission flags', async () => {
    const data = accounts();
    data.items[0].permissions.canUseProductSuite = false;
    data.items[0].permissions.canUseSharedPresets = false;
    api.accounts.mockResolvedValue(data);
    mount();
    await screen.findByText('alpha');
    fireEvent.click(screen.getByRole('checkbox', { name: 'alpha 管理员预设权限' }));
    fireEvent.click(screen.getByRole('button', { name: '保存权限' }));
    await waitFor(() => expect(api.savePermissions).toHaveBeenCalledWith('user-1', { canUseSharedPresets: true }));
  });

  it('rejects an empty quota instead of silently saving zero', async () => {
    mount(); await screen.findByText('alpha');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'alpha 每日额度' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '保存 alpha 的配置' }));
    expect(api.saveUser).not.toHaveBeenCalled();
    expect(api.error).toHaveBeenCalledWith('每日额度必须是 0 到 100000 之间的整数');
  });

  it('locks a user draft while saving so subsequent edits cannot be lost on completion', async () => {
    const pending = deferred<unknown>(); api.saveUser.mockReturnValue(pending.promise);
    mount(); await screen.findByText('alpha');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'alpha 每日额度' }), { target: { value: '88' } });
    fireEvent.click(screen.getByRole('button', { name: '保存 alpha 的配置' }));
    expect(screen.getByRole('spinbutton', { name: 'alpha 每日额度' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'alpha 账户启用状态' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'alpha 画廊权限' })).toBeDisabled();
    await act(async () => pending.resolve({ success: true }));
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'alpha 每日额度' })).toBeEnabled());
  });

  it('updates managed-user permissions from the account row', async () => {
    mount();
    await screen.findByText('alpha');
    expect(screen.queryByRole('checkbox', { name: 'alpha 主图＋子图权限' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'alpha 画廊权限' }));
    fireEvent.click(screen.getByRole('button', { name: '保存权限' }));
    await waitFor(() => expect(api.savePermissions).toHaveBeenCalledWith('user-1', { canUseGallery: false }));
  });

  it('deletes through an in-page confirmation even when the embedded browser blocks native confirm', async () => {
    vi.mocked(window.confirm).mockImplementation(() => { throw new Error('Native dialogs are blocked'); });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    expect(screen.getByRole('alertdialog', { name: '删除用户 alpha' })).toBeInTheDocument();
    expect(api.removeUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认删除', exact: true }));
    await waitFor(() => expect(api.removeUser).toHaveBeenCalledExactlyOnceWith('user-1'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it('keeps a failed deletion visible and retries only the confirmed account once', async () => {
    const pending = deferred<{ success: true; username: string; retainedImages: number }>();
    api.removeUser.mockRejectedValueOnce(backendError('删除暂时失败')).mockReturnValueOnce(pending.promise);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除', exact: true }));
    const dialog = screen.getByRole('alertdialog', { name: '删除用户 alpha' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('删除暂时失败');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除', exact: true }));
    expect(within(dialog).getByRole('button', { name: '删除中…', exact: true })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '取消', exact: true })).toBeDisabled();
    expect(api.removeUser).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve({ success: true, username: 'alpha', retainedImages: 0 }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('closes delete confirmation with Escape without issuing a delete request', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.removeUser).not.toHaveBeenCalled();
  });

  it('deletes an unrelated account with the original one-argument request and filters a stale list refresh', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除', exact: true }));
    await waitFor(() => expect(api.removeUser.mock.calls).toEqual([['user-1']]));
    await waitFor(() => expect(screen.queryByRole('button', { name: '删除用户 alpha' })).toBeNull());
    expect(api.deletionOptions).not.toHaveBeenCalled();
    expect(api.success).toHaveBeenCalledWith('已删除 alpha，保留 1 条历史记录');
  });

  it('does not delete when the in-page confirmation is cancelled', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    const dialog = screen.getByRole('alertdialog', { name: '删除用户 alpha' });
    expect(within(dialog).getByText(/此操作不可撤销/)).toBeInTheDocument();
    expect(api.removeUser).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消', exact: true }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.removeUser).not.toHaveBeenCalled();
    expect(api.deletionOptions).not.toHaveBeenCalled();
  });

  it('requires an explicit receiver after 409 and cancellation sends no transfer deletion', async () => {
    api.removeUser.mockRejectedValueOnce(transferRequired());
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: '移交并删除用户' });
    expect(within(dialog).getByText(/关联 2 个项目、3 个创作方案/)).toBeInTheDocument();
    await within(dialog).findByRole('option', { name: 'beta' });
    expect(within(dialog).getByRole('combobox', { name: '接收用户' })).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: '移交并删除' })).toBeDisabled();
    expect(api.deletionOptions).toHaveBeenCalledWith('user-1');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.removeUser.mock.calls).toEqual([['user-1']]);
    expect(screen.getByRole('button', { name: '删除用户 alpha' })).toBeInTheDocument();
  });

  it('searches receivers then transfers and deletes only after the administrator selects and confirms', async () => {
    api.removeUser.mockRejectedValueOnce(transferRequired());
    api.deletionOptions.mockResolvedValueOnce(deletionOptions('beta', 'user-2', true)).mockResolvedValueOnce(deletionOptions('gamma', 'user-3'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: '移交并删除用户' });
    await within(dialog).findByText(/前 50 个候选/);
    fireEvent.change(within(dialog).getByRole('textbox', { name: '搜索接收用户' }), { target: { value: ' gamma ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '搜索', exact: true }));
    await within(dialog).findByRole('option', { name: 'gamma' });
    expect(api.deletionOptions).toHaveBeenLastCalledWith('user-1', 'gamma');
    expect(within(dialog).getByRole('button', { name: '移交并删除' })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('combobox', { name: '接收用户' }), { target: { value: 'user-3' } });
    expect(api.removeUser).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '移交并删除' }));
    await waitFor(() => expect(api.removeUser.mock.calls).toEqual([['user-1'], ['user-1', 'user-3']]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: '删除用户 alpha' })).toBeNull();
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it('keeps a rejected transfer visible when the receiver becomes inactive and allows choosing a new receiver', async () => {
    api.removeUser.mockRejectedValueOnce(transferRequired()).mockRejectedValueOnce(backendError('接收用户已停用，请重新选择', {}, 409));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: '移交并删除用户' });
    await within(dialog).findByRole('option', { name: 'beta' });
    fireEvent.change(within(dialog).getByRole('combobox', { name: '接收用户' }), { target: { value: 'user-2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '移交并删除' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('接收用户已停用，请重新选择');
    expect(screen.getByRole('button', { name: '删除用户 alpha' })).toBeInTheDocument();
    api.deletionOptions.mockResolvedValueOnce(deletionOptions('gamma', 'user-3'));
    fireEvent.click(within(dialog).getByRole('button', { name: '搜索', exact: true }));
    await within(dialog).findByRole('option', { name: 'gamma' });
    expect(within(dialog).getByRole('combobox', { name: '接收用户' })).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: '移交并删除' })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('combobox', { name: '接收用户' }), { target: { value: 'user-3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '移交并删除' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.removeUser.mock.calls).toEqual([['user-1'], ['user-1', 'user-2'], ['user-1', 'user-3']]);
  });

  it('retries receiver loading errors without deleting or choosing a receiver automatically', async () => {
    api.removeUser.mockRejectedValueOnce(transferRequired());
    api.deletionOptions.mockRejectedValueOnce(backendError('接收用户暂时无法加载'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: '移交并删除用户' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('接收用户暂时无法加载');
    fireEvent.click(within(dialog).getByRole('button', { name: '重试接收用户' }));
    await within(dialog).findByRole('option', { name: 'beta' });
    expect(within(dialog).getByRole('combobox', { name: '接收用户' })).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: '移交并删除' })).toBeDisabled();
    expect(api.removeUser.mock.calls).toEqual([['user-1']]);
  });

  it('ignores a stale receiver search response and an options response after cancellation', async () => {
    api.removeUser.mockRejectedValueOnce(transferRequired());
    const old = deferred<ReturnType<typeof deletionOptions>>();
    const latest = deferred<ReturnType<typeof deletionOptions>>();
    api.deletionOptions.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: '移交并删除用户' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '搜索接收用户' }), { target: { value: 'gamma' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '搜索', exact: true }));
    await act(async () => { latest.resolve(deletionOptions('gamma', 'user-3')); });
    expect(within(dialog).getByRole('option', { name: 'gamma' })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await act(async () => { old.resolve(deletionOptions()); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.removeUser.mock.calls).toEqual([['user-1']]);
  });

  it('a 503 after account deletion removes active actions and retries cleanup with the same ID', async () => {
    api.removeUser.mockRejectedValueOnce(backendError('Worker cleanup unavailable', {
      userDeleted: true, cleanupPending: true, retryable: true,
    }));
    const { router } = mount();
    fireEvent.click(await screen.findByRole('button', { name: '删除用户 alpha' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除', exact: true }));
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

  it('requires positive quota allocation when approving a pending registration request', async () => {
    api.accounts.mockResolvedValue({
      ...accounts(),
      pendingApprovals: [{
        id: 'pending-1',
        username: 'newbie@example.com',
        approvalStatus: 'pending',
        isActive: false,
        dailyGenerationQuota: 0,
        imageExecution: 'server',
        createdAt: '2026-11-21T02:00:00.000Z',
        permissions: {
          canUseWorkspace: true,
          canUseProductTools: true,
          canUseProductSuite: true,
          canUseGallery: true,
          canUseSharedPresets: true,
        },
      }],
    });

    mount('accounts', 'today');
    const panel = await screen.findByRole('region', { name: '待审核注册申请' });
    expect(within(panel).getByText('newbie@example.com')).toBeInTheDocument();

    const quotaInput = within(panel).getByLabelText('为 newbie@example.com 分配每日额度') as HTMLInputElement;
    expect(quotaInput.value).toBe('50');

    // Rejects 0 quota before calling backend
    fireEvent.change(quotaInput, { target: { value: '0' } });
    fireEvent.click(within(panel).getByRole('button', { name: '同意并分配额度' }));
    expect(api.error).toHaveBeenCalledWith(expect.stringContaining('1 到 100000'));
    expect(api.approveUser).not.toHaveBeenCalled();

    // Allocates 80 quota and approves
    fireEvent.change(quotaInput, { target: { value: '80' } });
    fireEvent.click(within(panel).getByRole('button', { name: '同意并分配额度' }));
    await waitFor(() => expect(api.approveUser).toHaveBeenCalledWith('pending-1', 80));
    expect(api.success).toHaveBeenCalledWith(expect.stringContaining('80'));
  });

  it('surfaces pending registration count on operations dashboard and navigates to accounts tab', async () => {
    api.dashboard.mockResolvedValue({
      range: { start: '2026-09-01', end: '2026-09-14', days: 14 },
      todayImages: 2,
      pendingApprovalCount: 2,
      rangeSummary: { total: 12, imageSuccess: 9, kept: 3, failed: 2, pending: 1, keepRate: 33.33 },
      providers: [{ provider: 'platform', isActive: true }],
      recentImages: [],
    });

    const { router } = mount('operations', 'today');
    const reviewBtn = await screen.findByRole('button', { name: '前往账户管理审核' });
    expect(reviewBtn.closest('[role="status"]')).toHaveTextContent('2 个新注册账号等待管理员审核并分配额度');
    fireEvent.click(reviewBtn);
    await waitFor(() => expect(router.state.location.search).toContain('tab=accounts'));
  });

  it('toggles instant auto-approve 50-quota quick registration directly from accounts tab', async () => {
    mount('accounts', 'today');
    const toggle = await screen.findByRole('checkbox', { name: '免审核快速注册（默认分配 50 张每日额度）' }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    fireEvent.click(toggle);
    await waitFor(() => expect(api.saveSite).toHaveBeenCalledWith({ register_auto_approve: 'true' }));
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(api.success).toHaveBeenCalledWith(expect.stringContaining('50'));
  });
});
