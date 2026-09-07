import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { AdminDashboard } from '../src/pages/AdminDashboard';
import { StudioShell } from '../src/components/studio-shell/StudioShell';
import { useAdminStore, useUserStore } from '../src/store';
import { UpdatePanel } from '../src/features/updates/UpdatePanel';
import type { ReleaseInfo, UpdateOperation, UpdateStatus } from '../src/features/updates/types';

const originalAdapter = api.defaults.adapter;
const builtAt = '2026-09-07T08:00:00.000Z';
const localStatus = (): UpdateStatus => ({
  current: { version: '0.0.0-dev', revision: 'unknown', builtAt: null, schemaFingerprint: 'unknown', dataEpoch: null },
  updater: { configured: false, available: false, reason: '尚未配置独立更新器' },
  rollback: { available: false, reason: '没有兼容的历史版本' },
});
const release = (version = '1.2.0'): ReleaseInfo => ({
  version, revision: 'b'.repeat(40), builtAt, schemaFingerprint: 'c'.repeat(64), dataEpoch: 1,
  image: `ghcr.io/example/app@sha256:${'d'.repeat(64)}`,
  publishedAt: '2026-09-07T09:00:00.000Z', notes: '修复任务恢复\n完善发布流程',
  url: `https://github.com/example/app/releases/tag/v${version}`,
});
const configuredStatus = (): UpdateStatus => ({
  current: { version: '1.1.0', revision: 'a'.repeat(40), builtAt, schemaFingerprint: 'c'.repeat(64), dataEpoch: 1 },
  updater: { configured: true, available: true },
  rollback: { available: false, reason: '没有兼容的历史版本' },
});
const operation = (patch: Partial<UpdateOperation> = {}): UpdateOperation => ({
  id: 'operation-1', kind: 'upgrade', phase: 'pulling', active: true,
  startedAt: builtAt, updatedAt: builtAt, targetVersion: '1.2.0',
  logs: [{ at: builtAt, level: 'info', message: '正在预拉取可信镜像' }], ...patch,
});
let snapshot: UpdateStatus;
let calls: InternalAxiosRequestConfig[];
let reply: (config: InternalAxiosRequestConfig) => Promise<UpdateStatus>;
function failed(config: InternalAxiosRequestConfig, status?: number) {
  return new AxiosError('RAW_PRIVATE_UPSTREAM_EXCEPTION', status ? 'ERR_BAD_RESPONSE' : 'ERR_NETWORK', config,
    undefined, status ? { data: { error: 'RAW_PRIVATE_UPSTREAM_EXCEPTION', code: 'TEST_ERROR' }, status, statusText: 'fixture', headers: {}, config } : undefined);
}
const posts = () => calls.filter(call => call.method === 'post');
const button = (name: string) => screen.getByRole('button', { name });
async function mount() { await act(async () => { render(<UpdatePanel />); }); }
async function click(name: string) { await act(async () => { fireEvent.click(button(name)); }); }
async function tick(ms = 3_000) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
function acknowledge() {
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: '我已了解维护停机与恢复限制' }));
}

beforeEach(() => {
  calls = []; snapshot = localStatus(); reply = async () => snapshot;
  useAdminStore.setState({ token: 'isolated-admin', username: 'admin' });
  useUserStore.setState({ token: 'isolated-user', userId: 'admin', roles: ['admin'], permissions: null });
  const adapter: AxiosAdapter = async config => {
    calls.push(config);
    if (!['/admin/updates', '/admin/updates/check', '/admin/updates/upgrade', '/admin/updates/rollback'].includes(config.url || '')) {
      throw new AxiosError('Unexpected isolated request', 'ERR_NETWORK', config);
    }
    return { data: await reply(config), status: 200, statusText: 'fixture', headers: {}, config };
  };
  api.defaults.adapter = adapter;
});
afterEach(() => {
  cleanup(); vi.useRealTimers(); api.defaults.adapter = originalAdapter;
  useAdminStore.setState({ token: null, username: null });
  useUserStore.setState({ token: null, userId: null, roles: [], permissions: null });
});

