import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { api, type CommercePlatform } from '../src/api';
import { useAdminStore, useUserStore } from '../src/store';
import { PlatformAdminPage } from '../src/pages/PlatformAdminPage';

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
const originalAdapter = api.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];
const id = '6708bd24-cd36-4b34-9ed4-b65324a63918';
const row = (overrides: Partial<CommercePlatform> = {}): CommercePlatform => ({
  id, name: '平台甲', description: '商品图片规范', sortOrder: 3, isActive: true, rulesVersion: 7,
  rules: { mandatory: ['保持产品真实'], defaults: ['建议浅色背景'], legacy: { ratios: ['4:5'], future: true } },
  createdAt: '2026-09-06T00:00:00Z', updatedAt: '2026-09-06T00:00:00Z', ...overrides,
});
let rows: CommercePlatform[];
let read: (config: InternalAxiosRequestConfig) => Promise<CommercePlatform[]>;
let write: (config: InternalAxiosRequestConfig) => Promise<CommercePlatform>;
const writes = () => requests.filter(value => value.method === 'post' || value.method === 'put');
const reads = () => requests.filter(value => value.method === 'get');
const body = (config: InternalAxiosRequestConfig) => JSON.parse(config.data) as Record<string, unknown>;
function failure(config: InternalAxiosRequestConfig, status: number) {
  return new AxiosError('private upstream diagnostics', undefined, config, undefined,
    { data: { error: 'private upstream diagnostics' }, status, statusText: 'Failed', headers: {}, config });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}
function login(who = 'a', admin = true) {
  useUserStore.setState({ userId: 'account-' + who, username: 'admin-' + who, token: 'fixture-' + who, roles: admin ? ['admin'] : ['operator'] });
  useAdminStore.setState({ token: admin ? 'fixture-' + who : null, username: admin ? 'admin-' + who : null });
}
const mount = () => render(<PlatformAdminPage />);
async function edit(name = '平台甲') {
  const card = (await screen.findByText(name, { exact: true })).closest('article')!;
  fireEvent.click(within(card).getByRole('button', { name: /编辑/ }));
  return screen.findByRole('textbox', { name: '平台名称' });
}
const change = (label: string, value: string) => fireEvent.change(label === '平台名称' ? screen.getByRole('textbox', { name: label }) : screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: '保存平台' }));
async function reloadLatest() {
  fireEvent.click(screen.getByRole('button', { name: '重新加载最新版本' }));
  await waitFor(() => expect(screen.queryByText('正在重新加载平台…')).not.toBeInTheDocument());
}

