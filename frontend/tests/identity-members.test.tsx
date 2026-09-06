import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api';
import { useAdminStore, useUserStore } from '../src/store';
import { MemberManagement } from '../src/features/identity/MemberManagement';
import type { Member } from '../src/features/identity/types';
import studioStyles from '../src/components/studio-ui/studio-ui.module.css';

const originalAdapter = api.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];
let member: Member;
let hasMore: boolean;
let listStatus: number;
let save: (config: InternalAxiosRequestConfig) => Promise<Member>;
const saves = () => requests.filter(request => request.method === 'patch');
function failure(config: InternalAxiosRequestConfig, status: number, error: string) {
  return new AxiosError('Request failed', undefined, config, undefined,
    { data: { error }, status, statusText: 'Failed', headers: {}, config });
}
async function openEditor() {
  fireEvent.click(await screen.findByRole('button', { name: `编辑成员 ${member.username}` }));
  return screen.findByRole('dialog', { name: '编辑成员' });
}

beforeEach(() => {
  requests.length = 0;
  member = { id: 'member-1', username: 'member.one', isActive: true, revision: 7, roles: ['operator'], createdAt: '2026-09-01T00:00:00Z' };
  hasMore = false;
  listStatus = 200;
  save = async config => ({ ...member, ...JSON.parse(config.data), revision: 8 });
  useUserStore.getState().setAuth('fixture-manager', 'manager');
  useAdminStore.getState().setAuth('fixture-old-admin', 'manager');
  api.defaults.adapter = async config => {
    requests.push(config);
    if (config.method === 'get') {
      if (listStatus !== 200) throw failure(config, listStatus, 'Untrusted server diagnostics');
      return { data: { items: [member], page: config.params.page, pageSize: 30, hasMore }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: await save(config), status: 200, statusText: 'OK', headers: {}, config };
  };
});
afterEach(() => {
  cleanup(); api.defaults.adapter = originalAdapter;
  useUserStore.getState().logout(); useAdminStore.getState().logout();
  vi.restoreAllMocks();
});

describe('member management', () => {
  it('lists server roles and changes pages with the bounded page size', async () => {
    hasMore = true;
    render(<MemberManagement />);
    const row = (await screen.findByText('member.one')).closest('tr')!;
    expect(within(row).getByText('运营')).toBeInTheDocument();
    expect(within(row).getByText('已启用')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.map(request => request.params)).toEqual([{ page: 1, pageSize: 30 }, { page: 2, pageSize: 30 }]);
    expect(await screen.findByText('第 2 页')).toBeInTheDocument();
  });

  it('sends all selected roles plus deactivation and the original server revision, once even for synchronous duplicate submits', async () => {
    let resolve!: (result: Member) => void;
    save = () => new Promise(done => { resolve = done; });
    render(<MemberManagement />);
    const dialog = await openEditor();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '设计' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '被授权负责人' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '启用账号' }));
    const form = within(dialog).getByRole('form', { name: '编辑成员' });
    act(() => { fireEvent.submit(form); fireEvent.submit(form); });
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(JSON.parse(saves()[0].data)).toEqual({ revision: 7, roles: ['operator', 'designer', 'reviewer'], isActive: false });
    expect(within(dialog).getByRole('button', { name: '保存修改' })).toBeDisabled();
    await act(async () => resolve({ ...member, roles: ['operator', 'designer', 'reviewer'], isActive: false, revision: 8 }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('已停用')).toBeInTheDocument();
    const second = await openEditor();
    fireEvent.click(within(second).getByRole('checkbox', { name: '启用账号' }));
    fireEvent.submit(within(second).getByRole('form', { name: '编辑成员' }));
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(JSON.parse(saves()[1].data)).toEqual({ revision: 8, isActive: true });
  });

  it('refuses an empty role selection before making any mutation', async () => {
    render(<MemberManagement />);
    const dialog = await openEditor();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '运营' }));
    fireEvent.submit(within(dialog).getByRole('form', { name: '编辑成员' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('至少选择一个角色');
    expect(saves()).toHaveLength(0);
  });

  it('keeps edits on 409, explains last-admin protection, and explicitly reloads the current server revision before retrying', async () => {
    member.roles = ['admin'];
    save = async config => { throw failure(config, 409, 'Cannot deactivate the last active admin'); };
    render(<MemberManagement />);
    const dialog = await openEditor();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '启用账号' }));
    fireEvent.submit(within(dialog).getByRole('form', { name: '编辑成员' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('最后一个有效管理员');
    expect(within(dialog).getByRole('checkbox', { name: '启用账号' })).not.toBeChecked();
    expect(screen.getByText('已启用')).toBeInTheDocument();
    member = { ...member, revision: 12 };
    fireEvent.click(within(dialog).getByRole('button', { name: '重新加载成员' }));
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('checkbox', { name: '启用账号' })).toBeChecked());
    const refreshed = screen.getByRole('dialog');
    fireEvent.click(within(refreshed).getByRole('checkbox', { name: '设计' }));
    save = async config => ({ ...member, ...JSON.parse(config.data), revision: 13 });
    fireEvent.submit(within(refreshed).getByRole('form', { name: '编辑成员' }));
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(JSON.parse(saves()[1].data).revision).toBe(12);
  });

  it.each([401, 403])('shows an actionable %s without exposing raw diagnostics', async status => {
    listStatus = status;
    render(<MemberManagement />);
    expect(await screen.findByRole('alert')).toHaveTextContent(status === 401 ? '登录' : '管理员');
    expect(screen.queryByText('Untrusted server diagnostics')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /编辑成员/ })).not.toBeInTheDocument();
  });

  it('keeps long content in the shared bounded, scrollable dialog body with actions outside that body', async () => {
    member.username = 'long-member-'.repeat(80);
    render(<MemberManagement />);
    const dialog = await openEditor();
    expect(dialog).toHaveAttribute('data-studio-overlay', 'dialog');
    expect(dialog).toHaveClass(studioStyles.modal, studioStyles.dialog);
    const form = within(dialog).getByRole('form', { name: '编辑成员' });
    expect(form.parentElement).toHaveClass(studioStyles.modalBody);
    const button = within(dialog).getByRole('button', { name: '保存修改' });
    expect(button.closest('footer')).toHaveClass(studioStyles.modalFooter);
    expect(form.contains(button)).toBe(false);
    expect(button).toHaveAttribute('form', form.id);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('drops old-account data and dialogs when the authenticated account changes', async () => {
    render(<MemberManagement />);
    await openEditor();
    act(() => useUserStore.getState().logout());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('member.one')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('登录');
  });

  it('notifies Main with the canonical saved member so self-session revocation can be handled outside the component', async () => {
    const updated = { ...member, roles: ['operator', 'designer'] as Member['roles'], revision: 9 };
    save = async () => updated;
    const onMemberUpdated = vi.fn();
    render(<MemberManagement onMemberUpdated={onMemberUpdated} />);
    const dialog = await openEditor();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '设计' }));
    fireEvent.submit(within(dialog).getByRole('form', { name: '编辑成员' }));
    await waitFor(() => expect(onMemberUpdated).toHaveBeenCalledOnce());
    expect(onMemberUpdated).toHaveBeenCalledWith(updated);
  });
});
