import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AxiosError, type AxiosAdapter } from 'axios';
import toast from 'react-hot-toast';
import { AdminDashboard } from '../src/pages/AdminDashboard';
import { api, getAdminLanguageModel, getAdminLanguageProviders, getAdminProviders, getSiteConfig,
  getSub2ApiSyncConfig, importSub2ApiModel, syncSub2ApiModels } from '../src/api';
import { useAdminStore } from '../src/store';

vi.mock('../src/api', async importOriginal => ({
  ...await importOriginal<typeof import('../src/api')>(),
  getAdminProviders: vi.fn(), getSiteConfig: vi.fn(), getAdminLanguageModel: vi.fn(), getAdminLanguageProviders: vi.fn(),
  getSub2ApiSyncConfig: vi.fn(), syncSub2ApiModels: vi.fn(), importSub2ApiModel: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const item = (id = 'binding-image', model = 'fixture-vision-image', suggestedGroup = 'image') => ({
  id, model, groupId: 17, groupName: '候选测试组', suggestedGroup,
  source: 'admin-group-candidates' as const, availability: 'unverified' as const,
});
function configuration(overrides: Record<string, unknown> = {}) {
  return { baseUrl: 'https://sub2api.invalid', adminKey: '', adminKeyConfigured: true, revision: 'rev-one',
    models: ['fixture-vision-image'], catalog: [item()], lastSyncedAt: '2026-09-06T00:00:00.000Z',
    warnings: [], catalogCurrent: true, ...overrides };
}
const syncResult = (overrides: Record<string, unknown> = {}) => ({ ...configuration(), success: true, activeGroupCount: 2, failedGroupCount: 0, ...overrides });
const importResult = (overrides: Record<string, unknown> = {}) => ({ success: true, group: 'image', model: 'fixture-vision-image',
  provider: 'fixture-provider', requiresApiKey: true, isActive: false, alreadyImported: false, ...overrides });
const syncButton = () => screen.getByRole('button', { name: /同步.*目录|同步中/ });
const keyField = () => screen.getByPlaceholderText(/管理 Key|已配置/);
const baseField = () => screen.getByPlaceholderText('https://api.example.com');
const candidate = (model = 'fixture-vision-image') => screen.getByRole('button', { name: new RegExp(model) });
const importButton = () => screen.getByRole('button', { name: /导入模型配置|保存中/ });
const initialAdapter = api.defaults.adapter;
let unexpectedRequest: ReturnType<typeof vi.fn<AxiosAdapter>>;

async function openEditor() {
  const view = render(<MemoryRouter initialEntries={['/admin?tab=providers']}><AdminDashboard embedded /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Sub2API' }));
  await waitFor(() => expect(baseField()).toHaveValue('https://sub2api.invalid'));
  return view;
}
function remoteError(status = 502) {
  return new AxiosError('fixture-only-admin-key upstream raw response', 'ERR_BAD_RESPONSE', undefined, undefined,
    { status, statusText: 'Failure', headers: {}, config: {} as never, data: { error: 'fixture-only-admin-key upstream raw response' } });
}

beforeEach(() => {
  vi.resetAllMocks();
  unexpectedRequest = vi.fn<AxiosAdapter>(async () => { throw new Error('Unexpected request: all Sub2API tests must stay offline'); });
  api.defaults.adapter = unexpectedRequest;
  vi.mocked(getAdminProviders).mockResolvedValue([]);
  vi.mocked(getSiteConfig).mockResolvedValue({});
  vi.mocked(getAdminLanguageModel).mockResolvedValue({ group: 'language', apiKey: '', apiKeyConfigured: false, model: '', models: [], baseUrl: '', apiProtocol: 'openai-messages', protocols: {} });
  vi.mocked(getAdminLanguageProviders).mockResolvedValue({ providers: [], defaultModel: '', models: [], labels: {} });
  vi.mocked(getSub2ApiSyncConfig).mockResolvedValue(configuration() as never);
  vi.mocked(syncSub2ApiModels).mockResolvedValue(syncResult({ revision: 'rev-two' }) as never);
  vi.mocked(importSub2ApiModel).mockResolvedValue(importResult() as never);
});
afterEach(() => {
  cleanup();
  expect(unexpectedRequest).not.toHaveBeenCalled();
  api.defaults.adapter = initialAdapter;
  vi.restoreAllMocks();
});

describe('Sub2API administrator candidate editor', () => {
  it('has just two main configuration inputs, labeled password input and a configured-only status', async () => {
    await openEditor();
    expect(screen.queryByText('用户 ID')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Sub2API Base URL')).toBe(baseField());
    expect(screen.getByLabelText('管理 Key')).toBe(keyField());
    expect(keyField()).toHaveAttribute('type', 'password');
    expect(keyField()).toHaveValue('');
    expect(screen.getByText(/管理 Key 已配置/)).toBeInTheDocument();
    expect(baseField().closest('section')?.querySelectorAll('input')).toHaveLength(2);
    expect(screen.getByText(/未绑定的分组先保存为未启用、无调用 Key.*集中选择已有账号凭据/)).toBeInTheDocument();
  });

  it('never backfills even an unexpected echoed administrator key from a response', async () => {
    vi.mocked(getSub2ApiSyncConfig).mockResolvedValue(configuration({ adminKey: 'fixture-echoed-secret' }) as never);
    await openEditor();
    expect(keyField()).toHaveValue('');
    expect(screen.queryByDisplayValue('fixture-echoed-secret')).not.toBeInTheDocument();
  });

  it('shows group provenance, unverified availability and the last sync without asserting callability', async () => {
    await openEditor();
    expect(candidate()).toHaveTextContent('候选测试组');
    expect(candidate()).toHaveTextContent('目录候选 / 调用能力未验证');
    expect(screen.getByText(/平台默认候选.*不是账号实测可用列表/)).toBeInTheDocument();
    expect(screen.getByText(/最近同步/)).toBeInTheDocument();
    expect(screen.getByText(/不验证调用、看图或生成能力/)).toBeInTheDocument();
    expect(screen.queryByText(/运行 Key/)).not.toBeInTheDocument();
    expect(importSub2ApiModel).not.toHaveBeenCalled();
  });

  it('uses the full successful sync response directly, including fixed warnings, without a second GET', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await openEditor();
    vi.mocked(getSub2ApiSyncConfig).mockRejectedValue(new Error('A second GET would fail'));
    vi.mocked(syncSub2ApiModels).mockResolvedValue(syncResult({ revision: 'rev-two', catalog: [item('new', 'fixture-new-model')],
      models: ['fixture-new-model'], failedGroupCount: 0, warnings: ['上游可能包含平台默认候选；调用能力未验证。'] }) as never);
    fireEvent.click(syncButton());
    await waitFor(() => expect(candidate('fixture-new-model')).toBeInTheDocument());
    expect(vi.mocked(syncSub2ApiModels).mock.calls[0][0]).toEqual({ baseUrl: 'https://sub2api.invalid', apiKey: '', revision: 'rev-one' });
    expect(getSub2ApiSyncConfig).toHaveBeenCalledTimes(1);
    expect(screen.getByText('上游可能包含平台默认候选；调用能力未验证。')).toBeInTheDocument();
    expect(screen.getByText(/2 个启用分组/)).toBeInTheDocument();
    expect(screen.queryByText(/1 个分组读取失败/)).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the directory on sync failure and never displays raw error details or logs the key', async () => {
    await openEditor();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    fireEvent.change(keyField(), { target: { value: 'fixture-only-admin-key' } });
    vi.mocked(syncSub2ApiModels).mockRejectedValue(remoteError());
    fireEvent.click(syncButton());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/同步失败.*保留/));
    expect(candidate()).toBeInTheDocument();
    expect(screen.queryByText(/fixture-only-admin-key/)).not.toBeInTheDocument();
    expect(JSON.stringify([warn.mock.calls, log.mock.calls, error.mock.calls, storage.mock.calls])).not.toContain('fixture-only-admin-key');
    expect(window.location.href).not.toContain('fixture-only-admin-key');
  });

  it.each(['https://other-sub2api.invalid', 'https://sub2api.invalid/new-prefix'])('requires a new key for a changed origin or installation prefix: %s', async nextBaseUrl => {
    await openEditor();
    fireEvent.click(candidate());
    fireEvent.change(keyField(), { target: { value: 'fixture-only-admin-key' } });
    fireEvent.change(baseField(), { target: { value: nextBaseUrl } });
    expect(keyField()).toHaveValue('');
    expect(screen.getByText(/Base URL 已更改.*重新输入管理 Key/)).toBeInTheDocument();
    expect(candidate()).toBeDisabled();
    expect(syncButton()).toBeDisabled();
    expect(screen.queryByRole('button', { name: '导入模型配置' })).not.toBeInTheDocument();
    fireEvent.change(keyField(), { target: { value: 'fixture-reentered-key' } });
    expect(syncButton()).toBeEnabled();
    expect(candidate()).toBeDisabled();
    vi.mocked(syncSub2ApiModels).mockResolvedValue(syncResult({ baseUrl: nextBaseUrl, revision: 'rev-new-host' }) as never);
    fireEvent.click(syncButton());
    await waitFor(() => expect(candidate()).toBeEnabled());
    expect(vi.mocked(syncSub2ApiModels).mock.calls[0][0]).toEqual({ baseUrl: nextBaseUrl, apiKey: 'fixture-reentered-key', revision: 'rev-one' });
    expect(keyField()).toHaveValue('');
    expect(importSub2ApiModel).not.toHaveBeenCalled();
  });

  it('blocks duplicate syncs and all conflicting controls while the request is pending', async () => {
    const pending = deferred<ReturnType<typeof syncResult>>();
    vi.mocked(syncSub2ApiModels).mockImplementation(() => pending.promise as never);
    await openEditor();
    fireEvent.click(candidate());
    const button = syncButton();
    act(() => { button.click(); button.click(); });
    expect(syncSub2ApiModels).toHaveBeenCalledTimes(1);
    expect(baseField()).toBeDisabled();
    expect(keyField()).toBeDisabled();
    expect(candidate()).toBeDisabled();
    for (const control of screen.getAllByRole('combobox')) expect(control).toBeDisabled();
    for (const control of screen.getAllByRole('checkbox')) expect(control).toBeDisabled();
    expect(importButton()).toBeDisabled();
    await act(async () => { pending.resolve(syncResult({ revision: 'rev-two' })); });
  });

  it.each([
    { revision: 'rev-two' },
    { catalog: [item('binding-image', 'fixture-replaced-model')] },
  ])('clears the previous selection when a revision or catalog is replaced: %j', async update => {
    await openEditor();
    fireEvent.click(candidate());
    expect(importButton()).toBeEnabled();
    vi.mocked(syncSub2ApiModels).mockResolvedValue(syncResult(update) as never);
    fireEvent.click(syncButton());
    await waitFor(() => expect(syncButton()).toBeEnabled());
    expect(screen.queryByRole('button', { name: '导入模型配置' })).not.toBeInTheDocument();
    expect(screen.getByText(/请选择一个模型候选/)).toBeInTheDocument();
  });

  it('will not import a server-marked stale catalog', async () => {
    vi.mocked(getSub2ApiSyncConfig).mockResolvedValue(configuration({ catalogCurrent: false }) as never);
    await openEditor();
    expect(candidate()).toBeDisabled();
    expect(screen.getByText(/目录已失效.*重新同步/)).toBeInTheDocument();
    fireEvent.click(candidate());
    expect(importSub2ApiModel).not.toHaveBeenCalled();
  });

  it('imports one disabled keyless draft with revision, preserving explicit capability flags only', async () => {
    const pending = deferred<ReturnType<typeof importResult>>();
    vi.mocked(importSub2ApiModel).mockImplementation(() => pending.promise as never);
    await openEditor();
    fireEvent.click(candidate());
    expect(screen.getByRole('checkbox', { name: /图生图/ })).not.toBeChecked();
    const button = importButton();
    act(() => { button.click(); button.click(); });
    expect(importSub2ApiModel).toHaveBeenCalledTimes(1);
    expect(vi.mocked(importSub2ApiModel).mock.calls[0][0]).toEqual({ bindingId: 'binding-image', revision: 'rev-one', group: 'image', apiProtocol: 'openai-images',
      textToImage: false, imageToImage: false, strength: false, textToVideo: false, imageToVideo: false, keyframes: false });
    expect(syncButton()).toBeDisabled();
    expect(baseField()).toBeDisabled();
    expect(keyField()).toBeDisabled();
    expect(candidate()).toBeDisabled();
    await act(async () => { pending.resolve(importResult()); });
    expect(screen.getByRole('status')).toHaveTextContent(/已保存为未启用配置/);
    expect(screen.getByRole('status')).toHaveTextContent(/调用 Key/);
  });

  it('never enables image understanding from a multimodal classification or vision-looking name', async () => {
    vi.mocked(getSub2ApiSyncConfig).mockResolvedValue(configuration({ catalog: [item('language-binding', 'fixture-vision-image', 'multimodal')] }) as never);
    await openEditor();
    fireEvent.click(candidate());
    fireEvent.click(importButton());
    await waitFor(() => expect(importSub2ApiModel).toHaveBeenCalledTimes(1));
    expect(vi.mocked(importSub2ApiModel).mock.calls[0][0]).toMatchObject({ group: 'language', revision: 'rev-one',
      imageToImage: false, imageToVideo: false, textToImage: false });
    expect(vi.mocked(importSub2ApiModel).mock.calls[0][0]).not.toHaveProperty('multimodal');
  });

  it('does not carry an explicitly selected image capability across models', async () => {
    vi.mocked(getSub2ApiSyncConfig).mockResolvedValue(configuration({ catalog: [item(), item('second', 'fixture-second-image')] }) as never);
    await openEditor();
    fireEvent.click(candidate());
    fireEvent.click(screen.getByRole('checkbox', { name: /图生图/ }));
    expect(screen.getByRole('checkbox', { name: /图生图/ })).toBeChecked();
    fireEvent.click(candidate('fixture-second-image'));
    expect(screen.getByRole('checkbox', { name: /图生图/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /强度参数/ })).toBeDisabled();
  });

  it('invalidates old selections on revision conflicts but retains the directory for reference', async () => {
    await openEditor();
    fireEvent.click(candidate());
    vi.mocked(importSub2ApiModel).mockRejectedValue(remoteError(409));
    fireEvent.click(importButton());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/配置已更新.*重新读取/));
    expect(candidate()).toBeDisabled();
    expect(screen.queryByRole('button', { name: '导入模型配置' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /重新读取配置/ })).toBeEnabled();
  });

  it('reports already-imported entries as unchanged, never overwrites or claims they were disabled again', async () => {
    vi.mocked(importSub2ApiModel).mockResolvedValue(importResult({ alreadyImported: true, requiresApiKey: false, isActive: true }) as never);
    await openEditor();
    fireEvent.click(candidate());
    fireEvent.click(importButton());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/已有供应商配置未被覆盖/));
    expect(screen.getByRole('status')).not.toHaveTextContent('已保存为未启用配置');
    expect(importSub2ApiModel).toHaveBeenCalledTimes(1);
  });

  it('reflects a newly imported backend-bound provider as active without claiming a capability test or requesting per-model keys', async () => {
    vi.mocked(importSub2ApiModel).mockResolvedValue(importResult({ alreadyImported: false, requiresApiKey: false, isActive: true }) as never);
    await openEditor();
    fireEvent.click(candidate());
    expect(importButton()).toHaveTextContent('导入模型配置');
    fireEvent.click(importButton());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已保存为启用配置'));
    expect(screen.getByRole('status')).toHaveTextContent('调用能力未验证');
    expect(screen.getByRole('status')).not.toHaveTextContent('尚无调用 Key');
    expect(screen.getByRole('status')).not.toHaveTextContent('填写调用 Key');
  });
  it('does not turn a successful import into failure when refreshing local provider editors fails', async () => {
    await openEditor();
    vi.mocked(getAdminProviders).mockRejectedValue(new Error('fixture-only-admin-key refresh details'));
    fireEvent.click(candidate());
    fireEvent.click(importButton());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/已保存为未启用配置/));
    expect(screen.getByRole('alert')).toHaveTextContent(/供应商列表刷新失败/);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByText(/fixture-only-admin-key/)).not.toBeInTheDocument();
  });

  it.each(['sync', 'import'] as const)('ignores a late %s response after leaving the Sub2API page', async kind => {
    const pending = deferred<never>();
    if (kind === 'sync') vi.mocked(syncSub2ApiModels).mockImplementation(() => pending.promise);
    else vi.mocked(importSub2ApiModel).mockImplementation(() => pending.promise);
    await openEditor();
    if (kind === 'import') fireEvent.click(candidate());
    fireEvent.click(kind === 'sync' ? syncButton() : importButton());
    fireEvent.click(screen.getByRole('button', { name: '语言模型' }));
    const counts = [vi.mocked(getSub2ApiSyncConfig).mock.calls.length, vi.mocked(getAdminProviders).mock.calls.length];
    await act(async () => { pending.resolve((kind === 'sync' ? syncResult() : importResult()) as never); });
    expect([vi.mocked(getSub2ApiSyncConfig).mock.calls.length, vi.mocked(getAdminProviders).mock.calls.length]).toEqual(counts);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('does not let a prior page sync replace the new page catalog', async () => {
    const pending = deferred<ReturnType<typeof syncResult>>();
    vi.mocked(syncSub2ApiModels).mockImplementation(() => pending.promise as never);
    await openEditor();
    fireEvent.click(syncButton());
    fireEvent.click(screen.getByRole('button', { name: '语言模型' }));
    vi.mocked(getSub2ApiSyncConfig).mockResolvedValue(configuration({ catalog: [item('new-page', 'fixture-new-page')], revision: 'new-page' }) as never);
    fireEvent.click(screen.getByRole('button', { name: 'Sub2API' }));
    await waitFor(() => expect(candidate('fixture-new-page')).toBeInTheDocument());
    await act(async () => { pending.resolve(syncResult({ catalog: [item('late', 'fixture-late-response')] })); });
    expect(candidate('fixture-new-page')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /fixture-late-response/ })).not.toBeInTheDocument();
  });

  it('scopes requests to the administrator session, rejecting a late previous-account result', async () => {
    const previous = useAdminStore.getState().token;
    const pending = deferred<ReturnType<typeof syncResult>>();
    vi.mocked(syncSub2ApiModels).mockImplementation(() => pending.promise as never);
    try {
      act(() => useAdminStore.setState({ token: 'fixture-admin-session-one' }));
      await openEditor();
      fireEvent.click(syncButton());
      vi.mocked(getSub2ApiSyncConfig).mockResolvedValue(configuration({ catalog: [item('account-two', 'fixture-account-two')], revision: 'account-two' }) as never);
      act(() => useAdminStore.setState({ token: 'fixture-admin-session-two' }));
      await waitFor(() => expect(candidate('fixture-account-two')).toBeInTheDocument());
      await act(async () => { pending.resolve(syncResult({ catalog: [item('account-one', 'fixture-account-one-late')] })); });
      expect(screen.queryByRole('button', { name: /fixture-account-one-late/ })).not.toBeInTheDocument();
      expect(candidate('fixture-account-two')).toBeInTheDocument();
    } finally { cleanup(); act(() => useAdminStore.setState({ token: previous })); }
  });

  it('waits for a revision before enabling edits, and retries a failed initial read without leaving the editor', async () => {
    const pending = deferred<never>();
    vi.mocked(getSub2ApiSyncConfig).mockImplementationOnce(() => pending.promise);
    render(<MemoryRouter initialEntries={['/admin?tab=providers']}><AdminDashboard embedded /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Sub2API' }));
    expect(baseField()).toBeDisabled();
    expect(keyField()).toBeDisabled();
    expect(syncButton()).toBeDisabled();
    await act(async () => { pending.reject(remoteError()); });
    expect(screen.getByRole('alert')).toHaveTextContent(/读取配置失败/);
    expect(syncButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '重新读取配置' }));
    await waitFor(() => expect(candidate()).toBeEnabled());
    expect(getSub2ApiSyncConfig).toHaveBeenCalledTimes(2);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('aborts view-owned read/sync/import signals and ignores rejected requests after unmount', async () => {
    for (const operation of ['read', 'sync', 'import'] as const) {
      const pending = deferred<never>();
      const method = operation === 'read' ? getSub2ApiSyncConfig : operation === 'sync' ? syncSub2ApiModels : importSub2ApiModel;
      vi.mocked(method).mockImplementationOnce(() => pending.promise);
      const view = render(<MemoryRouter initialEntries={['/admin?tab=providers']}><AdminDashboard embedded /></MemoryRouter>);
      fireEvent.click(await screen.findByRole('button', { name: 'Sub2API' }));
      if (operation !== 'read') {
        await waitFor(() => expect(candidate()).toBeEnabled());
        if (operation === 'import') fireEvent.click(candidate());
        fireEvent.click(operation === 'sync' ? syncButton() : importButton());
      }
      const call = vi.mocked(method).mock.calls.at(-1)!;
      const signal = call[operation === 'read' ? 0 : 1] as AbortSignal;
      expect(signal).toBeInstanceOf(AbortSignal);
      view.unmount();
      expect(signal.aborted).toBe(true);
      await act(async () => { pending.reject(remoteError()); });
      expect(toast.error).not.toHaveBeenCalled();
    }
  });

  it('keeps a successful import distinct from a later local refresh and ignores that refresh after tab navigation', async () => {
    const refresh = deferred<never>();
    await openEditor();
    vi.mocked(getAdminProviders).mockImplementationOnce(() => refresh.promise);
    fireEvent.click(candidate());
    fireEvent.click(importButton());
    await waitFor(() => expect(getAdminProviders).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('status')).toHaveTextContent('已保存为未启用配置');
    fireEvent.click(screen.getByRole('button', { name: '绘图模型' }));
    await act(async () => { refresh.resolve([{
      provider: 'fixture-late-provider', displayName: '迟到的供应商不应出现', kind: 'custom', apiKey: '', isActive: false,
      baseUrl: 'https://sub2api.invalid', apiProtocol: 'openai-images', models: ['fixture-late-image'],
      capabilities: { 'fixture-late-image': { textToImage: true, imageToImage: false, strength: false } },
    }] as never); });
    expect(screen.queryByDisplayValue('迟到的供应商不应出现')).not.toBeInTheDocument();
    expect(screen.queryByText('fixture-late-image')).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('replaces successful empty catalogs instead of silently retaining old selectable candidates', async () => {
    await openEditor();
    fireEvent.click(candidate());
    vi.mocked(syncSub2ApiModels).mockResolvedValue(syncResult({ models: [], catalog: [], revision: 'rev-empty' }) as never);
    fireEvent.click(syncButton());
    await waitFor(() => expect(screen.getByText(/暂无目录候选/)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /fixture-vision-image/ })).not.toBeInTheDocument();
    expect(getSub2ApiSyncConfig).toHaveBeenCalledTimes(1);
  });

  it('does not publish a partial snapshot even from an incompatible success response', async () => {
    await openEditor();
    fireEvent.click(candidate());
    vi.mocked(syncSub2ApiModels).mockResolvedValue(syncResult({ catalog: [item('partial', 'fixture-partial-snapshot')], failedGroupCount: 1 }) as never);
    fireEvent.click(syncButton());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/保留已有目录/));
    expect(candidate()).toBeDisabled();
    expect(screen.queryByRole('button', { name: /fixture-partial-snapshot/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新读取配置' })).toBeEnabled();
  });

  it('supports keyboard protocol selection and drops capability assertions when the protocol changes', async () => {
    // jsdom lacks a layout/scrolling engine; keep the real shared Radix control and only shim scrolling.
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    if (!original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
    try {
      await openEditor();
      fireEvent.click(candidate());
      fireEvent.click(screen.getByRole('checkbox', { name: /图生图/ }));
      fireEvent.click(screen.getByRole('checkbox', { name: /强度参数/ }));
      const protocol = screen.getByRole('combobox', { name: '调用协议' });
      fireEvent.keyDown(protocol, { key: 'ArrowDown' });
      const option = await screen.findByRole('option', { name: 'OpenAI Chat 图像' });
      act(() => option.focus());
      fireEvent.keyDown(option, { key: 'Enter' });
      await waitFor(() => expect(protocol).toHaveTextContent('OpenAI Chat 图像'));
      expect(screen.getByRole('checkbox', { name: /图生图/ })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: /强度参数/ })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: /强度参数/ })).toBeDisabled();
      fireEvent.click(importButton());
      await waitFor(() => expect(importSub2ApiModel).toHaveBeenCalledTimes(1));
      expect(vi.mocked(importSub2ApiModel).mock.calls[0][0]).toMatchObject({ apiProtocol: 'openai-chat', imageToImage: false, strength: false });
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('requires explicit video capabilities and clears dependent flags on opt-out', async () => {
    vi.mocked(getSub2ApiSyncConfig).mockResolvedValue(configuration({ catalog: [item('video', 'fixture-vision-video', 'video')] }) as never);
    await openEditor();
    fireEvent.click(candidate('fixture-vision-video'));
    expect(screen.getByRole('checkbox', { name: /文生视频/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /图生视频/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /关键帧/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /图生视频/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /关键帧/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /图生视频/ }));
    expect(screen.getByRole('checkbox', { name: /关键帧/ })).not.toBeChecked();
    fireEvent.click(importButton());
    await waitFor(() => expect(importSub2ApiModel).toHaveBeenCalledTimes(1));
    expect(vi.mocked(importSub2ApiModel).mock.calls[0][0]).toMatchObject({ group: 'video', textToVideo: false, imageToVideo: false, keyframes: false });
  });

  it('shows never-synced empty state without calling a nonexistent previous directory stale', async () => {
    vi.mocked(getSub2ApiSyncConfig).mockResolvedValue(configuration({ models: [], catalog: [], lastSyncedAt: null, catalogCurrent: false, adminKeyConfigured: false }) as never);
    await openEditor();
    expect(screen.queryByText(/目录已失效/)).not.toBeInTheDocument();
    expect(screen.getByText(/尚未同步目录/)).toBeInTheDocument();
    expect(syncButton()).toBeDisabled();
    expect(syncSub2ApiModels).not.toHaveBeenCalled();
  });
});