beforeEach(() => {
  requests.length = 0; rows = [row()]; login();
  read = async () => rows;
  write = async config => {
    const input = body(config);
    const saved = row({ ...(config.method === 'put' ? rows.find(value => config.url?.endsWith(value.id)) : { id: '56b28ab3-0d69-40aa-b549-02df6e3c505f' }),
      ...input, rulesVersion: config.method === 'put' ? Number(input.rulesVersion) + 1 : 1 });
    rows = [...rows.filter(value => value.id !== saved.id), saved];
    return saved;
  };
  api.defaults.adapter = async config => {
    requests.push(config);
    if (config.method === 'get' && config.url === '/platforms/admin') {
      return { data: { items: await read(config) }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if ((config.method === 'post' && config.url === '/platforms/admin') || (config.method === 'put' && config.url?.startsWith('/platforms/admin/'))) {
      return { data: await write(config), status: config.method === 'post' ? 201 : 200, statusText: 'OK', headers: {}, config };
    }
    throw new Error('Unexpected API route: ' + config.method + ' ' + config.url);
  };
});
afterEach(() => {
  cleanup(); api.defaults.adapter = originalAdapter;
  useUserStore.getState().logout(); useAdminStore.getState().logout();
  vi.clearAllMocks();
});

describe('platform editor API and rule preservation', () => {
  it('loads the existing admin endpoint with the canonical token and scoped studio controls', async () => {
    mount(); await screen.findByText('平台甲', { exact: true });
    expect(reads()).toHaveLength(1);
    expect(reads()[0].headers.get('Authorization')).toBe('Bearer fixture-a');
    expect(screen.getByRole('heading', { name: '平台管理' }).closest('[data-studio-ui]')).not.toBeNull();
    await edit();
    expect(screen.getByRole('dialog', { name: '编辑平台' })).toHaveAttribute('data-studio-ui');
  });

  it('creates a platform with only a name and empty rule arrays using the existing POST helper', async () => {
    rows = []; mount(); await screen.findByText('暂无平台');
    fireEvent.click(screen.getByRole('button', { name: '新增平台' }));
    change('平台名称', '仅名称'); save();
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: 'post', url: '/platforms/admin' });
    expect(body(writes()[0])).toEqual({ name: '仅名称', description: '', sortOrder: 0, isActive: true, rules: { mandatory: [], defaults: [] } });
  });

  it('edits name, description, order, active state and the two rule arrays without dropping unknown keys', async () => {
    mount(); await edit();
    change('平台名称', '平台甲新版'); change('平台说明', '新版说明'); change('显示排序', '18');
    fireEvent.click(screen.getByLabelText('启用平台'));
    change('必须要求 1', '保持尺寸\n不修改标志');
    fireEvent.click(screen.getByRole('button', { name: '添加必须要求' })); change('必须要求 2', '必须展示全部产品');
    change('推荐默认值 1', '建议柔光'); save();
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: 'put', url: '/platforms/admin/' + id });
    expect(body(writes()[0])).toEqual({ name: '平台甲新版', description: '新版说明', sortOrder: 18, isActive: false, rulesVersion: 7,
      rules: { mandatory: ['保持尺寸\n不修改标志', '必须展示全部产品'], defaults: ['建议柔光'], legacy: { ratios: ['4:5'], future: true } } });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '平台名称' })).not.toBeInTheDocument());
    expect(await screen.findByText('平台甲新版', { exact: true })).toBeInTheDocument();
  });

  it('supports deliberate rule removal and leaves the other array and legacy fields intact', async () => {
    mount(); await edit();
    fireEvent.click(screen.getByRole('button', { name: '移除必须要求 1' })); save();
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(body(writes()[0]).rules).toEqual({ mandatory: [], defaults: ['建议浅色背景'], legacy: { ratios: ['4:5'], future: true } });
  });

  it('fills absent array keys with empty arrays without removing legacy keys', async () => {
    rows = [row({ rules: { customPolicy: { strict: false }, size: [4, 5] } })]; mount(); await edit(); save();
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(body(writes()[0]).rules).toEqual({ customPolicy: { strict: false }, size: [4, 5], mandatory: [], defaults: [] });
  });

  it.each([
    { mandatory: 'old mandatory text', defaults: ['Keep default'] },
    { mandatory: ['Keep mandatory'], defaults: { brightness: 80 } },
    { mandatory: ['text', 3], defaults: null },
  ])('shows unsupported legacy rule shapes read-only and never normalizes them during metadata edits (%j)', async rules => {
    const legacy = { ...rules, extra: { preserved: ['original'] } };
    rows = [row({ rules: legacy })]; mount(); await edit();
    const json = screen.getByLabelText('现有平台规则 JSON（只读）');
    expect(json).toHaveAttribute('readonly'); expect(JSON.parse((json as HTMLTextAreaElement).value)).toEqual(legacy);
    expect(screen.queryByRole('button', { name: '添加必须要求' })).not.toBeInTheDocument();
    change('平台名称', '只改名称'); save();
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(body(writes()[0]).rules).toEqual(legacy);
  });

  it.each([true, false])('toggles active=%s with the complete original rules and CAS version', async isActive => {
    const rules = { mandatory: { unsupported: 'preserve' }, defaults: ['默认'], extension: ['future', { nested: true }] };
    rows = [row({ isActive, rules })]; mount();
    const card = (await screen.findByText('平台甲', { exact: true })).closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: isActive ? /停用/ : /启用/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(body(writes()[0])).toEqual({ name: '平台甲', description: '商品图片规范', sortOrder: 3, isActive: !isActive, rules, rulesVersion: 7 });
  });

  it('keeps both arrays byte-for-byte when only metadata is changed', async () => {
    const rules = { mandatory: ['  保留空格  ', '第一行\n第二行'], defaults: [''], future: { untouched: true } };
    rows = [row({ rules })]; mount(); await edit(); change('平台说明', '只改说明'); save();
    await waitFor(() => expect(writes()).toHaveLength(1)); expect(body(writes()[0]).rules).toEqual(rules);
  });
});

