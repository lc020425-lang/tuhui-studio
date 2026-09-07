import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api';
import { Sub2ApiSyncEditor } from '../src/features/sub2api/Sub2ApiSyncEditor';
import { useAdminStore, useUserStore } from '../src/store';

// All data is synthetic. The real Axios helpers run against this offline adapter only.
const path = '/config/admin/sub2api/invocation';
const originalAdapter = api.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];
const directory = () => ({ baseUrl: 'https://sub2api.invalid', adminKey: '', adminKeyConfigured: true,
  revision: 'directory-1', models: ['fixture-image'], catalog: [{ id: 'catalog-17', groupId: 17,
    groupName: '绘图组', model: 'fixture-image', suggestedGroup: 'image', source: 'admin-group-candidates', availability: 'unverified' }],
  lastSyncedAt: '2026-09-01T00:00:00.000Z', warnings: [], catalogCurrent: true });
const provider = (name = 'image-provider', protocol = 'openai-images', configured = false, compatible = true) => ({
  provider: name, label: name, models: ['fixture-model'], apiProtocol: protocol, active: false, apiKeyConfigured: configured, compatible,
});
const state = (configured = false) => ({ revision: 'local-1', groups: [
  { groupId: 17, groupName: '绘图组', providers: [provider('image-provider', 'openai-images', configured),
    provider('language-provider', 'openai-messages')], binding: null },
  { groupId: 23, groupName: '视频组', providers: [provider('video-provider', 'agnes-video')], binding: null },
] });
const candidate = (keyId = 101, overrides: Record<string, unknown> = {}) => ({ keyId, userId: 7,
  accountLabel: '管理员账号 #7', keyLabel: `凭据 #${keyId}`, role: 'admin', status: 'active', available: true,
  reason: null, expiresAt: null, restrictedIps: false, candidateRevision: `candidate-${keyId}`, ...overrides });
const candidates = (groupId = 17) => ({ revision: 'local-1', groupId, candidates: [candidate(),
  candidate(102, { userId: 8, accountLabel: '账号 #8', role: 'user', restrictedIps: true }),
  candidate(103, { status: 'expired', available: false, reason: 'expired', expiresAt: '2020-01-01T00:00:00.000Z' }),
  candidate(104, { available: false, reason: 'masked' }),
] });
const bound = () => ({ success: true, updatedProviders: ['image-provider', 'language-provider'], view: {
  revision: 'local-2', groups: [{ ...state().groups[0], providers: [provider(), provider('language-provider', 'openai-messages')]
    .map(value => ({ ...value, apiKeyConfigured: true, active: true })),
    binding: { keyId: 101, userId: 7, accountLabel: '管理员账号 #7', keyLabel: '凭据 #101', boundAt: '2026-09-07T00:00:00.000Z' } }, state().groups[1]],
} });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function failure(status?: number) {
  return new AxiosError('fixture-secret raw upstream error', 'ERR_BAD_RESPONSE', undefined, undefined,
    status ? { status, statusText: 'Failure', headers: {}, config: {} as never,
      data: { error: 'fixture-secret raw upstream error' } } : undefined);
}
let readState: () => unknown;
let readCandidates: (body: { revision: string; groupId: number }) => unknown;
let writeBinding: (body: Record<string, unknown>) => unknown;
const calls = (suffix = '') => requests.filter(request => request.url === path + suffix);
const bindingPanel = () => within(screen.getByRole('region', { name: 'Sub2API 调用绑定' }));
const bindButton = () => bindingPanel().getByRole('button', { name: '绑定并启用本组模型' });
const confirmBox = () => bindingPanel().getByRole('checkbox', { name: /我确认.*绑定.*启用/ });
const groupButton = (name = '绘图组') => bindingPanel().getByRole('button', { name: new RegExp(name) });
const keyRadio = (id = 101) => bindingPanel().getByRole('radio', { name: new RegExp(`凭据 #${id}(?:\\D|$)`) });
async function mount(onImported = vi.fn()) {
  const rendered = render(<Sub2ApiSyncEditor onImported={onImported} />);
  await waitFor(() => expect(screen.getByLabelText('Sub2API Base URL')).toHaveValue('https://sub2api.invalid'));
  return { ...rendered, onImported };
}
async function open() {
  fireEvent.click(screen.getByRole('button', { name: '配置调用绑定' }));
  await waitFor(() => expect(groupButton()).toBeEnabled());
}
async function loadCandidates(groupName = '绘图组') {
  fireEvent.click(groupButton(groupName));
  fireEvent.click(bindingPanel().getByRole('button', { name: '读取候选凭据元数据' }));
  await waitFor(() => expect(keyRadio()).toBeEnabled());
}
async function ready() {
  await open(); await loadCandidates();
  fireEvent.click(keyRadio()); fireEvent.click(confirmBox());
  expect(bindButton()).toBeEnabled();
}