it('opens the administrator 版本更新 tab directly without requesting model or dashboard APIs', async () => {
  render(<MemoryRouter initialEntries={['/admin?tab=updates']}><AdminDashboard /></MemoryRouter>);
  expect(button('版本更新')).toBeInTheDocument();
  expect(await screen.findByText('0.0.0-dev')).toBeInTheDocument();
  expect(screen.getByText('本地开发构建')).toBeInTheDocument();
  expect(button('检查更新')).toBeDisabled();
  expect(screen.queryByText('1.0.0')).not.toBeInTheDocument();
  expect(calls.map(call => [call.method, call.url])).toEqual([['get', '/admin/updates']]);
  expect(calls[0].headers.get('Authorization')).toBe('Bearer isolated-admin');
});

it('explains unconfigured local builds truthfully and displays all server build metadata', async () => {
  await mount();
  expect(screen.getByText(/Linux.*Compose/)).toBeInTheDocument();
  expect(screen.getByText('尚未取得发布信息')).toBeInTheDocument();
  expect(screen.queryByText(/已是最新/)).not.toBeInTheDocument();
  const build = within(screen.getByRole('region', { name: '当前构建' }));
  expect(build.getByText('提交修订')).toBeInTheDocument();
  expect(build.getByText('构建时间')).toBeInTheDocument();
  expect(build.getByText('数据库结构指纹')).toBeInTheDocument();
  expect(build.getAllByText('unknown')).toHaveLength(2);
  expect(build.getByText('未提供')).toBeInTheDocument();
  expect(button('升级版本')).toBeDisabled(); expect(button('回滚版本')).toBeDisabled();
  expect(posts()).toHaveLength(0);
});

it('checks only on explicit request using an empty body and displays the actual stable release', async () => {
  snapshot = configuredStatus(); await mount();
  expect(posts()).toHaveLength(0);
  const build = within(screen.getByRole('region', { name: '当前构建' }));
  expect(build.getByText('a'.repeat(40))).toBeInTheDocument();
  expect(build.getByText(builtAt)).toBeInTheDocument();
  expect(build.getByText('c'.repeat(64))).toBeInTheDocument();
  reply = async config => config.method === 'post' ? { ...snapshot, release: release() } : snapshot;
  await click('检查更新');
  expect(posts().map(call => [call.url, JSON.parse(call.data), call.headers.get('Authorization')]))
    .toEqual([['/admin/updates/check', {}, 'Bearer isolated-admin']]);
  expect(calls[0].timeout).toBe(5_000);
  expect(posts()[0].timeout).toBe(70_000);
  expect(screen.getByText('1.2.0')).toBeInTheDocument();
  expect(screen.getByText(release().publishedAt)).toBeInTheDocument();
  expect(screen.getByText(release().image)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '查看发布页面' })).toHaveAttribute('rel', 'noopener noreferrer');
  expect(button('升级版本')).toBeEnabled();
});

it('renders release notes and curated messages as text and rejects executable release links', async () => {
  const unsafe = '<img src=x onerror="alert(1)"><script>alert(1)</script>\n[click](javascript:alert(1))';
  snapshot = { ...configuredStatus(), release: { ...release(), notes: unsafe, url: 'javascript:alert(1)' },
    operation: operation({ active: false, phase: 'failed', error: unsafe, logs: [{ at: builtAt, level: 'error', message: unsafe }] }) };
  await mount();
  expect(screen.getByLabelText('发布说明').textContent).toBe(unsafe);
  expect(screen.getByRole('log')).toHaveTextContent('<img');
  expect(document.querySelector('img, script')).toBeNull();
  expect(screen.queryByRole('link', { name: '查看发布页面' })).not.toBeInTheDocument();
});

it.each(['1.1.0', '1.0.9', '1.2.0-beta.1'])('does not offer an upgrade for equal, older, or prerelease versions (%s)', async version => {
  snapshot = { ...configuredStatus(), release: release(version) }; await mount();
  expect(button('升级版本')).toBeDisabled();
});

