import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdatesStatus, UpdateOperation } from '../src/api/updates';

const api = vi.hoisted(() => ({ status: vi.fn(), check: vi.fn(), start: vi.fn() }));
vi.mock('../src/api/updates', () => ({ getUpdatesStatus: api.status, checkUpdates: api.check, startUpdate: api.start }));
import { UpdatesTab, VersionBadge, compareReleaseVersions, safeGitHubReleaseUrl, useUpdatesStatus } from '../src/components/admin/UpdatesTab';
import { VersionUpdateModal } from '../src/components/admin/VersionUpdateModal';
import { useAdminStore } from '../src/store';

function status(): UpdatesStatus {
  return {
    current: { version: '1.1.0', revision: 'a'.repeat(40), builtAt: '2026-10-26T10:00:00Z', schemaFingerprint: 'b'.repeat(64), dataEpoch: 'postgres-v1', buildType: 'release' },
    repository: { name: 'lc020425-lang/ai-drawing-platform', url: 'https://github.com/lc020425-lang/ai-drawing-platform' },
    catalog: { state: 'ready', checkedAt: '2026-10-26T11:00:00Z', cached: false, stale: false,
      latest: { version: '1.2.0', tag: 'v1.2.0', name: '图绘 1.2.0', notes: '修复生成任务与界面交互。', publishedAt: '2026-10-26T10:30:00Z',
        url: 'https://github.com/lc020425-lang/ai-drawing-platform/releases/tag/v1.2.0', compatible: true,
        manifest: { format: 1, version: '1.2.0', revision: 'c'.repeat(40), builtAt: '2026-10-26T10:30:00Z', schemaFingerprint: 'b'.repeat(64), dataEpoch: 'postgres-v1', image: `ghcr.io/lc020425-lang/ai-drawing-platform@sha256:${'d'.repeat(64)}` } }, releases: [] },
    updater: { available: true, rollback: { available: true, version: '1.0.1' }, previous: { version: '1.0.1', revision: 'e'.repeat(40), builtAt: null, schemaFingerprint: 'b'.repeat(64), dataEpoch: 'postgres-v1' }, recoveryRequired: false },
  };
}

function operation(active = true): UpdateOperation {
  return { id: 'operation-1', kind: 'upgrade', version: '1.2.0', phase: active ? 'switching' : 'succeeded', active,
    startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), logs: [{ at: '2026-10-26T11:00:00Z', phase: 'backup', message: '数据库备份完成' }] };
}