beforeEach(() => {
  requests.length = 0;
  useAdminStore.setState({ token: 'fixture-admin-session-A', username: 'fixture-admin' });
  useUserStore.setState({ token: 'fixture-user-session', username: 'fixture-user' });
  readState = () => state();
  readCandidates = body => candidates(body.groupId);
  writeBinding = () => bound();
  api.defaults.adapter = async request => {
    requests.push(request);
    let data: unknown;
    if (request.url === '/config/admin/sub2api' && request.method === 'get') data = directory();
    else if (request.url === path && request.method === 'get') data = await readState();
    else if (request.url === path + '/candidates' && request.method === 'post') data = await readCandidates(JSON.parse(request.data));
    else if (request.url === path + '/bind' && request.method === 'post') data = await writeBinding(JSON.parse(request.data));
    else throw new Error('Unexpected offline route');
    return { data, status: 200, statusText: 'OK', headers: {}, config: request };
  };
});
afterEach(() => { cleanup(); api.defaults.adapter = originalAdapter; vi.restoreAllMocks(); });

describe('Sub2API invocation binding (offline frontend only)', () => {
  it('defers local reads until opened, exposes only imported groups, and does not read candidates automatically', async () => {
    await mount();
    expect(requests.map(request => request.url)).toEqual(['/config/admin/sub2api']);
    await open();
    expect(calls()).toHaveLength(1);
    expect(calls()[0].headers.get('Authorization')).toBe('Bearer fixture-admin-session-A');
    expect(calls()[0].signal).toBeDefined();
    expect(groupButton('视频组')).toBeEnabled();
    expect(calls('/candidates')).toHaveLength(0);
    fireEvent.click(groupButton());
    expect(bindingPanel().getByText(/language-provider/)).toBeInTheDocument();
    expect(bindingPanel().queryByText(/不兼容/)).not.toBeInTheDocument();
    expect(calls('/candidates')).toHaveLength(0);
    expect(bindButton()).toBeDisabled();
  });

  it('requires an explicit eligible account/key selection and separate confirmation; candidate listing is read-only upstream', async () => {
    await mount(); await open(); await loadCandidates();
    expect(calls('/candidates')).toHaveLength(1);
    expect(JSON.parse(calls('/candidates')[0].data)).toEqual({ revision: 'local-1', groupId: 17 });
    expect(keyRadio()).not.toBeChecked();
    expect(keyRadio(102)).not.toBeChecked();
    expect(keyRadio(103)).toBeDisabled();
    expect(keyRadio(104)).toBeDisabled();
    expect(bindingPanel().getByText(/已过期/)).toBeInTheDocument();
    expect(bindingPanel().getByText(/已掩码/)).toBeInTheDocument();
    expect(bindingPanel().getByText(/IP 限制/)).toBeInTheDocument();
    expect(confirmBox()).toBeDisabled();
    fireEvent.click(keyRadio());
    expect(confirmBox()).not.toBeChecked();
    expect(bindButton()).toBeDisabled();
    fireEvent.click(confirmBox());
    expect(bindButton()).toBeEnabled();
    fireEvent.click(keyRadio(102));
    expect(confirmBox()).not.toBeChecked();
    expect(bindButton()).toBeDisabled();
    expect(bindingPanel().getByText(/只读.*上游.*不创建.*不修改/)).toBeInTheDocument();
    expect(bindingPanel().getByText(/不执行.*模型调用.*能力未验证/)).toBeInTheDocument();
    expect(bindingPanel().queryByRole('textbox')).not.toBeInTheDocument();
    expect(bindingPanel().queryByLabelText('调用 Key')).not.toBeInTheDocument();
    expect(calls('/bind')).toHaveLength(0);
  });

  it('sends a key-free confirmed DTO exactly once and refreshes each affected provider category after success', async () => {
    const pending = deferred<ReturnType<typeof bound>>();
    writeBinding = () => pending.promise;
    const { onImported } = await mount(); await ready();
    const button = bindButton();
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(calls('/bind')).toHaveLength(1));
    expect(JSON.parse(calls('/bind')[0].data)).toEqual({ revision: 'local-1', groupId: 17, keyId: 101, userId: 7,
      candidateRevision: 'candidate-101', confirmed: true, replaceExisting: false });
    expect(calls('/bind')[0].headers.get('Authorization')).toBe('Bearer fixture-admin-session-A');
    expect(screen.getByLabelText('Sub2API Base URL')).toBeDisabled();
    expect(groupButton('视频组')).toBeDisabled();
    expect(bindingPanel().getByRole('button', { name: '收起调用绑定' })).toBeDisabled();
    await act(async () => { pending.resolve(bound()); });
    await waitFor(() => expect(bindingPanel().getByRole('status')).toHaveTextContent(/绑定已保存.*能力未验证/));
    expect(onImported).toHaveBeenCalledTimes(2);
    expect(onImported.mock.calls.map(([value]) => [value.provider, value.group])).toEqual([
      ['image-provider', 'image'], ['language-provider', 'language'],
    ]);
    expect(bindingPanel().getAllByText(/已启用/).length).toBeGreaterThan(0);
    expect(bindButton()).toBeDisabled();
    expect(calls('/bind')).toHaveLength(1);
  });

  it('offers replacement only for configured keys and does not conflate it with activation confirmation', async () => {
    readState = () => state(true);
    await mount(); await open(); await loadCandidates();
    const replace = bindingPanel().getByRole('checkbox', { name: /允许替换.*已有调用 Key/ });
    expect(replace).not.toBeChecked();
    fireEvent.click(keyRadio()); fireEvent.click(confirmBox());
    fireEvent.click(replace);
    expect(confirmBox()).not.toBeChecked();
    expect(bindButton()).toBeDisabled();
    fireEvent.click(confirmBox()); fireEvent.click(bindButton());
    await waitFor(() => expect(calls('/bind')).toHaveLength(1));
    expect(JSON.parse(calls('/bind')[0].data).replaceExisting).toBe(true);
  });

  it('does not offer replacement when none of the imported providers has a key', async () => {
    await mount(); await ready();
    expect(bindingPanel().queryByRole('checkbox', { name: /允许替换/ })).not.toBeInTheDocument();
  });

  it.each([409, 412])('invalidates candidates on revision conflict %i and requires fresh state and explicit reselection', async status => {
    writeBinding = () => { throw failure(status); };
    await mount(); await ready(); fireEvent.click(bindButton());
    await waitFor(() => expect(bindingPanel().getByRole('alert')).toHaveTextContent(/已更新.*重新读取/));
    expect(bindButton()).toBeDisabled();
    expect(bindingPanel().queryByRole('radio')).not.toBeInTheDocument();
    fireEvent.click(bindButton());
    expect(calls('/bind')).toHaveLength(1);
    readState = () => ({ ...state(), revision: 'local-new' });
    fireEvent.click(bindingPanel().getByRole('button', { name: '重新读取绑定状态' }));
    await waitFor(() => expect(calls()).toHaveLength(2));
    fireEvent.click(groupButton());
    expect(bindButton()).toBeDisabled();
    expect(bindingPanel().queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByText(/fixture-secret/)).not.toBeInTheDocument();
  });

  it('does not retry a lost write response or claim it was not saved; requires a manual local-state read first', async () => {
    writeBinding = () => { throw failure(); };
    await mount(); await ready(); fireEvent.click(bindButton());
    await waitFor(() => expect(bindingPanel().getByRole('alert')).toHaveTextContent(/结果未知.*不会自动重试.*重新读取/));
    expect(bindButton()).toBeDisabled();
    expect(bindingPanel().getByRole('button', { name: '读取候选凭据元数据' })).toBeDisabled();
    fireEvent.click(bindButton());
    expect(calls('/bind')).toHaveLength(1);
    expect(calls()).toHaveLength(1);
    expect(screen.queryByText(/fixture-secret/)).not.toBeInTheDocument();
    readState = () => bound().view;
    fireEvent.click(bindingPanel().getByRole('button', { name: '重新读取绑定状态' }));
    await waitFor(() => expect(groupButton()).toBeEnabled());
    fireEvent.click(groupButton());
    expect(bindingPanel().getAllByText(/已启用/).length).toBeGreaterThan(0);
    expect(bindButton()).toBeDisabled();
    expect(calls('/bind')).toHaveLength(1);
  });

  it('cancels a candidate read and never lets its late response select or restore a credential', async () => {
    const pending = deferred<ReturnType<typeof candidates>>(); readCandidates = () => pending.promise;
    await mount(); await open(); fireEvent.click(groupButton());
    fireEvent.click(bindingPanel().getByRole('button', { name: '读取候选凭据元数据' }));
    await waitFor(() => expect(calls('/candidates')).toHaveLength(1));
    fireEvent.click(bindingPanel().getByRole('button', { name: '取消读取' }));
    expect(calls('/candidates')[0].signal?.aborted).toBe(true);
    fireEvent.click(groupButton('视频组'));
    await act(async () => { pending.resolve(candidates()); });
    expect(groupButton('视频组')).toHaveAttribute('aria-pressed', 'true');
    expect(bindingPanel().queryByRole('radio')).not.toBeInTheDocument();
    expect(calls('/bind')).toHaveLength(0);
  });

  it.each(['unmount', 'session', 'batched A→B→A'] as const)('ignores late write success after %s, including parent refreshes', async kind => {
    const pending = deferred<ReturnType<typeof bound>>(); writeBinding = () => pending.promise;
    const { unmount, onImported } = await mount(); await ready(); fireEvent.click(bindButton());
    await waitFor(() => expect(calls('/bind')).toHaveLength(1));
    if (kind === 'unmount') unmount();
    else act(() => {
      useAdminStore.setState({ token: 'fixture-admin-session-B' });
      if (kind === 'batched A→B→A') useAdminStore.setState({ token: 'fixture-admin-session-A' });
    });
    expect(calls('/bind')[0].signal?.aborted).toBe(true);
    await act(async () => { pending.resolve(bound()); });
    expect(onImported).not.toHaveBeenCalled();
    expect(screen.queryByText(/绑定已保存/)).not.toBeInTheDocument();
    if (kind !== 'unmount') expect(screen.getByRole('button', { name: '配置调用绑定' })).toBeInTheDocument();
  });

  it('guards discarding a pending selection on group switch, reload and close, and warns on document unload', async () => {
    await mount(); await ready();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload); expect(unload.defaultPrevented).toBe(true);
    fireEvent.click(groupButton('视频组'));
    expect(screen.getByRole('dialog', { name: '放弃未提交的调用绑定？' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '继续编辑绑定' }));
    expect(keyRadio()).toBeChecked(); expect(confirmBox()).toBeChecked();
    fireEvent.click(bindingPanel().getByRole('button', { name: '重新读取绑定状态' }));
    expect(calls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '继续编辑绑定' }));
    fireEvent.click(bindingPanel().getByRole('button', { name: '收起调用绑定' }));
    fireEvent.click(screen.getByRole('button', { name: '放弃选择并继续' }));
    expect(screen.getByRole('button', { name: '配置调用绑定' })).toBeInTheDocument();
    await open(); fireEvent.click(groupButton());
    expect(bindingPanel().queryByRole('radio')).not.toBeInTheDocument();
    expect(bindButton()).toBeDisabled();
  });

  it('does not allow binding against an unsaved connection draft or discard that draft by opening', async () => {
    await mount();
    fireEvent.change(screen.getByLabelText('Sub2API Base URL'), { target: { value: 'https://other.invalid/prefix' } });
    expect(screen.getByRole('button', { name: '配置调用绑定' })).toBeDisabled();
    expect(screen.getByLabelText('Sub2API Base URL')).toHaveValue('https://other.invalid/prefix');
    expect(calls()).toHaveLength(0);
  });

  it('keeps a successful binding successful when refreshing provider editors fails', async () => {
    const refresh = vi.fn(async () => { throw new Error('fixture-secret refresh raw error'); });
    await mount(refresh); await ready(); fireEvent.click(bindButton());
    await waitFor(() => expect(bindingPanel().getByRole('alert')).toHaveTextContent(/绑定已保存.*列表刷新失败.*无需再次绑定/));
    expect(bindingPanel().getByRole('status')).toHaveTextContent(/绑定已保存/);
    expect(screen.queryByText(/fixture-secret/)).not.toBeInTheDocument();
    expect(calls('/bind')).toHaveLength(1);
  });
});