it('requires an explicit risk acknowledgement and version-specific upgrade confirmation; cancel sends nothing', async () => {
  snapshot = { ...configuredStatus(), release: release() }; await mount();
  await click('升级版本');
  let dialog = within(screen.getByRole('dialog', { name: '确认升级至 1.2.0' }));
  expect(dialog.getByText(/不会自动恢复数据库备份/)).toBeInTheDocument();
  expect(button('确认升级')).toBeDisabled(); expect(posts()).toHaveLength(0);
  await click('取消'); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(posts()).toHaveLength(0);
  await click('升级版本'); acknowledge();
  reply = async () => ({ ...snapshot, operation: operation() });
  await click('确认升级');
  expect(posts().map(call => [call.url, JSON.parse(call.data)])).toEqual([['/admin/updates/upgrade', { version: '1.2.0' }]]);
  expect(posts()[0].timeout).toBe(15_000);
  expect(button('升级版本')).toBeDisabled(); expect(button('检查更新')).toBeDisabled();
  expect(screen.getByRole('log')).toHaveTextContent('正在预拉取可信镜像');
});

it('only offers the recorded compatible rollback and confirms that current data will be preserved', async () => {
  snapshot = { ...configuredStatus(), rollback: { available: true, version: '1.0.0' } }; await mount();
  await click('回滚版本');
  expect(within(screen.getByRole('dialog', { name: '确认回滚至 1.0.0' })).getByText(/保留当前数据库/)).toBeInTheDocument();
  expect(button('确认回滚')).toBeDisabled(); acknowledge();
  reply = async () => ({ ...snapshot, operation: operation({ kind: 'rollback', targetVersion: '1.0.0' }) });
  await click('确认回滚');
  expect(posts().map(call => [call.url, JSON.parse(call.data)])).toEqual([['/admin/updates/rollback', { version: '1.0.0' }]]);
  expect(posts()[0].timeout).toBe(15_000);
});

it('explains incompatible rollback and manual recovery without promising automatic database restoration', async () => {
  snapshot = { ...configuredStatus(), rollback: { available: false, reason: '数据库结构指纹不同，禁止回滚' },
    operation: operation({ active: false, phase: 'recovery-required', error: '升级失败，维护状态保留' }) };
  await mount();
  expect(button('回滚版本')).toBeDisabled();
  expect(screen.getByText('数据库结构指纹不同，禁止回滚')).toBeInTheDocument();
  expect(screen.getByText(/跨数据库结构.*人工恢复/)).toBeInTheDocument();
  expect(screen.getByText('升级失败，维护状态保留')).toBeInTheDocument();
});

it('retains staged logs through 502, 503, and disconnect, then recovers the current build without logging out', async () => {
  vi.useFakeTimers(); snapshot = { ...configuredStatus(), operation: operation() }; await mount();
  for (const status of [502, 503, undefined]) {
    reply = async config => { throw failed(config, status); };
    await tick();
    expect(screen.getByText(/服务暂时不可达.*自动重试/)).toBeInTheDocument();
    expect(screen.getByRole('log')).toHaveTextContent('正在预拉取可信镜像');
    expect(button('检查更新')).toBeDisabled();
    expect(useAdminStore.getState().token).toBe('isolated-admin');
    expect(useUserStore.getState().token).toBe('isolated-user');
  }
  snapshot = { ...snapshot, operation: operation({ phase: 'verifying', logs: [
    ...operation().logs, { at: builtAt, level: 'info', message: '正在校验新版本健康状态' },
  ] }) };
  reply = async () => snapshot; await tick();
  expect(screen.getByRole('log')).toHaveTextContent('正在校验新版本健康状态');
  expect(screen.getByText('verifying')).toBeInTheDocument();
  snapshot = { ...snapshot, current: release(), operation: operation({ active: false, phase: 'succeeded' }) };
  await tick();
  expect(within(screen.getByRole('region', { name: '当前构建' })).getByText('1.2.0')).toBeInTheDocument();
  expect(screen.queryByText(/服务暂时不可达/)).not.toBeInTheDocument();
  expect(posts()).toHaveLength(0);
  expect(screen.queryByText('RAW_PRIVATE_UPSTREAM_EXCEPTION')).not.toBeInTheDocument();
});

