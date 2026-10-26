import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import toast from 'react-hot-toast';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdminStore, useUserStore } from '../src/store';

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
const adapter = vi.fn<(config: InternalAxiosRequestConfig) => Promise<AxiosResponse>>();
const originalAdapter = axios.defaults.adapter;
let UserAccountPanel: typeof import('../src/components/layout/UserAccountPanel')['UserAccountPanel'];
const profile = {
  id: 'user-1', username: 'alice', displayName: 'Alice', email: 'alice@example.com',
  createdAt: '2026-01-01T00:00:00Z', dailyGenerationQuota: 20,
  quota: { used: 3, limit: 20, remaining: 17 },
  permissions: { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true },
};
function response(config: InternalAxiosRequestConfig, data: unknown, status = 200): AxiosResponse {
  return { config, data, status, statusText: String(status), headers: {} };
}
function failure(config: InternalAxiosRequestConfig, message: string) {
  return new AxiosError(message, 'ERR_BAD_REQUEST', config, {}, response(config, { error: message }, 400));
}
// A real mouse activation must survive mousedown before the browser can dispatch click.
function mouseClick(element: HTMLElement) {
  fireEvent.pointerDown(element, { button: 0 });
  fireEvent.mouseDown(element, { button: 0 });
  if (element.isConnected) element.focus();
  fireEvent.pointerUp(element, { button: 0 });
  fireEvent.mouseUp(element, { button: 0 });
  if (element.isConnected) fireEvent.click(element, { button: 0 });
}
function mountPanel(duplicates = false) {
  return render(<MemoryRouter initialEntries={['/workspace']}><Routes>
    <Route path="/workspace" element={<><UserAccountPanel />{duplicates && <UserAccountPanel compact />}</>} />
    <Route path="/login" element={<p>登录落点</p>} />
    <Route path="/admin/dashboard" element={<p>管理员落点</p>} />
  </Routes></MemoryRouter>);
}
async function openDialog(name: '个人资料' | '修改密码') {
  mouseClick(screen.getByRole('button', { name: '账户菜单' }));
  mouseClick(screen.getByRole('menuitem', { name }));
  return screen.findByRole('dialog', { name: name === '修改密码' ? '修改账户密码' : name });
}
function fillPasswords() {
  fireEvent.change(screen.getByLabelText('当前密码'), { target: { value: 'old-password' } });
  fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'new-password' } });
  fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'new-password' } });
}
beforeAll(async () => {
  axios.defaults.adapter = config => adapter(config);
  ({ UserAccountPanel } = await import('../src/components/layout/UserAccountPanel'));
});
afterAll(() => { axios.defaults.adapter = originalAdapter; });
beforeEach(() => {
  adapter.mockReset().mockImplementation(config => Promise.resolve(response(config, profile)));
  useAdminStore.getState().logout();
  useUserStore.getState().setAuth('user-token', 'alice');
  useUserStore.getState().applyProfile('user-token', profile);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('production account Portal mouse and keyboard interaction', () => {
  it('keeps the avatar letter readable in light and dark themes', () => {
    mountPanel();
    const avatar = screen.getByRole('button', { name: '账户菜单' }).querySelector('span');
    expect(avatar).toHaveStyle({ background: 'var(--accent-solid)', color: 'var(--accent-fg)' });
    expect(avatar).not.toHaveClass('text-white');
  });

  it.each(['个人资料', '修改密码'] as const)('does not unmount %s on the preceding mousedown', async name => {
    mountPanel();
    expect(await openDialog(name)).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('allows actual mouse navigation to admin and logout through the portal', () => {
    useAdminStore.getState().setAuth('admin-token', 'alice');
    const mounted = mountPanel();
    mouseClick(screen.getByRole('button', { name: '账户菜单' }));
    mouseClick(screen.getByRole('menuitem', { name: '管理员后台' }));
    expect(screen.getByText('管理员落点')).toBeInTheDocument();
    mounted.unmount();
    mountPanel();
    mouseClick(screen.getByRole('button', { name: '账户菜单' }));
    mouseClick(screen.getByRole('menuitem', { name: '退出登录' }));
    expect(screen.getByText('登录落点')).toBeInTheDocument();
    expect(useUserStore.getState().token).toBeNull();
    expect(useAdminStore.getState().token).toBeNull();
  });

  it('traps focus, closes on Escape and restores focus to the account trigger', async () => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    mountPanel();
    const trigger = screen.getByRole('button', { name: '账户菜单' });
    mouseClick(trigger);
    const items = screen.getAllByRole('menuitem');
    await waitFor(() => expect(items[0]).toHaveFocus());
    items[items.length - 1].focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(items[0]).toHaveFocus();
    mouseClick(items[0]);
    const dialog = await screen.findByRole('dialog', { name: '个人资料' });
    const buttons = within(dialog).getAllByRole('button');
    const last = buttons.filter(button => !(button as HTMLButtonElement).disabled).at(-1)!;
    last.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(buttons[0]).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
    mouseClick(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('keeps the menu in a short viewport and updates its bounds on resize', () => {
    vi.stubGlobal('innerHeight', 220);
    vi.stubGlobal('innerWidth', 320);
    mountPanel();
    mouseClick(screen.getByRole('button', { name: '账户菜单' }));
    const menu = screen.getByRole('menu');
    expect(parseFloat(menu.style.top)).toBeGreaterThanOrEqual(8);
    expect(menu.style.overflowY).toBe('auto');
    expect(parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(204);
    vi.stubGlobal('innerHeight', 160);
    fireEvent(window, new Event('resize'));
    expect(parseFloat(menu.style.top) + parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(160);
  });
});

describe('profile reads and editable fields', () => {
  it('does not fetch or poll for either mounted responsive panel until its menu opens', async () => {
    vi.useFakeTimers();
    mountPanel(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(24_000); });
    expect(adapter).not.toHaveBeenCalled();
    mouseClick(screen.getAllByRole('button', { name: '账户菜单' })[0]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(adapter).toHaveBeenCalledOnce();
    fireEvent.mouseDown(document.body);
    await act(async () => { await vi.advanceTimersByTimeAsync(24_000); });
    expect(adapter).toHaveBeenCalledOnce();
    mouseClick(screen.getAllByRole('button', { name: '账户菜单' })[0]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it('shows input skeletons and retry on failed reads instead of a fabricated zero quota', async () => {
    let rejectRead!: () => void;
    adapter.mockImplementation(config => new Promise((_resolve, reject) => {
      rejectRead = () => reject(failure(config, '资料服务不可用'));
    }));
    mountPanel();
    const dialog = await openDialog('个人资料');
    expect(within(dialog).getByRole('status', { name: '正在加载个人资料' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('显示名称')).toBeDisabled();
    await act(async () => { rejectRead(); });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('资料服务不可用');
    expect(within(dialog).queryByText('0')).not.toBeInTheDocument();
    adapter.mockImplementation(config => Promise.resolve(response(config, profile)));
    mouseClick(within(dialog).getByRole('button', { name: '重新加载' }));
    await waitFor(() => expect(within(dialog).getByLabelText('显示名称')).toHaveValue('Alice'));
    expect(within(dialog).getByLabelText('邮箱')).toHaveValue('alice@example.com');
    expect(within(dialog).getByText('20')).toBeInTheDocument();
  });

  it('submits only changed fields, supports null clearing, and allows save retries', async () => {
    let finish!: () => void;
    let patchAttempts = 0;
    adapter.mockImplementation(config => {
      if (config.method !== 'patch') return Promise.resolve(response(config, profile));
      patchAttempts += 1;
      if (patchAttempts === 1) return new Promise((_resolve, reject) => {
        finish = () => reject(failure(config, '保存失败，请重试'));
      });
      return Promise.resolve(response(config, { id: profile.id, username: profile.username, displayName: null, email: profile.email }));
    });
    mountPanel();
    const dialog = await openDialog('个人资料');
    const input = within(dialog).getByLabelText('显示名称');
    await waitFor(() => expect(input).toHaveValue('Alice'));
    expect(within(dialog).getByRole('button', { name: '保存资料' })).toBeDisabled();
    fireEvent.change(input, { target: { value: '' } });
    mouseClick(within(dialog).getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(patchAttempts).toBe(1));
    const sent = adapter.mock.calls.find(([config]) => config.method === 'patch')![0];
    expect(JSON.parse(sent.data)).toEqual({ displayName: null });
    expect(within(dialog).getByRole('button', { name: '保存中' })).toBeDisabled();
    expect(input).toBeDisabled();
    await act(async () => { finish(); });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('保存失败');
    expect(input).toHaveValue('');
    mouseClick(within(dialog).getByRole('button', { name: '重试保存' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('个人资料已更新'));
    expect(within(dialog).getByLabelText('邮箱')).toHaveValue('alice@example.com');
    expect(within(dialog).getByRole('button', { name: '保存资料' })).toBeDisabled();
  });

  it.each(['resolve', 'reject'] as const)('ignores a late profile save %s after a token switch', async outcome => {
    let finish!: () => void;
    adapter.mockImplementation(config => {
      if (config.method !== 'patch') return Promise.resolve(response(config, profile));
      return new Promise((resolve, reject) => {
        finish = () => outcome === 'resolve'
          ? resolve(response(config, { ...profile, displayName: 'Old account result' }))
          : reject(failure(config, 'Old account error'));
      });
    });
    mountPanel();
    await openDialog('个人资料');
    await waitFor(() => expect(screen.getByLabelText('显示名称')).toHaveValue('Alice'));
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'Edited' } });
    mouseClick(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    act(() => { useUserStore.getState().setAuth('new-token', 'bob'); });
    await act(async () => { finish(); });
    expect(useUserStore.getState().username).toBe('bob');
    expect(useUserStore.getState().token).toBe('new-token');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(['new@example.com', ''])('edits only the email field (%s), leaving displayName untouched', async email => {
    adapter.mockImplementation(config => Promise.resolve(response(config, config.method === 'patch'
      ? { id: profile.id, username: profile.username, displayName: profile.displayName, email: email || null }
      : profile)));
    mountPanel();
    await openDialog('个人资料');
    await waitFor(() => expect(screen.getByLabelText('邮箱')).toHaveValue(profile.email));
    fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: email } });
    mouseClick(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('个人资料已更新'));
    const sent = adapter.mock.calls.find(([config]) => config.method === 'patch')![0];
    expect(JSON.parse(sent.data)).toEqual({ email: email || null });
    expect(screen.getByLabelText('显示名称')).toHaveValue('Alice');
  });

  it('does not apply a profile mutation or toast after the panel unmounts', async () => {
    let finish!: () => void;
    adapter.mockImplementation(config => config.method === 'patch'
      ? new Promise(resolve => { finish = () => resolve(response(config, { ...profile, username: 'late-name' })); })
      : Promise.resolve(response(config, profile)));
    const mounted = mountPanel();
    await openDialog('个人资料');
    await waitFor(() => expect(screen.getByLabelText('显示名称')).toHaveValue('Alice'));
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'Changed' } });
    mouseClick(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    mounted.unmount();
    await act(async () => { finish(); });
    expect(useUserStore.getState().username).toBe('alice');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('ignores a late profile read from the previous account', async () => {
    let finish!: () => void;
    adapter.mockImplementation(config => new Promise(resolve => { finish = () => resolve(response(config, profile)); }));
    mountPanel();
    mouseClick(screen.getByRole('button', { name: '账户菜单' }));
    await waitFor(() => expect(adapter).toHaveBeenCalledOnce());
    act(() => { useUserStore.getState().setAuth('new-token', 'bob'); });
    await act(async () => { finish(); });
    expect(useUserStore.getState().username).toBe('bob');
    expect(useUserStore.getState().userId).toBeNull();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe('password errors and stale responses', () => {
  it('keeps password errors inline as well as in a toast, with retry available', async () => {
    adapter.mockImplementation(config => config.url === '/user-auth/change-password'
      ? Promise.reject(failure(config, 'Current password is incorrect'))
      : Promise.resolve(response(config, profile)));
    mountPanel();
    const dialog = await openDialog('修改密码');
    fillPasswords();
    mouseClick(within(dialog).getByRole('button', { name: '更新密码' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Current password is incorrect'));
    expect(toast.error).toHaveBeenCalledWith('Current password is incorrect');
    expect(within(dialog).getByRole('button', { name: '更新密码' })).toBeEnabled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each(['resolve', 'reject'] as const)('ignores a late password %s after a token switch', async outcome => {
    let finish!: () => void;
    adapter.mockImplementation(config => {
      if (config.url !== '/user-auth/change-password') return Promise.resolve(response(config, profile));
      return new Promise((resolve, reject) => { finish = () => outcome === 'resolve'
        ? resolve(response(config, { success: true }))
        : reject(failure(config, 'Old password error')); });
    });
    mountPanel();
    await openDialog('修改密码');
    fillPasswords();
    mouseClick(screen.getByRole('button', { name: '更新密码' }));
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    act(() => { useUserStore.getState().setAuth('new-token', 'bob'); useAdminStore.getState().setAuth('new-admin', 'bob'); });
    await act(async () => { finish(); });
    expect(useUserStore.getState().token).toBe('new-token');
    expect(useAdminStore.getState().token).toBe('new-admin');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