describe('invocation defensive interaction edges', () => {
  it('rejects masked, expired and disabled metadata even if a contradictory server marks it available', async () => {
    readCandidates = () => ({ revision: 'local-1', groupId: 17, candidates: [candidate(),
      candidate(201, { available: true, reason: 'masked' }),
      candidate(202, { available: true, expiresAt: '2020-01-01T00:00:00.000Z' }),
      candidate(203, { available: true, status: 'disabled' }),
    ] });
    await mount(); await open(); await loadCandidates();
    expect(keyRadio(201)).toBeDisabled();
    expect(keyRadio(202)).toBeDisabled();
    expect(keyRadio(203)).toBeDisabled();
    expect(bindButton()).toBeDisabled();
  });

  it.each([{ groupId: 23 }, { revision: 'wrong-revision' }])('never adopts candidate metadata from a different snapshot: %j', async override => {
    readCandidates = () => ({ ...candidates(), ...override });
    await mount(); await open(); fireEvent.click(groupButton());
    fireEvent.click(bindingPanel().getByRole('button', { name: '读取候选凭据元数据' }));
    await waitFor(() => expect(bindingPanel().getByRole('alert')).toHaveTextContent(/重新读取绑定状态/));
    expect(bindingPanel().queryByRole('radio')).not.toBeInTheDocument();
    expect(bindButton()).toBeDisabled();
    expect(calls('/bind')).toHaveLength(0);
  });

  it('treats a malformed write receipt as unknown rather than a successful or safely retryable operation', async () => {
    writeBinding = () => ({ ...bound(), view: { ...bound().view, groups: [] }, key: 'fixture-secret' });
    const { onImported } = await mount(); await ready(); fireEvent.click(bindButton());
    await waitFor(() => expect(bindingPanel().getByRole('alert')).toHaveTextContent(/结果未知.*不会自动重试/));
    expect(bindButton()).toBeDisabled();
    expect(onImported).not.toHaveBeenCalled();
    expect(calls('/bind')).toHaveLength(1);
    expect(screen.queryByText(/fixture-secret/)).not.toBeInTheDocument();
  });

  it('revokes an already-started provider refresh when the session makes a batched A→B→A transition', async () => {
    const refresh = deferred<void>();
    const owners: (() => boolean)[] = [];
    const onImported = vi.fn(async (_result, current: () => boolean) => { owners.push(current); await refresh.promise; });
    await mount(onImported); await ready(); fireEvent.click(bindButton());
    await waitFor(() => expect(owners).toHaveLength(2));
    expect(owners.every(current => current())).toBe(true);
    act(() => {
      useAdminStore.setState({ token: 'fixture-admin-session-B' });
      useAdminStore.setState({ token: 'fixture-admin-session-A' });
    });
    expect(owners.every(current => !current())).toBe(true);
    await act(async () => { refresh.resolve(); });
    expect(screen.queryByText(/绑定已保存/)).not.toBeInTheDocument();
  });

  it('does not enable binding for a group containing only incompatible destinations', async () => {
    readState = () => ({ revision: 'local-1', groups: [{ ...state().groups[0], providers: [provider('edited-only', 'openai-images', false, false)] }] });
    await mount(); await open(); await loadCandidates();
    fireEvent.click(keyRadio()); fireEvent.click(confirmBox());
    expect(bindButton()).toBeDisabled();
    expect(calls('/bind')).toHaveLength(0);
  });

  it('clears authorization on an accepted group switch and lists only the newly selected group', async () => {
    await mount(); await ready();
    fireEvent.click(groupButton('视频组'));
    fireEvent.click(screen.getByRole('button', { name: '放弃选择并继续' }));
    expect(groupButton('视频组')).toHaveAttribute('aria-pressed', 'true');
    expect(bindingPanel().queryByRole('radio')).not.toBeInTheDocument();
    expect(confirmBox()).not.toBeChecked();
    expect(bindButton()).toBeDisabled();
    fireEvent.click(bindingPanel().getByRole('button', { name: '读取候选凭据元数据' }));
    await waitFor(() => expect(keyRadio()).toBeEnabled());
    expect(JSON.parse(calls('/candidates')[1].data)).toEqual({ revision: 'local-1', groupId: 23 });
    expect(keyRadio()).not.toBeChecked();
  });
});