it('recovers from an initial outage without inventing local build information', async () => {
  vi.useFakeTimers(); reply = async config => { throw failed(config, 503); }; await mount();
  expect(screen.queryByText('0.0.0-dev')).not.toBeInTheDocument();
  expect(screen.queryByText('本地开发构建')).not.toBeInTheDocument();
  expect(screen.getByText(/服务暂时不可达/)).toBeInTheDocument();
  reply = async () => configuredStatus(); await tick();
  expect(screen.getByText('1.1.0')).toBeInTheDocument();
  expect(button('检查更新')).toBeEnabled();
});

it('does not retry an ambiguous upgrade POST, blocks duplicate actions, and recovers by GET only', async () => {
  vi.useFakeTimers(); snapshot = { ...configuredStatus(), release: release() }; await mount();
  await click('升级版本'); acknowledge();
  reply = async config => { if (config.method === 'post') throw failed(config, 502); return snapshot; };
  await click('确认升级');
  expect(button('升级版本')).toBeDisabled();
  await tick();
  expect(screen.getByText(/尚未确认.*请勿重复提交/)).toBeInTheDocument();
  expect(button('升级版本')).toBeDisabled();
  snapshot = { ...snapshot, operation: operation() }; await tick();
  expect(screen.getByRole('log')).toHaveTextContent('正在预拉取可信镜像');
  expect(posts()).toHaveLength(1);
});

it('invalidates an open confirmation when polling discovers a changed release digest', async () => {
  vi.useFakeTimers(); snapshot = { ...configuredStatus(), release: release() }; await mount();
  await click('升级版本'); acknowledge(); expect(button('确认升级')).toBeEnabled();
  snapshot = { ...snapshot, release: { ...release(), image: `ghcr.io/example/app@sha256:${'e'.repeat(64)}` } };
  await tick(15_000);
  expect(button('确认升级')).toBeDisabled();
  expect(screen.getByText(/状态已变化.*重新确认/)).toBeInTheDocument();
  expect(posts()).toHaveLength(0);
});

it('disables stale upgrade and rollback controls when the updater becomes unavailable', async () => {
  vi.useFakeTimers(); snapshot = { ...configuredStatus(), release: release(), rollback: { available: true, version: '1.0.0' } };
  await mount(); snapshot = { ...snapshot, updater: { configured: true, available: false, reason: '更新器暂时不可用' } };
  await tick(15_000);
  expect(screen.getByText('更新器暂时不可用')).toBeInTheDocument();
  expect(button('升级版本')).toBeDisabled(); expect(button('回滚版本')).toBeDisabled();
});

it('does not suppress genuine 401 invalidation or treat a 403 as a temporary outage', async () => {
  vi.useFakeTimers(); reply = async config => { throw failed(config, 403); }; await mount();
  expect(screen.getByText(/没有版本更新管理权限/)).toBeInTheDocument();
  expect(useAdminStore.getState().token).toBe('isolated-admin');
  const count = calls.length; await tick(30_000); expect(calls).toHaveLength(count);
  cleanup(); reply = async config => { throw failed(config, 401); }; await mount();
  expect(useAdminStore.getState().token).toBeNull(); expect(useUserStore.getState().token).toBeNull();
});

it('aborts pending reads on unmount and never schedules overlapping requests', async () => {
  vi.useFakeTimers(); snapshot = { ...configuredStatus(), operation: operation() };
  let finish!: (value: UpdateStatus) => void;
  reply = () => new Promise(resolve => { finish = resolve; }); await mount();
  expect(calls).toHaveLength(1); expect(calls[0].timeout).toBe(5_000);
  await tick(30_000); expect(calls).toHaveLength(1);
  cleanup(); expect(calls[0].signal?.aborted).toBe(true);
  await act(async () => { finish(snapshot); }); await tick(30_000);
  expect(calls).toHaveLength(1);
});