describe('conflict recovery and duplicate write prevention', () => {
  it.each([400, 409])('locks an edit after HTTP %i until an explicit reload, then uses the new snapshot/version', async status => {
    write = async config => { throw failure(config, status); };
    mount(); await edit(); change('必须要求 1', '未保存草稿'); save();
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: '保存平台' })).toBeDisabled();
    expect(screen.getByLabelText('必须要求 1')).toHaveValue('未保存草稿');
    expect(screen.queryByText('private upstream diagnostics')).not.toBeInTheDocument();
    expect(writes()).toHaveLength(1); expect(reads()).toHaveLength(1);
    rows = [row({ name: '最新平台', rulesVersion: 10, rules: { mandatory: ['服务器新要求'], defaults: [], unknownNew: true } })];
    await reloadLatest();
    await waitFor(() => expect(screen.getByLabelText('必须要求 1')).toHaveValue('服务器新要求'));
    write = async config => row({ ...body(config), rulesVersion: 11 });
    change('必须要求 1', '基于最新版本的修改'); save();
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(body(writes()[1])).toMatchObject({ name: '最新平台', rulesVersion: 10, rules: { mandatory: ['基于最新版本的修改'], defaults: [], unknownNew: true } });
  });

  it('keeps stale editing disabled when reload fails and does not retry the write', async () => {
    write = async config => { throw failure(config, 409); };
    mount(); await edit(); save(); await screen.findByRole('alert');
    read = async config => { throw failure(config, 500); };
    await reloadLatest();
    expect(screen.getByRole('button', { name: '保存平台' })).toBeDisabled(); expect(writes()).toHaveLength(1);
  });

  it('does not recreate a missing platform after conflict reload', async () => {
    write = async config => { throw failure(config, 409); };
    mount(); await edit(); save(); await screen.findByRole('alert'); rows = [];
    await reloadLatest();
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '平台名称' })).not.toBeInTheDocument());
    expect(writes()).toHaveLength(1); expect(await screen.findByText('暂无平台')).toBeInTheDocument();
  });

  it('locks a failed toggle until refresh and never sends a second stale version', async () => {
    write = async config => { throw failure(config, 409); }; mount();
    const card = (await screen.findByText('平台甲', { exact: true })).closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: /停用/ })); await screen.findByRole('alert');
    expect(within(card).getByRole('button', { name: /停用/ })).toBeDisabled();
    expect(within(card).getByRole('button', { name: /编辑/ })).toBeDisabled();
    expect(writes()).toHaveLength(1);
  });

  it('submits once even for synchronous duplicate saves and closes no other editor while pending', async () => {
    const pending = deferred<CommercePlatform>(); write = () => pending.promise;
    mount(); await edit();
    act(() => { save(); save(); }); await waitFor(() => expect(writes()).toHaveLength(1));
    expect(screen.getByRole('textbox', { name: '平台名称' })).toBeDisabled();
    await act(async () => { pending.resolve(row({ rulesVersion: 8 })); });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '平台名称' })).not.toBeInTheDocument());
  });
});