describe('invocation rapid edits and reads', () => {
  it('preserves replacement authorization behind a discard guard even before React flushes the edit', async () => {
    readState = () => state(true);
    await mount(); await open(); fireEvent.click(groupButton());
    const replace = bindingPanel().getByRole('checkbox', { name: /允许替换/ });
    const otherGroup = groupButton('视频组');
    act(() => { replace.click(); otherGroup.click(); });
    expect(screen.getByRole('dialog', { name: '放弃未提交的调用绑定？' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '继续编辑绑定' }));
    expect(groupButton()).toHaveAttribute('aria-pressed', 'true');
    expect(bindingPanel().getByRole('checkbox', { name: /允许替换/ })).toBeChecked();
  });

  it('does not reuse confirmation when replacement authorization changes in the same event-loop turn as submit', async () => {
    readState = () => state(true);
    await mount(); await ready();
    const replace = bindingPanel().getByRole('checkbox', { name: /允许替换/ });
    const submit = bindButton();
    act(() => { replace.click(); submit.click(); });
    await act(async () => {});
    expect(calls('/bind')).toHaveLength(0);
    expect(confirmBox()).not.toBeChecked();
    expect(bindButton()).toBeDisabled();
  });

  it('deduplicates rapid candidate reads without automatically selecting a returned key', async () => {
    const pending = deferred<ReturnType<typeof candidates>>(); readCandidates = () => pending.promise;
    await mount(); await open(); fireEvent.click(groupButton());
    const read = bindingPanel().getByRole('button', { name: '读取候选凭据元数据' });
    act(() => { read.click(); read.click(); });
    await waitFor(() => expect(calls('/candidates')).toHaveLength(1));
    await act(async () => { pending.resolve(candidates()); });
    expect(keyRadio()).not.toBeChecked();
    expect(bindButton()).toBeDisabled();
  });

  it('rechecks expiry at submission even if metadata was eligible when it was selected', async () => {
    const now = Date.now();
    readCandidates = () => ({ ...candidates(), candidates: [candidate(101, { expiresAt: new Date(now + 60000).toISOString() })] });
    await mount(); await ready();
    vi.spyOn(Date, 'now').mockReturnValue(now + 120000);
    fireEvent.click(bindButton()); await act(async () => {});
    expect(calls('/bind')).toHaveLength(0);
  });
});