it('does not claim the embedded system is healthy while on the update maintenance surface', async () => {
  snapshot = { ...configuredStatus(), operation: operation() };
  await act(async () => { render(<MemoryRouter initialEntries={['/admin-embedded?tab=updates']}><AdminDashboard embedded /></MemoryRouter>); });
  expect(screen.queryByText('系统运行正常')).not.toBeInTheDocument();
  expect(screen.getByRole('log')).toBeInTheDocument();
});

it('displays the release-policy data epoch from the revised build contract', async () => {
  snapshot = { ...configuredStatus(), current: { ...configuredStatus().current, dataEpoch: 7 } }; await mount();
  const build = within(screen.getByRole('region', { name: '当前构建' }));
  expect(build.getByText('数据兼容代次')).toBeInTheDocument();
  expect(build.getByText('7')).toBeInTheDocument();
  expect(screen.getByText(/数据兼容代次.*一致/)).toBeInTheDocument();
});

it('invalidates approval when the advertised release data epoch changes', async () => {
  vi.useFakeTimers(); snapshot = { ...configuredStatus(), release: release() }; await mount();
  await click('升级版本'); acknowledge();
  snapshot = { ...snapshot, release: { ...release(), dataEpoch: 2 } }; await tick(15_000);
  expect(button('确认升级')).toBeDisabled(); expect(posts()).toHaveLength(0);
});

it.each(['failed', 'interrupted', 'recovery-required'])('does not start another upgrade from an unresolved %s operation, but still offers advertised compatible rollback', async phase => {
  snapshot = { ...configuredStatus(), release: release(), rollback: { available: true, version: '1.0.0' },
    operation: operation({ active: false, phase, error: '维护状态待确认' }) };
  await mount();
  expect(button('升级版本')).toBeDisabled(); expect(button('回滚版本')).toBeEnabled();
  expect(screen.getByText(/先处理失败或中断的操作/)).toBeInTheDocument();
});

it('keeps the previous logs visible in the app bridge unavailable envelope and resumes polling urgently', async () => {
  vi.useFakeTimers(); snapshot = { ...configuredStatus(), release: release(), operation: operation() }; await mount();
  snapshot = { ...configuredStatus(), updater: { configured: true, available: false, reason: '更新器暂时不可用' } };
  await tick();
  expect(screen.getByRole('log')).toHaveTextContent('正在预拉取可信镜像');
  expect(screen.getByText(/以下为最后已知状态/)).toBeInTheDocument();
  expect(button('升级版本')).toBeDisabled();
  snapshot = { ...configuredStatus(), operation: operation({ phase: 'health' }) }; await tick();
  expect(screen.getByText('health')).toBeInTheDocument();
});

it('serializes a pending check, blocks duplicate clicks, and never invokes models', async () => {
  snapshot = configuredStatus(); await mount();
  let finish!: (value: UpdateStatus) => void;
  reply = () => new Promise(resolve => { finish = resolve; });
  await click('检查更新'); await click('检查更新');
  expect(posts()).toHaveLength(1); expect(button('检查更新')).toBeDisabled();
  expect(button('重新读取状态')).toBeDisabled();
  await act(async () => { finish({ ...snapshot, release: release() }); });
  expect(button('检查更新')).toBeEnabled(); expect(button('升级版本')).toBeEnabled();
  expect(calls.map(call => call.url)).toEqual(['/admin/updates', '/admin/updates/check']);
});

it('does not poll an unconfigured installation, but can explicitly re-read configuration', async () => {
  vi.useFakeTimers(); await mount(); await tick(60_000); expect(calls).toHaveLength(1);
  snapshot = configuredStatus(); await click('重新读取状态');
  expect(button('检查更新')).toBeEnabled(); expect(calls).toHaveLength(2);
});