describe('session isolation and request ordering', () => {
  it.each(['anonymous', 'member', 'mismatched admin token'])('never loads admin data for %s', async state => {
    if (state === 'anonymous') { useUserStore.getState().logout(); useAdminStore.getState().logout(); }
    else if (state === 'member') login('a', false);
    else useAdminStore.setState({ token: 'old-session-admin' });
    mount(); await act(async () => {});
    expect(requests).toHaveLength(0); expect(screen.queryByRole('button', { name: '新增平台' })).not.toBeInTheDocument();
  });

  it('ignores an older same-session list even when it resolves after a successful edit', async () => {
    const older = deferred<CommercePlatform[]>(), newer = deferred<CommercePlatform[]>(); let call = 0;
    read = () => (++call === 1 ? older.promise : newer.promise);
    mount(); await waitFor(() => expect(reads()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '刷新平台列表' }));
    await waitFor(() => expect(reads()).toHaveLength(2));
    await act(async () => { newer.resolve([row({ name: '最新列表', rulesVersion: 9 })]); });
    await edit('最新列表'); change('平台名称', '已保存的新平台'); save();
    await screen.findByText('已保存的新平台', { exact: true });
    await act(async () => { older.resolve([row({ name: '旧列表' })]); });
    expect(screen.queryByText('旧列表', { exact: true })).not.toBeInTheDocument();
    expect(screen.getByText('已保存的新平台', { exact: true })).toBeInTheDocument();
  });

  it('discards previous-account lists and never flashes old content after switching accounts', async () => {
    const old = deferred<CommercePlatform[]>(); read = config => config.headers.get('Authorization') === 'Bearer fixture-a' ? old.promise : Promise.resolve([row({ name: '乙账号平台' })]);
    mount(); await waitFor(() => expect(reads()).toHaveLength(1));
    act(() => login('b')); await screen.findByText('乙账号平台', { exact: true });
    await act(async () => { old.resolve([row({ name: '甲账号私有规范' })]); });
    expect(screen.queryByText('甲账号私有规范')).not.toBeInTheDocument();
    expect(screen.getByText('乙账号平台', { exact: true })).toBeInTheDocument();
  });

  it('clears an open draft immediately on role loss', async () => {
    mount(); await edit(); change('平台名称', '不应泄露的未保存内容');
    act(() => useUserStore.setState({ roles: ['operator'] }));
    expect(screen.queryByDisplayValue('不应泄露的未保存内容')).not.toBeInTheDocument();
    expect(screen.queryByText('平台甲', { exact: true })).not.toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  });

  it('does not let a previous-session save close a new draft or trigger a new-session refresh', async () => {
    const pending = deferred<CommercePlatform>(); write = () => pending.promise;
    mount(); await edit(); save(); await waitFor(() => expect(writes()).toHaveLength(1));
    rows = [row({ name: '乙账号平台' })]; act(() => login('b'));
    await edit('乙账号平台'); change('平台名称', '乙账号未保存草稿'); const readCount = reads().length;
    await act(async () => { pending.resolve(row({ name: '甲账号已保存', rulesVersion: 8 })); });
    expect(screen.getByRole('textbox', { name: '平台名称' })).toHaveValue('乙账号未保存草稿'); expect(reads()).toHaveLength(readCount);
    expect(screen.queryByText('甲账号已保存')).not.toBeInTheDocument();
  });

  it('invalidates drafts and callbacks even for logout/login to the same account in one React batch', async () => {
    const pending = deferred<CommercePlatform>(); write = () => pending.promise;
    mount(); await edit(); change('平台名称', '前一个登录周期草稿'); save(); await waitFor(() => expect(writes()).toHaveLength(1));
    act(() => { useUserStore.getState().logout(); useAdminStore.getState().logout(); login(); });
    await waitFor(() => expect(reads()).toHaveLength(2));
    expect(screen.queryByDisplayValue('前一个登录周期草稿')).not.toBeInTheDocument();
    await act(async () => { pending.resolve(row({ name: '过期回调', rulesVersion: 8 })); });
    expect(reads()).toHaveLength(2); expect(screen.queryByText('过期回调')).not.toBeInTheDocument();
  });

  it.each([401, 403])('removes already displayed data when refresh returns HTTP %i', async status => {
    mount(); await screen.findByText('平台甲', { exact: true }); read = async config => { throw failure(config, status); };
    fireEvent.click(screen.getByRole('button', { name: '刷新平台列表' }));
    await waitFor(() => expect(screen.queryByText('平台甲', { exact: true })).not.toBeInTheDocument());
  });
});

