import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminRoute } from '../src/components/layout/AdminRoute';
import { useAdminStore, useUserStore } from '../src/store';
import toast from 'react-hot-toast';

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
const originalAdapter = axios.defaults.adapter;
const adapter = vi.fn<(config: InternalAxiosRequestConfig) => Promise<AxiosResponse>>();
let UserLoginPage: typeof import('../src/pages/UserLoginPage')['UserLoginPage'];
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };

beforeAll(async () => {
  axios.defaults.adapter = config => adapter(config);
  ({ UserLoginPage } = await import('../src/pages/UserLoginPage'));
});
afterAll(() => { axios.defaults.adapter = originalAdapter; });
beforeEach(() => {
  adapter.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  useAdminStore.getState().logout();
  useUserStore.getState().logout();
});
afterEach(cleanup);
function user() {
  useUserStore.getState().setAuth('user-token', 'alice');
  useUserStore.getState().applyProfile('user-token', { id: 'u1', username: 'alice', permissions });
}
function routerAt(entry: string, login = true) {
  const router = createMemoryRouter([
    { path: '/login', element: login ? <UserLoginPage /> : <p>登录页面</p> },
    // Keep the opposite endpoint a sentinel in red tests, rather than hanging in the known login/admin loop.
    { path: '/admin/*', element: login ? <p>管理后台</p> : <AdminRoute />, children: [{ path: '*', element: <p>管理后台</p> }] },
    { path: '*', element: <p>安全落点</p> },
  ], { initialEntries: [entry] });
  render(<RouterProvider router={router} />);
  return router;
}