it('rejects a duplicate confirmation while upgrade acceptance is still pending', async () => {
  snapshot = { ...configuredStatus(), release: release() }; await mount();
  await click('升级版本'); acknowledge();
  let finish!: (value: UpdateStatus) => void;
  reply = () => new Promise(resolve => { finish = resolve; });
  const confirm = button('确认升级');
  await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm); });
  expect(posts()).toHaveLength(1); expect(button('升级版本')).toBeDisabled(); expect(button('回滚版本')).toBeDisabled();
  await act(async () => { finish({ ...snapshot, operation: operation() }); });
  expect(screen.getByRole('log')).toHaveTextContent('正在预拉取可信镜像');
});

it('aborts the old account request, drops its late response and clears an open approval on account change', async () => {
  snapshot = { ...configuredStatus(), release: release() }; await mount();
  await click('升级版本'); acknowledge();
  let finish!: (value: UpdateStatus) => void;
  reply = config => config.headers.get('Authorization') === 'Bearer isolated-admin'
    ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(localStatus());
  await click('重新读取状态');
  const oldRead = calls[calls.length - 1];
  await act(async () => {
    useAdminStore.setState({ token: 'new-admin', username: 'second' });
    useUserStore.setState({ token: 'new-user', userId: 'second' });
  });
  expect(oldRead.signal?.aborted).toBe(true);
  await act(async () => { finish(snapshot); });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByText('0.0.0-dev')).toBeInTheDocument();
  expect(screen.queryByText('1.2.0')).not.toBeInTheDocument();
  expect(useAdminStore.getState().token).toBe('new-admin');
});

it('allows the updater-advertised recovery rollback even when its version equals the still-running app', async () => {
  snapshot = { ...configuredStatus(), rollback: { available: true, version: '1.1.0' },
    operation: operation({ active: false, phase: 'failed', error: '切换前失败，维护仍开启' }) };
  await mount(); await click('回滚版本');
  expect(screen.getByRole('dialog', { name: '确认回滚至 1.1.0' })).toBeInTheDocument();
  acknowledge(); reply = async () => ({ ...snapshot, operation: operation({ id: 'recovery-2', kind: 'rollback', targetVersion: '1.1.0' }) });
  await click('确认回滚');
  expect(posts().map(call => [call.url, JSON.parse(call.data)])).toEqual([['/admin/updates/rollback', { version: '1.1.0' }]]);
  expect(screen.queryByText(/尚未确认操作是否已受理/)).not.toBeInTheDocument();
});

it('keeps an ambiguously submitted rollback locked when a later status read is rejected', async () => {
  vi.useFakeTimers(); snapshot = { ...configuredStatus(), rollback: { available: true, version: '1.0.0' } };
  await mount(); await click('回滚版本'); acknowledge();
  reply = async config => { throw failed(config, config.method === 'post' ? 503 : 400); };
  await click('确认回滚'); await tick();
  reply = async () => snapshot; await click('重新读取状态');
  expect(button('回滚版本')).toBeDisabled();
  expect(screen.getByText(/尚未确认.*请勿重复提交/)).toBeInTheDocument();
  snapshot = { ...snapshot, current: { ...snapshot.current, version: '1.0.0' },
    operation: operation({ id: 'rollback-2', kind: 'rollback', targetVersion: '1.0.0', active: false, phase: 'completed' }) };
  await tick();
  expect(posts()).toHaveLength(1);
  expect(screen.queryByText(/尚未确认操作是否已受理/)).not.toBeInTheDocument();
});

it('starts a new polling scope after an A to B to A account transition in one React batch', async () => {
  vi.useFakeTimers(); snapshot = { ...configuredStatus(), operation: operation() }; await mount();
  await act(async () => {
    useAdminStore.setState({ token: 'other-admin' });
    useAdminStore.setState({ token: 'isolated-admin' });
  });
  snapshot = { ...snapshot, operation: operation({ phase: 'health' }) }; await tick();
  expect(screen.getByText('health')).toBeInTheDocument();
});
it('allows a freshly confirmed upgrade after a known pre-maintenance failure without auto-retrying it', async () => {
  vi.useFakeTimers();
  snapshot = { ...configuredStatus(), release: release(),
    operation: operation({ active: false, phase: 'failed', error: '镜像预拉取失败，尚未进入维护', recoveryRequired: false }) };
  await mount(); await tick(15_000);
  expect(button('升级版本')).toBeEnabled();
  expect(screen.queryByText(/先处理失败或中断的操作/)).not.toBeInTheDocument();
  expect(posts()).toHaveLength(0);
  await click('升级版本');
  expect(button('确认升级')).toBeDisabled(); acknowledge();
  reply = async () => ({ ...snapshot, operation: operation({ id: 'explicit-retry-2' }) });
  await click('确认升级');
  expect(posts().map(call => [call.url, JSON.parse(call.data)])).toEqual([['/admin/updates/upgrade', { version: '1.2.0' }]]);
  expect(button('升级版本')).toBeDisabled();
});

