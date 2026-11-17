import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  site: vi.fn(), storage: vi.fn(), save: vi.fn(), proxy: vi.fn(), saveProxy: vi.fn(), testProxy: vi.fn(), clearProxy: vi.fn(),
  password: vi.fn(), error: vi.fn(), feedback: vi.fn(),
}));
vi.mock('../src/api', async original => ({
  ...await original<typeof ActualApi>(),
  getSiteConfig: api.site, getStorageInfo: api.storage, updateSiteConfig: api.save,
  getOutboundProxy: api.proxy, updateOutboundProxy: api.saveProxy, testOutboundProxy: api.testProxy,
  clearOutboundProxy: api.clearProxy, changeAdminPassword: api.password,
  getAdminFeedback: api.feedback, deleteAdminFeedback: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: api.error } }));
import { SettingsTab } from '../src/components/admin/SettingsTab';
import { ApplicationProfileContext } from '../src/contexts/ApplicationProfile';

const proxy = { url: 'socks5h://proxy.test:1080', username: 'proxy-user', passwordConfigured: true, enabled: true };
const backendError = (message: string) => Object.assign(new Error('HTTP 503'), { response: { data: { error: message } } });
const mount = () => render(<MemoryRouter><SettingsTab /></MemoryRouter>);
beforeEach(() => {
  api.site.mockReset().mockResolvedValue({ site_name: 'Keep site', default_provider: 'never-submit', default_model: 'never-submit', historical_dirty_key: 'ignored', imgbb_api_key_configured: 'true', imgbb_api_key: '', upload_dir: '/images', video_upload_dir: '/videos', max_ai_concurrency: '4', login_rate_limit: '5', generate_rate_limit: '20' });
  api.storage.mockReset().mockResolvedValue({ uploadDir: '/images', videoUploadDir: '/videos', imageCount: 3, completedCount: 2, videoCount: 4, completedVideoCount: 3, localVideoCount: 2 });
  api.proxy.mockReset().mockResolvedValue(proxy);
  api.save.mockReset().mockResolvedValue({ success: true });
  api.saveProxy.mockReset().mockResolvedValue(proxy);
  api.testProxy.mockReset().mockResolvedValue({ ok: true, egressIp: '127.0.0.1' });
  api.clearProxy.mockReset().mockResolvedValue({ ...proxy, url: '', username: '', enabled: false, passwordConfigured: false });
  api.password.mockReset();
  api.feedback.mockReset().mockResolvedValue({ items: [] });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(cleanup);

describe('extracted settings retain storage, proxy, limits and account security behavior', () => {
  it('shows the enforced personal privacy rule without overwriting the stored team preference', async () => {
    api.site.mockResolvedValue({ site_name: 'Keep site', allow_public: 'true', app_edition: 'personal', team_name: 'Private metadata' });
    render(<MemoryRouter><ApplicationProfileContext.Provider value={{ edition: 'personal', label: '个人版', teamName: '', legacy: false }}><SettingsTab /></ApplicationProfileContext.Provider></MemoryRouter>);
    await screen.findByDisplayValue('Keep site');
    fireEvent.click(screen.getByRole('button', { name: '生成与存储', exact: true }));
    const publish = screen.getByRole('checkbox', { name: '允许将新生成图片公开到画廊' });
    expect(publish).toBeDisabled();
    expect(publish).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '保存所有设置' }));
    await waitFor(() => expect(api.save).toHaveBeenCalledOnce());
    expect(api.save.mock.calls[0][0].allow_public).toBe('true');
    expect(api.save.mock.calls[0][0]).not.toHaveProperty('app_edition');
    expect(api.save.mock.calls[0][0]).not.toHaveProperty('team_name');
  });
  it('omits retired JEV section and toggles the infinite canvas creation module', async () => {
    api.site.mockResolvedValue({ site_name: 'Keep site', jev_api_key: 'retired-key', jev_api_key_configured: 'true', clear_jev_api_key: 'true', infinite_canvas_enabled: 'false', infinite_canvas_url: '' });
    mount();
    await screen.findByDisplayValue('Keep site');
    expect(screen.queryByRole('button', { name: '接口接入' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sub2API' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '网络与接口', exact: true }));
    expect(screen.queryByText(/Jev 调整|TypeSafe API Key/)).not.toBeInTheDocument();
    expect(screen.getByText('视频参考图图床 · ImgBB API Key')).toBeInTheDocument();
    expect(screen.getByText('联网搜索（品类实拍）')).toBeInTheDocument();
    const canvasToggle = screen.getByRole('checkbox', { name: '启用无限画布模块' });
    expect(canvasToggle).not.toBeChecked();
    fireEvent.click(canvasToggle);
    expect(canvasToggle).toBeChecked();
    expect(screen.getByRole('link', { name: '打开预览' })).toHaveAttribute('href', 'https://canvas.best');
    fireEvent.change(screen.getByLabelText('无限画布地址'), { target: { value: 'https://canvas.example.com' } });
    expect(screen.getByRole('link', { name: '打开预览' })).toHaveAttribute('href', 'https://canvas.example.com');
    fireEvent.click(screen.getByRole('button', { name: '保存所有设置' }));
    await waitFor(() => expect(api.save).toHaveBeenCalledOnce());
    expect(api.save.mock.calls[0][0]).toMatchObject({ infinite_canvas_enabled: 'true', infinite_canvas_url: 'https://canvas.example.com' });
    expect(JSON.stringify(api.save.mock.calls[0][0])).not.toMatch(/jev|retired-key/);
  });
  it('saves only settings-owned whitelist fields, both storage paths, limits, announcement revision and explicit secret clearing', async () => {
    mount();
    await screen.findByDisplayValue('Keep site');
    fireEvent.click(screen.getByRole('button', { name: '生成与存储', exact: true }));
    fireEvent.change(screen.getByRole('textbox', { name: '自定义存储目录' }), { target: { value: '/new-images' } });
    fireEvent.change(screen.getByRole('textbox', { name: '自定义视频保存目录' }), { target: { value: '/new-videos' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: '全程序瞬时并发数' }), { target: { value: '8' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: '登录限流 (15 分钟内最多尝试)' }), { target: { value: '9' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: '生成限流 (每小时最多生成)' }), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: '网络与接口', exact: true }));
    fireEvent.click(screen.getByRole('checkbox', { name: '清除已保存的 ImgBB 密钥' }));
    fireEvent.click(screen.getByRole('button', { name: '基础与公告', exact: true }));
    fireEvent.click(screen.getByRole('checkbox', { name: '启用公告' }));
    fireEvent.change(screen.getByRole('textbox', { name: '公告标题' }), { target: { value: 'Release' } });
    fireEvent.change(screen.getByRole('textbox', { name: /公告内容/ }), { target: { value: 'Release details' } });
    fireEvent.click(screen.getByRole('button', { name: '保存所有设置' }));
    await waitFor(() => expect(api.save).toHaveBeenCalledOnce());
    expect(api.save.mock.calls[0][0]).toMatchObject({ upload_dir: '/new-images', video_upload_dir: '/new-videos', max_ai_concurrency: '8', login_rate_limit: '9', generate_rate_limit: '50', clear_imgbb_api_key: 'true', imgbb_api_key: '', announcement_title: 'Release', announcement_content: 'Release details', announcement_revision: expect.stringMatching(/^v1-/) });
    for (const key of ['default_provider', 'default_model', 'historical_dirty_key', 'imgbb_api_key_configured']) expect(api.save.mock.calls[0][0]).not.toHaveProperty(key);
  });

  it('labels the site-wide cap and shows effective read-only rate limits without saving them', async () => {
    api.site.mockResolvedValue({ max_daily_gen: '50', effective_login_rate_limit: '100', effective_generate_rate_limit: '500' });
    mount();
    await screen.findByDisplayValue('50');
    fireEvent.click(screen.getByRole('button', { name: '生成与存储', exact: true }));
    const cap = screen.getByRole('spinbutton', { name: '全站每日生成总上限' });
    expect(cap).toHaveAttribute('min', '1');
    expect(cap).toHaveAttribute('max', '10000');
    expect(screen.getByText('所有账户当日图片与视频任务合计；个人额度在“账户消耗”中单独设置')).toBeInTheDocument();
    expect(screen.getByLabelText('登录限流 (15 分钟内最多尝试)')).toHaveAttribute('placeholder', '当前生效：100');
    expect(screen.getByLabelText('生成限流 (每小时最多生成)')).toHaveAttribute('placeholder', '当前生效：500');
    fireEvent.click(screen.getByRole('button', { name: '保存所有设置' }));
    await waitFor(() => expect(api.save).toHaveBeenCalledOnce());
    expect(api.save.mock.calls[0][0]).not.toHaveProperty('effective_login_rate_limit');
    expect(api.save.mock.calls[0][0]).not.toHaveProperty('effective_generate_rate_limit');
  });

  it('reports a post-save storage refresh failure instead of silently swallowing it', async () => {
    mount();
    await screen.findByText('/images');
    api.storage.mockRejectedValueOnce(backendError('Storage refresh failed'));
    fireEvent.click(screen.getByRole('button', { name: '保存所有设置' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage refresh failed');
    expect(screen.getByRole('button', { name: '保存所有设置' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '重试存储信息' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('keeps feedback load errors scoped and retries without claiming there are no submissions', async () => {
    api.feedback.mockRejectedValueOnce(backendError('Feedback service unavailable'));
    mount();
    await screen.findByDisplayValue('Keep site');
    fireEvent.change(screen.getByRole('textbox', { name: '站点名称' }), { target: { value: 'Unsaved draft' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存所有设置' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '用户反馈', exact: true }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Feedback service unavailable');
    expect(screen.queryByText('暂无反馈')).not.toBeInTheDocument();
    api.feedback.mockResolvedValueOnce({ items: [{ id: 'feedback-one', username: 'alice', content: 'Please keep this submission', createdAt: '2026-01-01T00:00:00Z' }] });
    fireEvent.click(screen.getByRole('button', { name: '重试用户反馈' }));
    expect(await screen.findByText('Please keep this submission')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(api.feedback).toHaveBeenCalledTimes(2);
    expect(api.site).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '基础与公告', exact: true }));
    expect(screen.getByRole('textbox', { name: '站点名称' })).toHaveValue('Unsaved draft');
  });

  it('shows an empty feedback state only after a successful empty response', async () => {
    let resolveFeedback!: (value: { items: [] }) => void;
    api.feedback.mockReturnValueOnce(new Promise(resolve => { resolveFeedback = resolve; }));
    mount();
    await screen.findByDisplayValue('Keep site');
    fireEvent.click(screen.getByRole('button', { name: '用户反馈', exact: true }));
    expect(screen.getByRole('status')).toHaveTextContent('用户反馈加载中');
    expect(screen.queryByText('暂无反馈')).not.toBeInTheDocument();
    await act(async () => { resolveFeedback({ items: [] }); });
    expect(screen.getByText('暂无反馈')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('proxy failure does not hide storage or site settings; retry, test, save and clear remain available', async () => {
    api.proxy.mockRejectedValueOnce(backendError('Proxy configuration unavailable'));
    mount();
    fireEvent.click(screen.getByRole('button', { name: '网络与接口', exact: true }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Proxy configuration unavailable');
    expect(screen.getByDisplayValue('Keep site')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试全局出站代理' }));
    await screen.findByDisplayValue(proxy.url);
    fireEvent.click(screen.getByRole('button', { name: '保存', exact: true }));
    await waitFor(() => expect(api.saveProxy).toHaveBeenCalledWith({ url: proxy.url, username: 'proxy-user', password: undefined, enabled: true }));
    api.testProxy.mockResolvedValueOnce({ ok: false, error: 'CONNECT denied by upstream' });
    fireEvent.click(screen.getByRole('button', { name: '测试连通' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('CONNECT denied by upstream');
    fireEvent.click(screen.getByRole('button', { name: '重试代理操作' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '清除', exact: true }));
    await waitFor(() => expect(api.clearProxy).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('textbox', { name: '代理 URL' })).toHaveValue(''));
  });

  it('admin password preserves unicode/UTF-8 validation and detailed backend errors', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '账户安全', exact: true }));
    fireEvent.change(screen.getByLabelText('当前密码'), { target: { value: 'old-password' } });
    fireEvent.change(screen.getByLabelText('新密码', { exact: true }), { target: { value: '密'.repeat(25) } });
    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: '密'.repeat(25) } });
    fireEvent.click(screen.getByRole('button', { name: '修改管理员密码' }));
    expect(api.error).toHaveBeenCalledWith('管理员新密码不能超过 72 个 UTF-8 字节');
    expect(api.password).not.toHaveBeenCalled();
    api.password.mockRejectedValueOnce(backendError('Current password incorrect'));
    fireEvent.change(screen.getByLabelText('新密码', { exact: true }), { target: { value: 'valid-password-123' } });
    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'valid-password-123' } });
    fireEvent.click(screen.getByRole('button', { name: '修改管理员密码' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Current password incorrect');
    expect(screen.getByRole('button', { name: '修改管理员密码' })).toBeEnabled();
  });
});
