import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import axios, { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import { useAdminStore, useUserStore } from '../src/store';

// Capture only the isolated public transport; leave JoinPage, request builders and stores real.
const createSpy = vi.spyOn(axios, 'create');
const { JoinPage } = await import('../src/pages/JoinPage');
const client = createSpy.mock.results.find(result => result.type === 'return' && result.value.defaults.adapter === 'fetch')?.value as AxiosInstance;
createSpy.mockRestore();
const originalAdapter = client?.defaults.adapter;
const inviteToken = 'i'.repeat(43);
const password = 'synthetic-password-123';
const sessionToken = 'synthetic-new-session';
const requests: InternalAxiosRequestConfig[] = [];
let preview: () => Promise<unknown>;
let accept: () => Promise<unknown>;
const acceptanceRequests = () => requests.filter(request => request.url?.endsWith('/accept'));
const fixturePreview = { roles: ['designer', 'reviewer'], expiresAt: '2099-09-08T00:00:00Z' };
const fixtureSession = { token: sessionToken, username: 'new.member', isAdmin: false, roles: ['designer', 'reviewer'], userId: 'new-user-id' };
const failure = (status: number) => new AxiosError('Untrusted secret diagnostics', undefined, undefined, undefined,
  { data: { error: `${inviteToken} ${password}` }, status, statusText: 'Failed', headers: {}, config: {} as InternalAxiosRequestConfig });
function show(strict = false) {
  const app = <MemoryRouter initialEntries={['/join']}><Routes><Route path="/join" element={<JoinPage />} /><Route path="/" element={<p>Signed-in destination</p>} /><Route path="/login" element={<p>Login destination</p>} /></Routes></MemoryRouter>;
  return render(strict ? <StrictMode>{app}</StrictMode> : app);
}
async function fillAccount(value = password) {
  const form = await screen.findByRole('form', { name: '接受邀请' });
  fireEvent.change(within(form).getByRole('textbox', { name: '用户名' }), { target: { value: '  new.member  ' } });
  fireEvent.change(within(form).getByLabelText(/^密码/), { target: { value } });
  fireEvent.change(within(form).getByLabelText(/^确认密码/), { target: { value } });
  return form;
}

beforeEach(() => {
  requests.length = 0;
  useUserStore.getState().logout(); useAdminStore.getState().logout();
  sessionStorage.clear();
  window.history.replaceState({ preserved: true }, '', `/join#token=${inviteToken}&roles=admin`);
  preview = async () => fixturePreview; accept = async () => fixtureSession;
  if (client) client.defaults.adapter = async config => {
    requests.push(config);
    expect(window.location.hash).toBe('');
    const accepting = config.url?.endsWith('/accept');
    return { data: await (accepting ? accept() : preview()), status: accepting ? 201 : 200, statusText: 'OK', headers: {}, config };
  };
});
afterEach(() => {
  cleanup();
  if (client) client.defaults.adapter = originalAdapter;
  useUserStore.getState().logout(); useAdminStore.getState().logout();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('public invitation redemption', () => {
  it('consumes then strips the fragment before preview, preserves history state, and displays only server roles read-only', async () => {
    show();
    await screen.findByRole('form', { name: '接受邀请' });
    expect(window.location.pathname).toBe('/join'); expect(window.location.hash).toBe('');
    expect(window.history.state).toEqual({ preserved: true });
    expect(requests[0].url).toBe('/identity/invitations/preview');
    expect(JSON.parse(requests[0].data).token === inviteToken).toBe(true);
    expect(screen.getByText('设计')).toBeInTheDocument(); expect(screen.getByText('被授权负责人')).toBeInTheDocument();
    expect(screen.queryByText('管理员', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument(); expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(document.body.innerHTML.includes(inviteToken)).toBe(false);
    expect(JSON.stringify(localStorage).includes(inviteToken)).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  it('does not lose the consumed token in React StrictMode effect replay', async () => {
    show(true);
    expect(await screen.findByRole('form', { name: '接受邀请' })).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(requests.filter(request => !request.signal?.aborted).every(request => JSON.parse(request.data).token === inviteToken)).toBe(true);
  });

  it('accepts once with exactly token/username/password, handles 201, and replaces both auth stores appropriately', async () => {
    useUserStore.getState().setAuth('synthetic-previous-user', 'previous');
    useAdminStore.getState().setAuth('synthetic-previous-admin', 'previous');
    let resolve!: (result: unknown) => void;
    accept = () => new Promise(done => { resolve = done; });
    show();
    const form = await fillAccount();
    act(() => { fireEvent.submit(form); fireEvent.submit(form); });
    await waitFor(() => expect(acceptanceRequests()).toHaveLength(1));
    const request = acceptanceRequests()[0];
    const body = JSON.parse(request.data);
    expect(Object.keys(body).sort()).toEqual(['password', 'token', 'username']);
    expect(body.username).toBe('new.member');
    expect(body.password === password && body.token === inviteToken).toBe(true);
    expect(request.headers.toJSON().Authorization).toBeUndefined();
    expect(screen.getByRole('button', { name: '创建账号并加入' })).toBeDisabled();
    await act(async () => resolve(fixtureSession));
    expect(await screen.findByText('Signed-in destination')).toBeInTheDocument();
    expect(useUserStore.getState().token === sessionToken).toBe(true);
    expect(useAdminStore.getState().token).toBeNull();
    expect(document.body.innerHTML.includes(password)).toBe(false);
    expect(JSON.stringify(localStorage).includes(password) || JSON.stringify(localStorage).includes(inviteToken)).toBe(false);
  });

  it('uses the same bearer for an administrator without requiring an adminToken compatibility alias', async () => {
    preview = async () => ({ ...fixturePreview, roles: ['admin'] });
    accept = async () => ({ ...fixtureSession, isAdmin: true, roles: ['admin'] });
    show();
    fireEvent.submit(await fillAccount());
    await screen.findByText('Signed-in destination');
    expect(useAdminStore.getState().token === sessionToken).toBe(true);
    expect(useUserStore.getState().token === useAdminStore.getState().token).toBe(true);
  });

  it.each(['', '#roles=admin', '#token=one&token=two'])('rejects missing or ambiguous fragments %j without making any public request', async hash => {
    window.history.replaceState(null, '', `/join${hash}`);
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('邀请');
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(requests).toHaveLength(0); expect(window.location.hash).toBe('');
  });

  it('treats invalid, expired, used or revoked preview responses as unavailable and never echoes backend secrets', async () => {
    preview = async () => { throw failure(400); };
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('已失效');
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(document.body.innerHTML.includes(inviteToken) || document.body.innerHTML.includes(password)).toBe(false);
    expect(screen.getByRole('link', { name: '前往登录' })).toHaveAttribute('href', '/login');
  });

  it('refuses an already expired server preview before any acceptance request', async () => {
    preview = async () => ({ ...fixturePreview, expiresAt: '2020-01-01T00:00:00Z' });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('已失效');
    expect(screen.queryByRole('form')).not.toBeInTheDocument(); expect(acceptanceRequests()).toHaveLength(0);
  });

  it('rechecks invitation validity after a 400 during acceptance and clears password fields', async () => {
    accept = async () => { preview = async () => { throw failure(400); }; throw failure(400); };
    show();
    fireEvent.submit(await fillAccount());
    expect(await screen.findByRole('alert')).toHaveTextContent('已失效');
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(acceptanceRequests()).toHaveLength(1);
    expect(document.body.innerHTML.includes(password) || document.body.innerHTML.includes(inviteToken)).toBe(false);
  });

  it('lets a user correct a taken username after 409 without retaining passwords or exposing raw errors', async () => {
    accept = async () => { throw failure(409); };
    show();
    fireEvent.submit(await fillAccount());
    expect(await screen.findByRole('alert')).toHaveTextContent('用户名');
    expect(screen.getByLabelText(/^密码/)).toHaveValue('');
    expect(screen.getByLabelText(/^确认密码/)).toHaveValue('');
    expect(document.body.innerHTML.includes(password) || document.body.innerHTML.includes(inviteToken)).toBe(false);
    expect(screen.getByRole('form')).toBeInTheDocument();
  });

  it('validates admin password minimum and UTF-8 byte maximum locally without sending weak or truncated credentials', async () => {
    preview = async () => ({ ...fixturePreview, roles: ['admin'] });
    show();
    let form = await fillAccount('short-123');
    fireEvent.submit(form);
    expect(await screen.findByRole('alert')).toHaveTextContent('12');
    form = await fillAccount('密'.repeat(25));
    fireEvent.submit(form);
    expect(await screen.findByRole('alert')).toHaveTextContent('72');
    expect(acceptanceRequests()).toHaveLength(0);
  });

  it('clears the private invite and password on close and never signs in from a late acceptance response', async () => {
    let resolve!: (result: unknown) => void;
    accept = () => new Promise(done => { resolve = done; });
    show();
    fireEvent.submit(await fillAccount());
    await waitFor(() => expect(acceptanceRequests()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '关闭邀请' }));
    expect(document.body.innerHTML.includes(password) || document.body.innerHTML.includes(inviteToken)).toBe(false);
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(acceptanceRequests()[0].signal?.aborted).toBe(true);
    await act(async () => resolve(fixtureSession));
    expect(useUserStore.getState().token).toBeNull();
    expect(screen.queryByText('Signed-in destination')).not.toBeInTheDocument();
  });

  it('does not overwrite a different account that signed in while acceptance was pending', async () => {
    let resolve!: (result: unknown) => void;
    accept = () => new Promise(done => { resolve = done; });
    show();
    fireEvent.submit(await fillAccount());
    await waitFor(() => expect(acceptanceRequests()).toHaveLength(1));
    act(() => useUserStore.getState().setAuth('synthetic-other-session', 'other'));
    await act(async () => resolve(fixtureSession));
    expect(useUserStore.getState().username).toBe('other');
    expect(screen.getByText(/账号已创建/)).toBeInTheDocument();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it('offers login rather than silently replaying an acceptance with an uncertain network outcome', async () => {
    accept = async () => { throw new Error('Network unavailable'); };
    show();
    fireEvent.submit(await fillAccount());
    expect(await screen.findByRole('alert')).toHaveTextContent('无法确认');
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '前往登录' })).toHaveAttribute('href', '/login');
    expect(acceptanceRequests()).toHaveLength(1);
    expect(document.body.innerHTML.includes(password) || document.body.innerHTML.includes(inviteToken)).toBe(false);
  });

  it('allows safe preview retry without signing out an existing account or persisting the invitation', async () => {
    useUserStore.getState().setAuth('synthetic-existing-session', 'existing');
    preview = async () => { throw failure(401); };
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('无法验证');
    expect(useUserStore.getState().username).toBe('existing');
    preview = async () => fixturePreview;
    fireEvent.click(screen.getByRole('button', { name: '重试验证' }));
    expect(await screen.findByRole('form', { name: '接受邀请' })).toBeInTheDocument();
    expect(JSON.stringify(localStorage).includes(inviteToken)).toBe(false);
  });

  it('keeps a still-valid invitation usable after a field-validation 400 without keeping either password', async () => {
    accept = async () => { throw failure(400); };
    show();
    fireEvent.submit(await fillAccount());
    expect(await screen.findByRole('alert')).toHaveTextContent('检查用户名和密码');
    expect(screen.getByRole('form', { name: '接受邀请' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^密码/)).toHaveValue('');
    expect(screen.getByLabelText(/^确认密码/)).toHaveValue('');
    expect(acceptanceRequests()).toHaveLength(1);
  });

  it('rejects password confirmation mismatch without submitting or logging credentials', async () => {
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    show();
    const form = await fillAccount();
    fireEvent.change(within(form).getByLabelText(/^确认密码/), { target: { value: 'different-synthetic-password' } });
    fireEvent.submit(form);
    expect(await screen.findByRole('alert')).toHaveTextContent('不一致');
    expect(acceptanceRequests()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '关闭邀请' }));
    expect(document.body.innerHTML.includes(password) || document.body.innerHTML.includes(inviteToken)).toBe(false);
    expect(log).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
  });
});