it('treats explicit recoveryRequired true as authoritative even without a recognized failure phase', async () => {
  snapshot = { ...configuredStatus(), release: release(),
    operation: operation({ active: false, phase: 'completed', recoveryRequired: true }) };
  await mount();
  expect(button('升级版本')).toBeDisabled();
  expect(screen.getByText(/先处理失败或中断的操作/)).toBeInTheDocument();
  expect(posts()).toHaveLength(0);
});

it.each([true, undefined])('invalidates an open upgrade approval when recovery safety changes from false to %s', async recoveryRequired => {
  vi.useFakeTimers();
  snapshot = { ...configuredStatus(), release: release(),
    operation: operation({ active: false, phase: 'failed', error: '切换前失败', recoveryRequired: false }) };
  await mount(); await click('升级版本'); acknowledge();
  expect(button('确认升级')).toBeEnabled();
  snapshot = { ...snapshot, operation: { ...snapshot.operation!, recoveryRequired } };
  await tick(15_000);
  expect(button('确认升级')).toBeDisabled();
  expect(screen.getByText(/状态已变化.*重新确认/)).toBeInTheDocument();
  expect(posts()).toHaveLength(0);
});

it('does not let recoveryRequired false clear uncertainty about a lost upgrade response', async () => {
  vi.useFakeTimers();
  snapshot = { ...configuredStatus(), release: release(),
    operation: operation({ active: false, phase: 'failed', error: '之前的预拉取失败', recoveryRequired: false }) };
  await mount(); await click('升级版本'); acknowledge();
  reply = async config => { if (config.method === 'post') throw failed(config, 502); return snapshot; };
  await click('确认升级'); await tick(30_000);
  expect(button('升级版本')).toBeDisabled();
  expect(screen.getByText(/尚未确认.*请勿重复提交/)).toBeInTheDocument();
  expect(posts()).toHaveLength(1);
});

it('keeps mutation controls locked for an active operation even when recoveryRequired is false', async () => {
  snapshot = { ...configuredStatus(), release: release(), rollback: { available: true, version: '1.0.0' },
    operation: operation({ recoveryRequired: false }) };
  await mount();
  expect(button('升级版本')).toBeDisabled(); expect(button('回滚版本')).toBeDisabled();
  expect(button('检查更新')).toBeDisabled(); expect(posts()).toHaveLength(0);
});

it('exposes the embedded updates route in both desktop and mobile administrator subnavigation', async () => {
  const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
  await act(async () => {
    render(<MemoryRouter initialEntries={['/admin-embedded?tab=updates']}>
      <StudioShell siteName="测试平台" title="管理后台" username="admin" permissions={permissions} isAdmin>
        <AdminDashboard embedded />
      </StudioShell>
    </MemoryRouter>);
  });
  const link = within(screen.getByRole('navigation', { name: '主要导航' })).getByRole('link', { name: '版本更新' });
  expect(link).toHaveAttribute('href', '/admin-embedded?tab=updates');
  expect(link).toHaveAttribute('aria-current', 'page');
  expect(screen.getByText('0.0.0-dev')).toBeInTheDocument();
  await click('打开导航');
  const drawer = within(screen.getByRole('dialog', { name: '工作台导航' }));
  const mobileLink = drawer.getByRole('link', { name: '版本更新' });
  expect(mobileLink).toHaveAttribute('href', '/admin-embedded?tab=updates');
  expect(mobileLink).toHaveAttribute('aria-current', 'page');
  await act(async () => { fireEvent.click(mobileLink); });
  expect(screen.queryByRole('dialog', { name: '工作台导航' })).not.toBeInTheDocument();
  expect(calls.map(call => call.url)).toEqual(['/admin/updates']);
});