describe('real-router account redirects', () => {
  it.each(['/canvas', '/canvas/old-project', '/asset-library', '/inspiration', '/image-chat', '/image-chat?session=existing'])('rejects the removed module login redirect %s', async target => {
    user(); const router = routerAt('/login?redirect=' + encodeURIComponent(target));
    await waitFor(() => expect(router.state.location.pathname).toBe('/workspace'));
  });
  it('sends a non-admin user directly to no-access rather than starting a login loop', async () => {
    user();
    const router = routerAt('/admin/dashboard', false);
    await waitFor(() => expect(router.state.location.pathname).toBe('/no-access'));
  });
  it('preserves the requested admin path and query for an unauthenticated visitor', async () => {
    const router = routerAt('/admin/dashboard?tab=users', false);
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(new URLSearchParams(router.state.location.search).get('redirect')).toBe('/admin/dashboard?tab=users');
  });
  it('admits an authenticated admin', () => {
    useAdminStore.getState().setAuth('admin-token', 'admin');
    routerAt('/admin/dashboard', false);
    expect(screen.getByText('管理后台')).toBeInTheDocument();
  });
  it.each(['/admin/dashboard', '/admin-embedded', '/platform-admin'])('blocks the ordinary-user redirect %s', async redirect => {
    user();
    const router = routerAt(`/login?redirect=${encodeURIComponent(redirect)}`);
    await waitFor(() => expect(router.state.location.pathname).toBe('/no-access'));
  });
  it.each([
    '/login', '/login?redirect=/login', '/admin/login', '//outside.example/path', '/\\outside.example/path',
    '/%5c%5coutside.example/path', '/%2flogin', '/unknown', '/gallery/../login', 'https://outside.example/path',
  ])('rejects unsafe, unreachable or looping redirect %s', async redirect => {
    user();
    const router = routerAt(`/login?redirect=${encodeURIComponent(redirect)}`);
     await waitFor(() => expect(router.state.location.pathname).toBe('/workspace'));
  });
  it('preserves an allowed internal path, query and hash', async () => {
    user();
    const router = routerAt(`/login?redirect=${encodeURIComponent('/gallery?mine=1#recent')}`);
    await waitFor(() => expect(router.state.location.pathname).toBe('/gallery'));
    expect(router.state.location.search).toBe('?mine=1');
    expect(router.state.location.hash).toBe('#recent');
  });
  it.each(['/mask-edit', '/agent?session=existing-conversation'])('preserves the creative conversation redirect %s', async target => {
    user();
    const router = routerAt('/login?redirect=' + encodeURIComponent(target));
    await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe(target));
  });
  it('preserves /canvas redirect when infinite canvas is enabled in public site config', async () => {
    adapter.mockImplementation(config => Promise.resolve({
      config,
      headers: {},
      status: 200,
      statusText: 'OK',
      data: (config.url || '').includes('/config/site')
        ? { infinite_canvas_enabled: 'true', infinite_canvas_url: 'https://canvas.best' }
        : { token: 'canvas-user', username: 'alice', isAdmin: false },
    }));
    const router = routerAt('/login?redirect=%2Fcanvas');
    await waitFor(() => expect(adapter).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'password' } });
    fireEvent.submit(screen.getByRole('button', { name: '继续进入' }).closest('form')!);
    await screen.findByRole('dialog', { name: '登录成功' });
    act(() => { fireEvent.keyDown(window, { key: 'Enter' }); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/canvas'));
  });
  it('chooses a permitted module instead of a denied user module', async () => {
    user();
    useUserStore.setState({ permissions: { ...permissions, canUseWorkspace: false, canUseProductTools: false, canUseProductSuite: false } });
    const router = routerAt('/login?redirect=/workspace');
    await waitFor(() => expect(router.state.location.pathname).toBe('/gallery'));
  });
  it.each(['/image-compress', '/product-suite'])('redirects to compression from %s without generation permissions', async path => {
    user();
    useUserStore.setState({ permissions: { ...permissions, canUseWorkspace: false, canUseProductSuite: false } });
    const router = routerAt(`/login?redirect=${encodeURIComponent(path)}`);
    await waitFor(() => expect(router.state.location.pathname).toBe('/image-compress'));
  });

  it('offers compression when only the removed suite permission remains', async () => {
    user();
    useUserStore.setState({ permissions: { ...permissions, canUseWorkspace: false, canUseGallery: false } });
    const router = routerAt('/login');
    await waitFor(() => expect(router.state.location.pathname).toBe('/image-compress'));
  });

  it.each([false, true])('uses the newly authenticated role for redirect (admin=%s)', async isAdmin => {
    adapter.mockImplementation(config => Promise.resolve({ config, headers: {}, status: 200, statusText: 'OK',
      data: { token: 'new-user', username: 'alice', isAdmin, ...(isAdmin ? { adminToken: 'new-admin' } : {}) },
    }));
    const router = routerAt('/login?redirect=/admin/dashboard');
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'password' } });
    fireEvent.submit(screen.getByRole('button', { name: '继续进入' }).closest('form')!);
    await screen.findByRole('dialog', { name: '登录成功' });
    act(() => { fireEvent.keyDown(window, { key: 'Enter' }); });
    await waitFor(() => expect(router.state.location.pathname).toBe(isAdmin ? '/admin/dashboard' : '/no-access'));
  });

  it.each(['超', 'it', 'legacy-admin-'.padEnd(64, 'x')])('allows the browser to submit the existing administrator name %s', async username => {
    adapter.mockImplementation(config => Promise.resolve({ config, headers: {}, status: 200, statusText: 'OK',
      data: (config.url || '').includes('/user-auth/login')
        ? { token: 'compatible-admin-user', username, isAdmin: true, adminToken: 'compatible-admin' }
        : {},
    }));
    const router = routerAt('/login?redirect=/admin/dashboard');
    const usernameInput = screen.getByLabelText('用户名') as HTMLInputElement;
    fireEvent.change(usernameInput, { target: { value: username } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'password' } });
    const form = usernameInput.closest('form')!;
    // fireEvent.submit bypasses native validation; explicitly check the real
    // input/form constraints so a browser-only lockout cannot pass this test.
    expect(usernameInput.checkValidity()).toBe(true);
    expect(form.checkValidity()).toBe(true);
    fireEvent.submit(form);
    await screen.findByRole('dialog', { name: '登录成功' });
    expect(useAdminStore.getState().username).toBe(username);
    expect(adapter.mock.calls.some(([config]) => (config.url || '').includes('/user-auth/login')
      && JSON.parse(config.data).username === username)).toBe(true);
    act(() => { fireEvent.keyDown(window, { key: 'Enter' }); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/dashboard'));
  });

  it.each(['resolve', 'reject'] as const)('ignores a late login %s after a different session is established', async outcome => {
    let finish!: () => void;
    adapter.mockImplementation(config => {
      if ((config.url || '').includes('/config/site')) {
        return Promise.resolve({ config, headers: {}, status: 200, statusText: 'OK', data: {} });
      }
      return new Promise((resolve, reject) => {
        finish = () => outcome === 'resolve'
          ? resolve({ config, headers: {}, status: 200, statusText: 'OK', data: { token: 'old-login', username: 'old-user', isAdmin: false } })
          : reject(new AxiosError('Old login failure', 'ERR_BAD_REQUEST', config));
      });
    });
    routerAt('/login');
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'password' } });
    fireEvent.submit(screen.getByRole('button', { name: '继续进入' }).closest('form')!);
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    act(() => {
      useUserStore.getState().setAuth('new-user-token', 'bob');
      useAdminStore.getState().setAuth('new-admin-token', 'bob');
    });
    await act(async () => { finish(); });
    expect(useUserStore.getState().token).toBe('new-user-token');
    expect(useUserStore.getState().username).toBe('bob');
    expect(useAdminStore.getState().token).toBe('new-admin-token');
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('settles with the actual login page and admin guard mounted in the same router', async () => {
    user();
    const router = createMemoryRouter([
      { path: '/login', element: <UserLoginPage /> },
      { path: '/admin/*', element: <AdminRoute />, children: [{ path: '*', element: <p>管理后台</p> }] },
      { path: '/no-access', element: <p>没有后台权限</p> },
    ], { initialEntries: ['/admin/dashboard'] });
    render(<RouterProvider router={router} />);
    await screen.findByText('没有后台权限');
    expect(router.state.location.pathname).toBe('/no-access');
    expect(adapter).not.toHaveBeenCalled();
  });

  it('pre-fills remembered username and password on a new webpage session and clears when unchecked', async () => {
    adapter.mockImplementation(config => Promise.resolve({
      config,
      headers: {},
      status: 200,
      statusText: 'OK',
      data: (config.url || '').includes('/config/site')
        ? {}
        : { token: 'session-token-1', username: 'alice', isAdmin: false },
    }));

    routerAt('/login');
    const userField = screen.getByLabelText('用户名') as HTMLInputElement;
    const passField = screen.getByLabelText('密码') as HTMLInputElement;
    const rememberBox = screen.getByRole('checkbox', { name: '记住账号' }) as HTMLInputElement;
    expect(rememberBox.checked).toBe(false);

    fireEvent.change(userField, { target: { value: 'alice' } });
    fireEvent.change(passField, { target: { value: 'MySecret#2026' } });
    fireEvent.click(rememberBox);
    expect(rememberBox.checked).toBe(true);
    fireEvent.submit(screen.getByRole('button', { name: '继续进入' }).closest('form')!);
    await screen.findByRole('dialog', { name: '登录成功' });

    // Stored payload in localStorage must remember only the username, never the password
    const rawSaved = localStorage.getItem('ai-draw-remembered-login') || '';
    expect(rawSaved).toBeTruthy();
    expect(rawSaved).not.toContain('MySecret#2026');

    // Simulate opening a brand-new browser tab (sessionStorage cleared, localStorage kept)
    cleanup();
    sessionStorage.clear();
    useUserStore.getState().logout();

    routerAt('/login');
    expect((screen.getByLabelText('用户名') as HTMLInputElement).value).toBe('alice');
    expect((screen.getByLabelText('密码') as HTMLInputElement).value).toBe('');
    const reopenedRemember = screen.getByRole('checkbox', { name: '记住账号' }) as HTMLInputElement;
    expect(reopenedRemember.checked).toBe(true);

    // Unchecking immediately clears stored account for next visit while keeping current input text
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'MySecret#2026' } });
    fireEvent.click(reopenedRemember);
    expect(reopenedRemember.checked).toBe(false);
    expect(localStorage.getItem('ai-draw-remembered-login')).toBeNull();
    expect((screen.getByLabelText('密码') as HTMLInputElement).value).toBe('MySecret#2026');
  });

  it('does not overwrite saved credentials when a login attempt fails', async () => {
    adapter.mockImplementationOnce(config => Promise.resolve({
      config, headers: {}, status: 200, statusText: 'OK', data: {},
    })).mockImplementationOnce(config => Promise.resolve({
      config, headers: {}, status: 200, statusText: 'OK',
      data: { token: 'ok-token', username: 'alice', isAdmin: false },
    }));

    routerAt('/login');
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'ValidPass1' } });
    fireEvent.click(screen.getByRole('checkbox', { name: '记住账号' }));
    fireEvent.submit(screen.getByRole('button', { name: '继续进入' }).closest('form')!);
    await screen.findByRole('dialog', { name: '登录成功' });

    cleanup();
    sessionStorage.clear();
    useUserStore.getState().logout();

    adapter.mockImplementation(config => {
      if ((config.url || '').includes('/config/site')) {
        return Promise.resolve({ config, headers: {}, status: 200, statusText: 'OK', data: {} });
      }
      return Promise.reject(new AxiosError('密码错误', 'ERR_BAD_REQUEST', config, undefined, {
        data: { error: '密码错误' }, status: 401, statusText: 'Unauthorized', headers: {}, config,
      }));
    });

    routerAt('/login');
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'mallory' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'WrongPass999' } });
    fireEvent.submit(screen.getByRole('button', { name: '继续进入' }).closest('form')!);
    await screen.findByRole('alert');

    cleanup();
    routerAt('/login');
    expect((screen.getByLabelText('用户名') as HTMLInputElement).value).toBe('alice');
    expect((screen.getByLabelText('密码') as HTMLInputElement).value).toBe('');
  });

  it('supports configurable domain registration with prefix input, dual password check, and independent eye toggles', async () => {
    adapter.mockImplementation(config => {
      if ((config.url || '').includes('/config/site')) {
        return Promise.resolve({
          config,
          headers: {},
          status: 200,
          statusText: 'OK',
          data: {
            app_edition: 'team',
            edition_label: '团队版',
            team_name: '我的团队',
            register_email_domain: '@corp.example',
          },
        });
      }
      if ((config.url || '').includes('/user-auth/register')) {
        const body = JSON.parse(String(config.data || '{}'));
        return Promise.resolve({
          config,
          headers: {},
          status: 201,
          statusText: 'Created',
          data: {
            pendingApproval: true,
            username: `${body.emailPrefix}@corp.example`,
            message: '注册申请已提交，请等待管理员审核同意并分配额度后使用',
          },
        });
      }
      return Promise.resolve({ config, headers: {}, status: 200, statusText: 'OK', data: {} });
    });

    routerAt('/login');
    await screen.findByRole('button', { name: '立即注册' });
    fireEvent.click(screen.getByRole('button', { name: '立即注册' }));

    const prefixInput = screen.getByLabelText('邮箱账号') as HTMLInputElement;
    const passInput = screen.getByLabelText('设置密码') as HTMLInputElement;
    const confirmInput = screen.getByLabelText('确认密码') as HTMLInputElement;

    expect(screen.getByLabelText('固定邮箱后缀 @corp.example')).toHaveTextContent('@corp.example');
    expect(passInput.type).toBe('password');
    expect(confirmInput.type).toBe('password');

    // Independent eye visibility toggles for both password inputs
    fireEvent.click(screen.getByRole('button', { name: '显示设置密码' }));
    expect(passInput.type).toBe('text');
    expect(confirmInput.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: '显示确认密码' }));
    expect(passInput.type).toBe('text');
    expect(confirmInput.type).toBe('text');

    fireEvent.click(screen.getByRole('button', { name: '隐藏设置密码' }));
    expect(passInput.type).toBe('password');
    expect(confirmInput.type).toBe('text');

    fireEvent.click(screen.getByRole('button', { name: '隐藏确认密码' }));
    expect(confirmInput.type).toBe('password');

    // Strips pasted @corp.example suffix automatically and blocks mismatched passwords
    fireEvent.change(prefixInput, { target: { value: 'ZhangSan@corp.example' } });
    expect(prefixInput.value).toBe('ZhangSan');
    expect(screen.getByTitle('zhangsan@corp.example')).toBeInTheDocument();

    fireEvent.change(passInput, { target: { value: 'MyPass#2026' } });
    fireEvent.change(confirmInput, { target: { value: 'Different#2026' } });
    fireEvent.submit(screen.getByRole('button', { name: '提交注册申请' }).closest('form')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('两次输入的密码不一致');
    expect(adapter.mock.calls.some(([c]) => (c.url || '').includes('/user-auth/register'))).toBe(false);

    // Matching passwords submit normalized prefix and display pending-approval notice without issuing a session
    fireEvent.change(confirmInput, { target: { value: 'MyPass#2026' } });
    fireEvent.submit(screen.getByRole('button', { name: '提交注册申请' }).closest('form')!);
    const pendingNotice = await screen.findByRole('status');
    expect(pendingNotice).toHaveTextContent('注册申请已提交，等待管理员审核');
    expect(pendingNotice).toHaveTextContent('zhangsan@corp.example');
    expect(useUserStore.getState().token).toBeNull();
    expect((screen.getByLabelText('用户名') as HTMLInputElement).value).toBe('zhangsan@corp.example');

    const regCall = adapter.mock.calls.find(([c]) => (c.url || '').includes('/user-auth/register'));
    expect(regCall).toBeTruthy();
    expect(JSON.parse(String(regCall![0].data))).toEqual({
      email: 'zhangsan',
      emailPrefix: 'zhangsan',
      password: 'MyPass#2026',
      confirmPassword: 'MyPass#2026',
    });
  });

  it('supports unrestricted email registration by default when register_email_domain is empty', async () => {
    adapter.mockImplementation(config => {
      if ((config.url || '').includes('/config/site')) {
        return Promise.resolve({
          config,
          headers: {},
          status: 200,
          statusText: 'OK',
          data: {
            app_edition: 'team',
            edition_label: '团队版',
            team_name: '我的团队',
            register_email_domain: '',
          },
        });
      }
      if ((config.url || '').includes('/user-auth/register')) {
        const body = JSON.parse(String(config.data || '{}'));
        return Promise.resolve({
          config,
          headers: {},
          status: 201,
          statusText: 'Created',
          data: {
            pendingApproval: true,
            username: String(body.email || '').toLowerCase(),
            message: '注册申请已提交，请等待管理员审核同意并分配额度后使用',
          },
        });
      }
      return Promise.resolve({ config, headers: {}, status: 200, statusText: 'OK', data: {} });
    });

    routerAt('/login');
    await screen.findByRole('button', { name: '立即注册' });
    fireEvent.click(screen.getByRole('button', { name: '立即注册' }));

    const emailInput = screen.getByLabelText('邮箱账号') as HTMLInputElement;
    const passInput = screen.getByLabelText('设置密码') as HTMLInputElement;
    const confirmInput = screen.getByLabelText('确认密码') as HTMLInputElement;
    expect(emailInput.type).toBe('email');

    fireEvent.change(emailInput, { target: { value: 'Designer@Example.Org' } });
    fireEvent.change(passInput, { target: { value: 'OpenPass#2026' } });
    fireEvent.change(confirmInput, { target: { value: 'OpenPass#2026' } });
    fireEvent.submit(screen.getByRole('button', { name: '提交注册申请' }).closest('form')!);

    const pendingNotice = await screen.findByRole('status');
    expect(pendingNotice).toHaveTextContent('designer@example.org');
    const regCall = adapter.mock.calls.find(([c]) => (c.url || '').includes('/user-auth/register'));
    expect(regCall).toBeTruthy();
    expect(JSON.parse(String(regCall![0].data))).toEqual({
      email: 'designer@example.org',
      emailPrefix: 'designer@example.org',
      password: 'OpenPass#2026',
      confirmPassword: 'OpenPass#2026',
    });
  });

  it('signs in immediately when register_auto_approve is enabled with 50 default daily quota', async () => {
    adapter.mockImplementation(config => {
      if ((config.url || '').includes('/config/site')) {
        return Promise.resolve({
          config,
          headers: {},
          status: 200,
          statusText: 'OK',
          data: {
            app_edition: 'team',
            edition_label: '团队版',
            team_name: '我的团队',
            register_email_domain: '',
            register_auto_approve: 'true',
          },
        });
      }
      if ((config.url || '').includes('/user-auth/register')) {
        return Promise.resolve({
          config,
          headers: {},
          status: 201,
          statusText: 'Created',
          data: {
            pendingApproval: false,
            autoApproved: true,
            dailyGenerationQuota: 50,
            token: 'auto-approved-token',
            username: 'quick@example.org',
            isAdmin: false,
            message: '注册成功，已自动开通账号并分配每日 50 次生成额度',
          },
        });
      }
      return Promise.resolve({ config, headers: {}, status: 200, statusText: 'OK', data: {} });
    });

    routerAt('/login');
    await screen.findByRole('button', { name: '立即注册' });
    fireEvent.click(screen.getByRole('button', { name: '立即注册' }));

    expect(screen.getByRole('button', { name: '立即注册并登录' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('邮箱账号'), { target: { value: 'quick@example.org' } });
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'QuickPass#2026' } });
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'QuickPass#2026' } });
    fireEvent.submit(screen.getByRole('button', { name: '立即注册并登录' }).closest('form')!);

    await waitFor(() => expect(useUserStore.getState().token).toBe('auto-approved-token'));
    expect(useUserStore.getState().username).toBe('quick@example.org');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('hides self-registration controls when the instance is in personal edition', async () => {
    adapter.mockImplementation(config => Promise.resolve({
      config,
      headers: {},
      status: 200,
      statusText: 'OK',
      data: { app_edition: 'personal', edition_label: '个人版', team_name: '' },
    }));

    routerAt('/login');
    await screen.findByText('当前实例处于个人版模式，仅允许站点拥有者账号登录。');
    expect(screen.queryByRole('tab', { name: '注册账号' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '立即注册' })).not.toBeInTheDocument();
  });
});