function Harness({ active = true }: { active?: boolean }) {
  const controller = useUpdatesStatus(active);
  return <div className="admin-redesign"><VersionBadge controller={controller} onOpen={() => {}} /><UpdatesTab controller={controller} active={active} /></div>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (value: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function beginUpgrade() {
  fireEvent.click(await screen.findByRole('button', { name: '更新到 v1.2.0' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('确认目标版本'), { target: { value: '1.2.0' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '确认更新' }));
}

describe('admin version management', () => {
  beforeEach(() => {
    sessionStorage.clear();
    useAdminStore.setState({ token: 'admin-a', username: 'admin' });
    api.status.mockReset().mockResolvedValue(status());
    api.check.mockReset().mockResolvedValue(status());
    api.start.mockReset().mockResolvedValue({ operation: operation() });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); sessionStorage.clear(); });

  it('shares current build status with the sidebar badge and does not report unchecked GitHub state as current', async () => {
    const unchecked = status();
    unchecked.catalog = { ...unchecked.catalog, state: 'unchecked', checkedAt: null, latest: null };
    api.status.mockResolvedValue(unchecked);
    render(<Harness />);
    await screen.findByText('aaaaaaaaaaaa');
    expect(api.status).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '查看版本管理' })).toHaveTextContent('v1.1.0');
    expect(screen.queryByText('已是最新版本')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '更新到 最新版本' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
    await screen.findByText('图绘 1.2.0');
    expect(api.check).toHaveBeenCalledTimes(1);
  });

  it('polls a background catalogue refresh until the initial unchecked result becomes ready', async () => {
    vi.useFakeTimers();
    const unchecked = status();
    unchecked.catalog = { ...unchecked.catalog, state: 'unchecked', latest: null, checkedAt: null };
    api.status.mockResolvedValueOnce(unchecked).mockResolvedValueOnce(status());
    render(<Harness active={false} />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: '查看版本管理' })).toHaveTextContent('尚未检查更新');
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(api.status).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: '查看版本管理' })).toHaveTextContent('有新版本可用');
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(api.status).toHaveBeenCalledTimes(2);
  });

  it('stops catalogue polling after a refresh error until the administrator explicitly checks again', async () => {
    vi.useFakeTimers();
    const stale = status();
    stale.catalog.stale = true;
    const failed = status();
    failed.catalog = { ...failed.catalog, state: 'error', stale: true, error: 'GitHub 暂不可用' };
    api.status.mockResolvedValueOnce(stale).mockResolvedValueOnce(failed);
    render(<Harness />);
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(api.status).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: '更新到 v1.2.0' })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(api.status).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
    await act(async () => {});
    expect(api.check).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '更新到 v1.2.0' })).toBeEnabled();
  });

  it('keeps stale GitHub results visible but refuses updates when the check failed', async () => {
    const stale = status();
    stale.catalog = { ...stale.catalog, state: 'error', stale: true, error: 'GitHub 仓库认证失败' };
    api.check.mockResolvedValue(stale);
    render(<Harness />);
    await screen.findByText('图绘 1.2.0');
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '更新到 v1.2.0' })).toBeDisabled());
    expect(screen.getAllByText('GitHub 仓库认证失败').length).toBeGreaterThan(0);
    expect(screen.queryByText('已是最新版本')).not.toBeInTheDocument();
  });

  it('shows the actual updater installation reason and does not offer an executable update', async () => {
    const disconnected = status();
    disconnected.updater.available = false;
    disconnected.updater.reason = '尚未安装主机更新服务';
    api.status.mockResolvedValue(disconnected);
    render(<Harness />);
    await screen.findByText('图绘 1.2.0');
    expect(screen.getAllByText('尚未安装主机更新服务').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '更新到 v1.2.0' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '回退版本' })).toBeDisabled();
  });

  it.each([
    ['UPDATER_EDITION_GUARD_REQUIRED', '当前宿主更新服务不支持个人版权限保护，请先在服务器升级独立更新服务'],
    ['PERSONAL_EDITION_UNSUPPORTED', '目标版本不支持个人版，已阻止更新或回退'],
    ['APP_EDITION_MISMATCH', '应用与 Worker 的运行模式不一致，请先修正部署配置'],
    ['INVALID_APP_EDITION', '部署运行模式无效，请检查个人版或团队版配置'],
  ])('explains the deployment mode guard %s and prevents execution', async (code, message) => {
    const blocked = status();
    blocked.updater.available = false;
    blocked.updater.reason = code;
    blocked.updater.rollback.available = false;
    api.status.mockResolvedValue(blocked);
    render(<Harness />);
    expect(await screen.findAllByText(message)).toHaveLength(2);
    expect(screen.getByRole('button', { name: '更新到 v1.2.0' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '回退版本' })).toBeDisabled();
    expect(api.start).not.toHaveBeenCalled();
  });

  it('blocks schema-incompatible releases and missing manifests', async () => {
    const incompatible = status();
    incompatible.catalog.latest!.compatible = false;
    incompatible.catalog.latest!.reason = '数据库迁移结构不同，需要手动升级';
    delete incompatible.catalog.latest!.manifest;
    api.status.mockResolvedValue(incompatible);
    render(<Harness />);
    await screen.findByText('数据库迁移结构不同，需要手动升级');
    expect(screen.getByRole('button', { name: '更新到 v1.2.0' })).toBeDisabled();
  });

  it('explains machine-only rollback errors in plain Chinese', async () => {
    const previous = status();
    previous.updater.rollback = { available: false, reason: 'NO_PREVIOUS_RELEASE' };
    previous.updater.operation = { ...operation(false), phase: 'failed', errorCode: 'BACKUP_FAILED' };
    api.status.mockResolvedValue(previous);
    render(<Harness />);
    await screen.findByText('还没有更新服务记录的可回退版本');
    expect(screen.getByText('执行结果：数据库备份未完成，已停止版本切换')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '回退版本' })).toBeDisabled();
  });

  it('requires the exact version and submits the observed current version with the operation', async () => {
    const next = status();
    next.updater.operation = operation();
    api.status.mockResolvedValueOnce(status()).mockResolvedValue(next);
    render(<Harness />);
    const trigger = await screen.findByRole('button', { name: '更新到 v1.2.0' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: '确认更新' })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('确认目标版本'), { target: { value: 'v1.2.0' } });
    expect(within(dialog).getByRole('button', { name: '确认更新' })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('确认目标版本'), { target: { value: '1.2.0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认更新' }));
    await waitFor(() => expect(api.start).toHaveBeenCalledWith('upgrade', '1.2.0', '1.1.0'));
    await screen.findByText('切换应用与 Worker');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '更新到 v1.2.0' })).toBeDisabled();
  });

  it('only offers the journal-provided rollback version and confirms its data boundary', async () => {
    render(<Harness />);
    await screen.findByText('图绘 1.2.0');
    const selector = screen.getByRole('combobox', { name: '回退目标版本' });
    expect(selector).toHaveValue('1.0.1');
    expect(within(selector).getAllByRole('option').map(option => option.getAttribute('value'))).toEqual(['', '1.0.1']);
    fireEvent.click(screen.getByRole('button', { name: '回退版本' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/回退只切换程序版本/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('确认目标版本'), { target: { value: '1.0.1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认回退' }));
    await waitFor(() => expect(api.start).toHaveBeenCalledWith('rollback', '1.0.1', '1.1.0'));
  });

  it('escapes release notes and execution logs and omits a foreign release URL', async () => {
    const hostile = status();
    hostile.catalog.latest!.url = 'https://evil.example/release';
    hostile.catalog.latest!.notes = '<img src=x onerror=alert(1)> release text';
    hostile.updater.operation = { ...operation(false), logs: [{ at: '2026-10-26T11:00:00Z', phase: 'backup', message: '<script>alert(1)</script>' }] };
    api.status.mockResolvedValue(hostile);
    const view = render(<Harness />);
    await screen.findByText('<img src=x onerror=alert(1)> release text');
    expect(screen.getByText('<script>alert(1)</script>')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '查看发布' })).not.toBeInTheDocument();
    expect(view.container.querySelector('script, img')).toBeNull();
  });

  it('reconciles a timed-out POST with the host journal rather than reporting the update failed', async () => {
    const active = status();
    active.updater.operation = operation();
    api.status.mockResolvedValueOnce(status()).mockResolvedValue(active);
    api.start.mockRejectedValue(new Error('连接中断'));
    render(<Harness />);
    await beginUpgrade();
    await screen.findByText('切换应用与 Worker');
    expect(api.status).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('操作未完成')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('tuhui-update-pending')).toBe('1');
    expect(screen.getByRole('button', { name: '回退版本' })).toBeDisabled();
  });

  it('preserves a definitive mutation rejection after the following status request succeeds', async () => {
    api.start.mockRejectedValue(Object.assign(new Error('当前版本已改变，请重新确认'), { response: { status: 409 } }));
    render(<Harness />);
    await beginUpgrade();
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('alert')).toHaveTextContent('当前版本已改变，请重新确认');
    expect(sessionStorage.getItem('tuhui-update-pending')).toBeNull();
    expect(screen.getByRole('button', { name: '更新到 v1.2.0' })).toBeEnabled();
  });

  it('does not claim continuing progress when the connected journal has no record of a lost POST', async () => {
    api.start.mockRejectedValue(new Error('提交响应超时'));
    render(<Harness />);
    await beginUpgrade();
    await screen.findByText('更新服务未找到本次请求的执行记录，请核对当前版本与服务器日志后再操作。');
    expect(screen.queryByText('操作完成')).not.toBeInTheDocument();
    expect(screen.queryByText('正在确认服务器执行状态，请勿重复操作。')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('tuhui-update-pending')).toBeNull();
  });

  it('continues reconnecting while an active host operation is temporarily unavailable', async () => {
    vi.useFakeTimers();
    sessionStorage.setItem('tuhui-update-pending', '1');
    const unavailable = status();
    unavailable.updater.available = false;
    unavailable.updater.reason = '更新服务连接中断';
    const finished = status();
    finished.current.version = '1.2.0';
    finished.updater.operation = operation(false);
    api.status.mockResolvedValueOnce(unavailable).mockResolvedValueOnce(finished);
    render(<Harness />);
    await act(async () => {});
    expect(screen.getByText('正在确认服务器执行状态，请勿重复操作。')).toBeInTheDocument();
    expect(sessionStorage.getItem('tuhui-update-pending')).toBe('1');
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(api.status).toHaveBeenCalledTimes(2);
    expect(screen.getByText('操作完成')).toBeInTheDocument();
    expect(sessionStorage.getItem('tuhui-update-pending')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(api.status).toHaveBeenCalledTimes(2);
  });

  it('retains active operation state through a status connection failure and resumes polling', async () => {
    vi.useFakeTimers();
    const active = status();
    active.updater.operation = operation();
    api.status.mockResolvedValueOnce(active).mockRejectedValueOnce(new Error('服务重启中')).mockResolvedValueOnce(active);
    render(<Harness />);
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('服务重启中');
    expect(screen.getByText('切换应用与 Worker')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(api.status).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('ignores a previous administrator session response after the identity changed', async () => {
    const old = deferred<UpdatesStatus>();
    const fresh = status();
    fresh.current.version = '2.0.0';
    api.status.mockReturnValueOnce(old.promise).mockResolvedValue(fresh);
    render(<Harness />);
    await act(async () => { useAdminStore.setState({ token: 'admin-b', username: 'other' }); });
    await screen.findByText('v2.0.0', { selector: '.updates-version' });
    await act(async () => { old.resolve(status()); });
    expect(screen.getByRole('button', { name: '查看版本管理' })).toHaveTextContent('v2.0.0');
    expect(screen.queryByText('v1.1.0', { selector: '.updates-version' })).not.toBeInTheDocument();
  });

  it('closes the confirmation with Escape and restores focus to the trigger', async () => {
    render(<Harness />);
    const trigger = await screen.findByRole('button', { name: '更新到 v1.2.0' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(api.start).not.toHaveBeenCalled();
  });
});

describe('version and release display boundaries', () => {
  it('compares full numeric versions and refuses source/pre-release or unsafe integer versions', () => {
    expect(compareReleaseVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareReleaseVersions('v1.2.0', '1.2.0')).toBe(0);
    expect(compareReleaseVersions('1.0.1', '2.0.0')).toBe(-1);
    for (const value of ['dev', '1.2.0-rc.1', '01.2.0', '1.2', '9007199254740992.0.0']) expect(compareReleaseVersions(value, '1.0.0')).toBeUndefined();
  });

  it('only links an HTTPS GitHub release from the configured repository', () => {
    const repository = 'lc020425-lang/ai-drawing-platform';
    expect(safeGitHubReleaseUrl(`https://github.com/${repository}/releases/tag/v1.1.0`, repository)).toContain('/releases/tag/');
    for (const value of ['javascript:alert(1)', `https://github.com.evil.example/${repository}/releases`, `https://github.com@evil.example/${repository}/releases`, 'https://github.com/other/repo/releases', `http://github.com/${repository}/releases`, `https://github.com/${repository}/settings`]) expect(safeGitHubReleaseUrl(value, repository)).toBeUndefined();
  });

  it('wires VersionUpdateModal directly to the verified host updater with version confirmation', async () => {
    const perform = vi.fn().mockResolvedValue(undefined);
    const triggerUpdate = vi.fn();
    render(
      <VersionUpdateModal
        controller={{
          repoStatus: {
            current_tag: 'v1.1.0',
            latest_tag: 'v1.2.0',
            update_available: true,
            release_url: 'https://github.com/lc020425-lang/ai-drawing-platform/releases/tag/v1.2.0',
            status_label: '可更新',
            status_message: '发现新版本 v1.2.0',
            tone: 'success',
            changelog: '## v1.2.0 - 2026-10-26\n\n- [修复] 修复生成任务',
            can_update: false,
            update_mode: 'managed_container',
            update_mode_label: 'Docker 容器',
            checked_at: '2026-10-26T11:00:00Z',
            config: { repository: 'lc020425-lang/ai-drawing-platform', branch: 'main', proxyPrefix: '', autoBackup: true },
          },
          repoTask: null,
          checking: false,
          starting: false,
          savingConfig: false,
          modalOpen: true,
          setModalOpen: vi.fn(),
          progressOpen: false,
          setProgressOpen: vi.fn(),
          checkStatus: vi.fn(),
          triggerUpdate,
          updateConfig: vi.fn(),
        }}
        hostUpdates={{
          status: status(),
          loading: false,
          checking: false,
          submitting: false,
          error: '',
          actionError: '',
          uncertain: false,
          busy: false,
          reload: vi.fn(),
          perform,
        }}
      />,
    );

    const upgradeBtn = screen.getByRole('button', { name: '通过宿主机更新至 v1.2.0' });
    expect(upgradeBtn).toBeEnabled();
    fireEvent.click(upgradeBtn);
    const confirmBtn = screen.getByRole('button', { name: '确认更新' });
    expect(confirmBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText('确认目标版本'), { target: { value: '1.2.0' } });
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(perform).toHaveBeenCalledWith('upgrade', '1.2.0', '1.1.0'));
    expect(triggerUpdate).not.toHaveBeenCalled();
  });
});