it('does not expose administrator updates navigation to a non-admin account', async () => {
  const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
  await act(async () => {
    render(<MemoryRouter initialEntries={['/admin-embedded?tab=updates']}>
      <StudioShell siteName="测试平台" title="工作台" username="member" permissions={permissions} isAdmin={false}>
        <p>普通成员页面</p>
      </StudioShell>
    </MemoryRouter>);
  });
  expect(screen.queryByRole('link', { name: '版本更新' })).not.toBeInTheDocument();
  await click('打开导航');
  expect(within(screen.getByRole('dialog')).queryByRole('link', { name: '版本更新' })).not.toBeInTheDocument();
  expect(calls).toHaveLength(0);
});

it.each([
  'Updates are not configured. Configure the independent updater and machine token on the server.',
  'UPDATES_NOT_CONFIGURED',
])('translates the known unconfigured reason into Chinese (%s), including rollback availability', async reason => {
  const rollbackReason = 'Rollback availability cannot be verified without the updater.';
  snapshot = { ...localStatus(), updater: { configured: false, available: false, reason },
    rollback: { available: false, reason: rollbackReason } };
  await mount();
  expect(screen.queryByText(reason)).not.toBeInTheDocument();
  expect(screen.queryByText(rollbackReason)).not.toBeInTheDocument();
  expect(screen.getByLabelText('更新器配置说明')).toHaveTextContent('请由部署管理员在服务器端配置独立更新器和认证凭据');
  expect(screen.getByRole('region', { name: '兼容回滚' })).toHaveTextContent('未连接独立更新器，暂时无法确认可用的兼容回滚版本');
  expect(button('升级版本')).toBeDisabled(); expect(posts()).toHaveLength(0);
});

it('uses Chinese fallback explanations instead of rendering unknown English availability reasons', async () => {
  snapshot = { ...localStatus(), updater: { configured: false, available: false, reason: 'Unknown deployment configuration state.' },
    rollback: { available: false, reason: 'Unrecognized rollback availability.' } };
  await mount();
  expect(screen.queryByText(snapshot.updater.reason!)).not.toBeInTheDocument();
  expect(screen.queryByText(snapshot.rollback.reason!)).not.toBeInTheDocument();
  expect(screen.getByLabelText('更新器配置说明')).toHaveTextContent('请由部署管理员');
  expect(button('检查更新')).toBeDisabled();
});

it('preserves Chinese availability reasons supplied by the backend', async () => {
  snapshot = { ...localStatus(), updater: { configured: false, available: false, reason: '独立更新器未启用，请联系部署管理员。' },
    rollback: { available: false, reason: '没有本机记录的前一版本' } };
  await mount();
  expect(screen.getByText(snapshot.updater.reason!)).toBeInTheDocument();
  expect(screen.getByText(snapshot.rollback.reason!)).toBeInTheDocument();
});

it.each([
  'The updater is unavailable. Check the updater service and configuration; an interrupted operation may require recovery.',
  'UPDATER_UNAVAILABLE',
])('translates configured updater unavailability into Chinese (%s)', async reason => {
  snapshot = { ...configuredStatus(), updater: { configured: true, available: false, reason },
    rollback: { available: false, reason: 'No compatible rollback is currently available. Cross-schema recovery requires separately reviewed manual recovery; database backups are never restored automatically.' } };
  await mount();
  expect(screen.queryByText(reason)).not.toBeInTheDocument();
  expect(screen.queryByText(snapshot.rollback.reason!)).not.toBeInTheDocument();
  expect(screen.getByText(/独立更新器暂时不可用.*请勿重复提交升级/)).toBeInTheDocument();
  expect(button('升级版本')).toBeDisabled();
});