describe('invocation all-or-nothing group compatibility', () => {
  it.each([false, true])('blocks a mixed compatible/incompatible group even after explicit confirmation (replaceExisting=%s)', async replaceExisting => {
    readState = () => {
      const snapshot = state(replaceExisting);
      snapshot.groups[0].providers.push(provider('edited-destination', 'openai-images', replaceExisting, false));
      return snapshot;
    };
    await mount(); await open(); await loadCandidates();
    fireEvent.click(keyRadio());
    if (replaceExisting) fireEvent.click(bindingPanel().getByRole('checkbox', { name: /允许替换/ }));
    fireEvent.click(confirmBox());
    expect(confirmBox()).toBeChecked();
    expect(bindButton()).toBeDisabled();
    fireEvent.click(bindButton()); await act(async () => {});
    expect(calls('/bind')).toHaveLength(0);
    expect(bindingPanel().getByRole('alert')).toHaveTextContent(/整组无法绑定.*修复.*地址.*协议.*模型.*移除.*重新导入/);
    expect(bindingPanel().getByRole('alert')).toHaveTextContent(/仅重新读取不会修复/);
    expect(screen.getByRole('region', { name: 'Sub2API 调用绑定' })).not.toHaveTextContent('跳过');
  });

  it('does not consider an empty imported group compatible through a vacuous every check', async () => {
    readState = () => ({ revision: 'local-1', groups: [{ ...state().groups[0], providers: [] }] });
    await mount(); await open(); await loadCandidates();
    fireEvent.click(keyRadio()); fireEvent.click(confirmBox());
    expect(bindButton()).toBeDisabled();
    fireEvent.click(bindButton()); await act(async () => {});
    expect(calls('/bind')).toHaveLength(0);
    expect(bindingPanel().getByRole('alert')).toHaveTextContent(/没有已导入.*无法绑定.*先.*导入/);
  });
});