describe('bounded fields and recoverable load states', () => {
  it.each(['-1', '1.5', '10001', ''])('does not send invalid sort order %j', async value => {
    mount(); await edit(); change('显示排序', value); save();
    expect(writes()).toHaveLength(0); expect(await screen.findByRole('alert')).toHaveTextContent('排序');
  });

  it('counts unknown legacy fields in the backend 20000-character JSON limit', async () => {
    rows = [row({ rules: { mandatory: ['要求'], defaults: [], extension: 'x'.repeat(10_000) } })]; mount(); await edit();
    change('必须要求 1', 'x'.repeat(11_000)); save();
    expect(writes()).toHaveLength(0); expect(await screen.findByRole('alert')).toHaveTextContent('20000');
  });

  it('distinguishes loading and failed lists from a genuine empty list and supports retry', async () => {
    const pending = deferred<CommercePlatform[]>(); read = () => pending.promise; mount();
    expect(screen.getByRole('status')).toHaveTextContent('加载'); expect(screen.queryByText('暂无平台')).not.toBeInTheDocument();
    await act(async () => { pending.reject(new Error('offline')); });
    expect(await screen.findByRole('alert')).toBeInTheDocument(); expect(screen.queryByText('暂无平台')).not.toBeInTheDocument();
    read = async () => [];
    fireEvent.click(screen.getByRole('button', { name: '重新加载最新版本' }));
    expect(await screen.findByText('暂无平台')).toBeInTheDocument();
  });
});

describe('pre-dispatch isolation and defensive legacy handling', () => {
  it('never sends an old-account form with a replacement-account token when the session changes before dispatch', async () => {
    mount(); await edit(); change('平台名称', '甲账号的未公开修改');
    act(() => { save(); login('b'); });
    await waitFor(() => expect(reads()).toHaveLength(2));
    await act(async () => {});
    expect(writes()).toHaveLength(0);
    expect(screen.queryByDisplayValue('甲账号的未公开修改')).not.toBeInTheDocument();
  });

  it.each([null, [], 'old raw rules'])('shows unsupported root JSON %j without replacing it with empty rules', async value => {
    rows = [row({ rules: value as unknown as Record<string, unknown> })]; mount(); await edit();
    const json = screen.getByLabelText('现有平台规则 JSON（只读）');
    expect(json).toHaveAttribute('readonly'); expect(JSON.parse((json as HTMLTextAreaElement).value)).toEqual(value);
    expect(screen.getByRole('button', { name: '保存平台' })).toBeDisabled(); expect(writes()).toHaveLength(0);
  });

  it('does not retry an uncertain create or enable another write without reloading', async () => {
    write = async config => { throw failure(config, 500); };
    mount(); await screen.findByText('平台甲', { exact: true }); fireEvent.click(screen.getByRole('button', { name: '新增平台' }));
    change('平台名称', '可能已保存'); save();
    expect(await screen.findByRole('alert')).toHaveTextContent('无法确认');
    expect(screen.getByRole('button', { name: '保存平台' })).toBeDisabled(); expect(writes()).toHaveLength(1);
  });

  it('closes a local draft with Escape, restores focus, and never writes on cancel', async () => {
    mount(); await edit(); change('平台名称', '取消的修改');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: '编辑平台 平台甲' })).toHaveFocus());
    expect(writes()).toHaveLength(0);
  });

  it('rejects invalid server versions locally instead of inventing a CAS value', async () => {
    rows = [row({ rulesVersion: 0 })]; mount(); await edit();
    expect(screen.getByRole('button', { name: '保存平台' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '重新加载最新版本' })).toBeEnabled();
    expect(writes()).toHaveLength(0);
  });
});
