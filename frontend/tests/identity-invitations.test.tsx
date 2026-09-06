import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api';
import { useUserStore } from '../src/store';
import { InvitationManagement } from '../src/features/identity/InvitationManagement';
import type { CreatedInvitation, Invitation } from '../src/features/identity/types';
import studioStyles from '../src/components/studio-ui/studio-ui.module.css';

const originalAdapter = api.defaults.adapter;
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const requests: InternalAxiosRequestConfig[] = [];
const writeText = vi.fn(async (_value: string) => {});
const fixtureToken = 'synthetic-invitation-only';
let items: Invitation[];
let hasMore = false;
let create: () => Promise<CreatedInvitation>;
let revoke: () => Promise<{ success: true }>;
const invitation = (id: string): Invitation => ({ id, roles: ['designer', 'reviewer'], expiresAt: '2099-09-08T00:00:00Z', createdAt: '2026-09-06T00:00:00Z', createdById: 'manager', usedAt: null, revokedAt: null });
const mutations = () => requests.filter(request => request.method === 'post');
async function openCreate() {
  await screen.findByRole('table', { name: '邀请列表' });
  fireEvent.click(screen.getByRole('button', { name: '创建邀请' }));
  const dialog = await screen.findByRole('dialog', { name: '创建邀请' });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设计' }));
  return dialog;
}

beforeEach(() => {
  requests.length = 0; hasMore = false; writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  items = [invitation('invite-one')];
  create = async () => ({ invitation: invitation('invite-new'), token: fixtureToken });
  revoke = async () => { items = items.map(item => ({ ...item, revokedAt: '2026-09-06T00:01:00Z' })); return { success: true }; };
  useUserStore.getState().setAuth('fixture-manager-session', 'manager');
  api.defaults.adapter = async config => {
    requests.push(config);
    const data = config.method === 'get' ? { items, page: config.params.page, pageSize: 30, hasMore } : config.url?.endsWith('/revoke') ? await revoke() : await create();
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
});
afterEach(() => {
  cleanup(); api.defaults.adapter = originalAdapter; useUserStore.getState().logout();
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
  vi.restoreAllMocks();
});

describe('invitation management', () => {
  it('shows server roles and used, revoked and expired invitations without offering token recovery', async () => {
    items = [invitation('active'), { ...invitation('used'), usedAt: '2026-09-06T01:00:00Z' },
      { ...invitation('revoked'), revokedAt: '2026-09-06T01:00:00Z' }, { ...invitation('expired'), expiresAt: '2020-01-01T00:00:00Z' }];
    render(<InvitationManagement />);
    await screen.findByRole('table', { name: '邀请列表' });
    for (const label of ['待使用', '已使用', '已撤销', '已过期']) expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /撤销邀请/ })).toHaveLength(1);
    expect(screen.queryByRole('textbox', { name: '邀请链接' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '复制邀请链接' })).not.toBeInTheDocument();
  });

  it('creates one invitation with all chosen roles and bounded integer expiry, then copies a fragment-only link', async () => {
    let resolve!: (result: CreatedInvitation) => void;
    create = () => new Promise(done => { resolve = done; });
    render(<InvitationManagement />);
    const dialog = await openCreate();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '被授权负责人' }));
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: '有效期（小时）' }), { target: { value: '48' } });
    const form = within(dialog).getByRole('form', { name: '创建邀请' });
    act(() => { fireEvent.submit(form); fireEvent.submit(form); });
    await waitFor(() => expect(mutations()).toHaveLength(1));
    expect(mutations()[0].url).toBe('/identity/invitations');
    expect(JSON.parse(mutations()[0].data)).toEqual({ roles: ['designer', 'reviewer'], expiresInHours: 48 });
    expect(within(dialog).getByRole('button', { name: '生成邀请链接' })).toBeDisabled();
    await act(async () => resolve({ invitation: invitation('invite-new'), token: fixtureToken }));
    const link = within(dialog).getByRole('textbox', { name: '邀请链接' }) as HTMLInputElement;
    const url = new URL(link.value);
    expect(url.origin).toBe(window.location.origin); expect(url.pathname).toBe('/join'); expect(url.search).toBe('');
    expect(new URLSearchParams(url.hash.slice(1)).get('token') === fixtureToken).toBe(true);
    expect(link).toHaveAttribute('readonly');
    fireEvent.click(within(dialog).getByRole('button', { name: '复制邀请链接' }));
    expect(await within(dialog).findByRole('status')).toHaveTextContent('已复制');
    expect(writeText.mock.calls[0]?.[0] === link.value).toBe(true);
    expect(mutations()).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭对话框' }));
    expect(screen.queryByRole('textbox', { name: '邀请链接' })).not.toBeInTheDocument();
    expect(document.body.innerHTML.includes(fixtureToken)).toBe(false);
    expect(JSON.stringify(localStorage).includes(fixtureToken)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '创建邀请' }));
    expect(screen.queryByRole('textbox', { name: '邀请链接' })).not.toBeInTheDocument();
  });

  it.each(['0', '169', '1.5', ''])('rejects invalid expiry %j before sending a creation request', async hours => {
    render(<InvitationManagement />);
    const dialog = await openCreate();
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: '有效期（小时）' }), { target: { value: hours } });
    fireEvent.submit(within(dialog).getByRole('form', { name: '创建邀请' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('1–168');
    expect(mutations()).toHaveLength(0);
  });

  it('requires an explicit nonempty role selection', async () => {
    render(<InvitationManagement />);
    const dialog = await openCreate();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '设计' }));
    fireEvent.submit(within(dialog).getByRole('form', { name: '创建邀请' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('至少选择一个角色');
    expect(mutations()).toHaveLength(0);
  });

  it('discards a one-time token arriving after its creation dialog was closed', async () => {
    let resolve!: (result: CreatedInvitation) => void;
    create = () => new Promise(done => { resolve = done; });
    render(<InvitationManagement />);
    const dialog = await openCreate();
    fireEvent.submit(within(dialog).getByRole('form', { name: '创建邀请' }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mutations()[0].signal?.aborted).toBe(true);
    await act(async () => resolve({ invitation: invitation('late'), token: fixtureToken }));
    expect(document.body.innerHTML.includes(fixtureToken)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '创建邀请' }));
    expect(screen.queryByRole('textbox', { name: '邀请链接' })).not.toBeInTheDocument();
  });

  it('requires confirmation to revoke and blocks duplicate revocation while refreshing server state', async () => {
    let resolve!: (result: { success: true }) => void;
    revoke = () => new Promise(done => { resolve = done; });
    render(<InvitationManagement />);
    fireEvent.click(await screen.findByRole('button', { name: '撤销邀请 invite-one' }));
    const dialog = await screen.findByRole('dialog', { name: '撤销邀请' });
    expect(mutations()).toHaveLength(0);
    const confirm = within(dialog).getByRole('button', { name: '确认撤销' });
    act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
    await waitFor(() => expect(mutations()).toHaveLength(1));
    expect(mutations()[0].url).toBe('/identity/invitations/invite-one/revoke');
    expect(confirm).toBeDisabled();
    items = [{ ...items[0], revokedAt: '2026-09-06T03:00:00Z' }];
    await act(async () => resolve({ success: true }));
    expect(await screen.findByText('已撤销')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '撤销邀请 invite-one' })).not.toBeInTheDocument();
  });

  it('uses the shared bounded dialog even for a long one-time link, with safe clipboard failure feedback', async () => {
    create = async () => ({ invitation: invitation('new'), token: fixtureToken.repeat(80) });
    writeText.mockRejectedValueOnce(new Error('Clipboard denied'));
    render(<InvitationManagement />);
    const dialog = await openCreate();
    fireEvent.submit(within(dialog).getByRole('form', { name: '创建邀请' }));
    await within(dialog).findByRole('textbox', { name: '邀请链接' });
    expect(dialog).toHaveClass(studioStyles.modal, studioStyles.dialog);
    expect(within(dialog).getByRole('button', { name: '复制邀请链接' }).closest('footer')).toHaveClass(studioStyles.modalFooter);
    fireEvent.click(within(dialog).getByRole('button', { name: '复制邀请链接' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('手动复制');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.body.innerHTML.includes(fixtureToken)).toBe(false);
  });

  it('never renders raw server errors that could echo an invitation token', async () => {
    create = async () => { throw new AxiosError('Request failed', undefined, undefined, undefined,
      { data: { error: fixtureToken }, status: 400, statusText: 'Bad request', headers: {}, config: {} as InternalAxiosRequestConfig }); };
    render(<InvitationManagement />);
    const dialog = await openCreate();
    fireEvent.submit(within(dialog).getByRole('form', { name: '创建邀请' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('校验');
    expect(document.body.innerHTML.includes(fixtureToken)).toBe(false);
  });

  it('pages the actual server invitation history instead of stranding records beyond the first 30', async () => {
    hasMore = true;
    render(<InvitationManagement />);
    await screen.findByRole('table', { name: '邀请列表' });
    hasMore = false;
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(requests.filter(request => request.method === 'get')).toHaveLength(2));
    expect(requests.filter(request => request.method === 'get').map(request => request.params)).toEqual([
      { page: 1, pageSize: 30 }, { page: 2, pageSize: 30 },
    ]);
    expect(await screen.findByText('第 2 页')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
  });
});
