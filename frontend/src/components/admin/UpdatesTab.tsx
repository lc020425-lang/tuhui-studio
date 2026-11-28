import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowDownToLine, Check, ChevronRight, CircleAlert, Clock3, ExternalLink, GitBranch, Github, History, LoaderCircle, RefreshCw, Rocket, ShieldCheck, Sparkles } from 'lucide-react';
import { checkUpdates, getUpdatesStatus, startUpdate, type UpdateOperation, type UpdateRelease, type UpdatesStatus } from '../../api/updates';
import type { RepoUpdateController } from './VersionUpdateModal';
import { useAdminStore } from '../../store';
import { adminError } from './adminRequests';
import '../../styles/admin-updates.css';

const POLL_MS = 3_000;
const PENDING_KEY = 'tuhui-update-pending';

function hasPendingOperation() {
  try { return sessionStorage.getItem(PENDING_KEY) === '1'; } catch { return false; }
}
function rememberPendingOperation(pending: boolean) {
  try { if (pending) sessionStorage.setItem(PENDING_KEY, '1'); else sessionStorage.removeItem(PENDING_KEY); } catch { /* Storage can be disabled; the server still owns operation state. */ }
}

/** The dashboard and its badge share one status lane. Mutations always reconcile with the durable host journal. */
export function useUpdatesStatus(active = true) {
  const token = useAdminStore(state => state.token);
  const [status, setStatus] = useState<UpdatesStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [uncertain, setUncertain] = useState(hasPendingOperation);
  const pendingConfirmation = useRef(hasPendingOperation());
  const mutationInFlight = useRef(false);
  const requestedOperation = useRef<{ kind: UpdateOperation['kind']; version: string; at: number; id?: string } | null>(null);
  const lifecycle = useRef({ mounted: false, epoch: 0, identity: token });
  const inFlight = useRef(false);
  const busy = Boolean(status?.updater.operation?.active || submitting || uncertain);
  const catalogUpdating = Boolean(status && status.catalog.state !== 'error'
    && (status.catalog.state === 'unchecked' || status.catalog.stale));
  const polling = busy || catalogUpdating;

  const load = useCallback(async (force = false) => {
    const state = lifecycle.current;
    if (!state.mounted || inFlight.current) return;
    const epoch = ++state.epoch;
    const identity = state.identity;
    const current = () => state.mounted && state.epoch === epoch && state.identity === identity;
    inFlight.current = true;
    setLoading(true);
    if (force) setChecking(true);
    try {
      const next = await (force ? checkUpdates() : getUpdatesStatus());
      if (!current()) return;
      setStatus(previous => !next.updater.available && pendingConfirmation.current && previous?.updater.operation
        ? { ...next, updater: { ...next.updater, operation: previous.updater.operation } } : next);
      setError('');
      // Only the connected host journal can settle a mutation whose response was lost.
      if (next.updater.available) {
        const requested = requestedOperation.current;
        const operation = next.updater.operation;
        if (requested) {
          const matched = operation && operation.kind === requested.kind && operation.version === requested.version
            && (requested.id ? requested.id === operation.id : Date.parse(operation.startedAt) >= requested.at - 5_000);
          setActionError(matched ? '' : '更新服务未找到本次请求的执行记录，请核对当前版本与服务器日志后再操作。');
          requestedOperation.current = null;
        }
        pendingConfirmation.current = Boolean(next.updater.operation?.active);
        setUncertain(false);
        rememberPendingOperation(pendingConfirmation.current);
      } else if (pendingConfirmation.current) setUncertain(true);
    } catch (cause) {
      if (current()) setError(adminError(cause, '无法连接版本服务'));
    } finally {
      if (current()) { inFlight.current = false; setLoading(false); setChecking(false); }
    }
  }, []);

  const [prevToken, setPrevToken] = useState(token);
  if (token !== prevToken) {
    setPrevToken(token);
    setStatus(null);
    setError('');
    setActionError('');
    setSubmitting(false);
    setUncertain(hasPendingOperation());
  }

  useEffect(() => {
    const state = lifecycle.current;
    state.mounted = true;
    state.identity = token;
    state.epoch += 1;
    inFlight.current = false;
    mutationInFlight.current = false;
    requestedOperation.current = null;
    pendingConfirmation.current = hasPendingOperation();
    queueMicrotask(() => {
      if (state.mounted) void load();
    });
    return () => { state.mounted = false; state.epoch += 1; inFlight.current = false; };
  }, [token, load]);

  useEffect(() => {
    if (!polling || loading) return;
    const timer = window.setTimeout(() => { void load(); }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [polling, loading, status, error, load]);

  useEffect(() => {
    if (!active && !polling) return;
    const reconnect = () => { if (document.visibilityState !== 'hidden') void load(); };
    window.addEventListener('online', reconnect);
    window.addEventListener('focus', reconnect);
    return () => { window.removeEventListener('online', reconnect); window.removeEventListener('focus', reconnect); };
  }, [active, polling, load]);

  const perform = useCallback(async (kind: UpdateOperation['kind'], version: string, expectedCurrentVersion: string) => {
    const state = lifecycle.current;
    if (!state.mounted || mutationInFlight.current || submitting || status?.updater.operation?.active || uncertain) return false;
    mutationInFlight.current = true;
    requestedOperation.current = { kind, version, at: Date.now() };
    const identity = state.identity;
    const mutationEpoch = ++state.epoch;
    const current = () => state.mounted && state.identity === identity && state.epoch === mutationEpoch;
    // Cancel acceptance of a previous GET without allowing its finalizer to clobber this lane.
    inFlight.current = true;
    setSubmitting(true);
    setError('');
    setActionError('');
    setUncertain(true);
    pendingConfirmation.current = true;
    rememberPendingOperation(true);
    let accepted = false;
    try {
      const result = await startUpdate(kind, version, expectedCurrentVersion);
      if (!current()) return false;
      if (requestedOperation.current) requestedOperation.current.id = result.operation.id;
      setStatus(previous => previous ? { ...previous, updater: { ...previous.updater, operation: result.operation } } : previous);
      accepted = true;
    } catch (cause) {
      if (current()) {
        const statusCode = (cause as { response?: { status?: number } })?.response?.status;
        const rejected = typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500 && statusCode !== 408;
        setActionError(`${adminError(cause, '提交请求失败')}${rejected ? '' : '；正在重新确认执行状态，请勿重复操作。'}`);
        if (rejected) { pendingConfirmation.current = false; requestedOperation.current = null; setUncertain(false); rememberPendingOperation(false); }
      }
    } finally {
      if (current()) {
        inFlight.current = false;
        mutationInFlight.current = false;
        setSubmitting(false);
        setLoading(false);
        setChecking(false);
        // The app may already be restarting: do not call a lost response a failed update.
        void load();
      }
    }
    return accepted;
  }, [load, status?.updater.operation?.active, submitting, uncertain]);

  return { status, loading, checking, submitting, error, actionError, uncertain, busy, reload: load, perform };
}

export type UpdatesController = ReturnType<typeof useUpdatesStatus>;

export function compareReleaseVersions(left: string, right: string): number | undefined {
  const parse = (value: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) ? value.split('.').map(Number) : null;
  const a = parse(left.replace(/^v/, ''));
  const b = parse(right.replace(/^v/, ''));
  if (!a || !b || !a.every(Number.isSafeInteger) || !b.every(Number.isSafeInteger)) return undefined;
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  return 0;
}

export function safeGitHubReleaseUrl(value: string | undefined, repository: string) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) return undefined;
  try {
    const url = new URL(value || '');
    const root = `/${repository}/releases`;
    return url.protocol === 'https:' && url.hostname === 'github.com' && !url.port && !url.username && !url.password
      && (url.pathname === root || url.pathname.startsWith(`${root}/tag/`)) ? url.href : undefined;
  } catch { return undefined; }
}

function formatTime(value: string | null | undefined) {
  if (!value) return '尚无记录';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { hour12: false });
}

const phaseLabels: Record<string, string> = {
  accepted: '任务已接收', queued: '等待执行', preflight: '校验版本与环境', validating: '校验版本与环境',
  draining: '等待现有任务结束', backup: '备份数据库', backing_up: '备份数据库', pulling: '拉取版本镜像',
  switching: '切换应用与 Worker', restarting: '重启服务', verifying: '验证服务健康',
  replacing: '切换应用与 Worker', health: '验证服务健康', interrupted: '操作中断，需要在服务器恢复',
  recovering: '恢复原版本', succeeded: '操作完成', completed: '操作完成',
  failed: '操作未完成', rolled_back: '更新未成功，已恢复原版本', recovery_required: '需要人工恢复',
};
const phaseLabel = (phase: string) => phaseLabels[phase] || '执行状态待确认';

const reasonLabels: Record<string, string> = {
  NO_PREVIOUS_RELEASE: '还没有更新服务记录的可回退版本',
  NO_ROLLBACK_HISTORY: '还没有更新服务记录的可回退版本',
  NO_RECORDED_ROLLBACK: '此版本不在更新服务记录的回退历史中',
  UPDATER_NOT_CONFIGURED: '尚未安装或配置独立更新服务',
  UPDATER_UNAVAILABLE: '暂时无法连接独立更新服务',
  DATABASE_SCHEMA_MISMATCH: '数据库结构不兼容，需要在服务器手动处理迁移',
  SCHEMA_MISMATCH: '数据库结构不兼容，需要在服务器手动处理迁移',
  INCOMPATIBLE_SCHEMA: '上一个版本与当前数据库结构不兼容，暂不能回退',
  SCHEMA_CHANGE_REQUIRES_MANUAL_UPDATE: '目标版本包含数据库结构变更，需要在服务器手动升级',
  DATABASE_MIGRATIONS_MISMATCH: '实际数据库与发布记录不一致，请先核对迁移状态',
  DATABASE_MIGRATION_INCOMPLETE: '数据库存在尚未完成的迁移，请先在服务器处理',
  SOURCE_BUILD: '当前源码构建缺少可验证的发布信息，请先完成部署初始化',
  MISSING_RELEASE_MANIFEST: '此发布缺少兼容的更新清单',
  CURRENT_VERSION_UNKNOWN: '当前运行版本未确认，请先完成部署初始化',
  UNMANAGED_BASELINE: '当前部署尚未建立可验证的版本基线，请先完成更新服务初始化',
  UNPUBLISHED_SOURCE_BUILD: '当前源码镜像尚未建立正式发布信息，请先完成部署初始化',
  API_WORKER_IMAGE_MISMATCH: '应用与 Worker 当前镜像不同，请先统一部署版本',
  PERSONAL_EDITION_UNSUPPORTED: '目标版本不支持个人版，已阻止更新或回退',
  UPDATER_EDITION_GUARD_REQUIRED: '当前宿主更新服务不支持个人版权限保护，请先在服务器升级独立更新服务',
  APP_EDITION_MISMATCH: '应用与 Worker 的运行模式不一致，请先修正部署配置',
  INVALID_APP_EDITION: '部署运行模式无效，请检查个人版或团队版配置',
  API_WORKER_STORAGE_MISMATCH: '应用与 Worker 的媒体存储配置不同，请先统一配置',
  PERSISTENT_DATABASE_REQUIRED: '数据库尚未配置持久化存储，不能执行在线更新',
  PERSISTENT_MEDIA_REQUIRED: '媒体文件尚未配置持久化存储，不能执行在线更新',
  PERSISTENT_REDIS_REQUIRED: '任务队列尚未配置持久化存储，不能执行在线更新',
  RECOVERY_REQUIRED: '需要在服务器确认恢复状态后再继续操作',
  GITHUB_TOKEN_REQUIRED: '私有仓库尚未配置 GitHub 读取凭据',
  MAINTENANCE_ACTIVE: '平台正在维护，请等待现有操作完成',
  MAINTENANCE_OWNED: '已有其他维护操作占用平台，请先完成该操作',
  BUSY: '已有版本操作正在执行，请等待完成',
  UPDATE_BUSY: '已有版本操作正在执行，请等待完成',
  UPDATER_INTERRUPTED: '更新服务曾中断，请在服务器确认恢复状态',
  VERSION_CHANGED: '当前版本已改变，请刷新状态后重新确认',
  CURRENT_VERSION_CHANGED: '当前版本已改变，请刷新状态后重新确认',
  CURRENT_BUILD_CHANGED: '当前运行构建已改变，请刷新状态后重新确认',
  CURRENT_IMAGE_CHANGED: '当前部署镜像已改变，请先在服务器核对版本',
  BACKUP_FAILED: '数据库备份未完成，已停止版本切换',
  HEALTH_CHECK_FAILED: '新版本健康检查未通过，请查看恢复状态',
  RECOVERY_FAILED: '原版本恢复未能完成，需要在服务器检查',
  IMAGE_PULL_FAILED: '版本镜像下载失败，请检查服务器连接和镜像读取权限',
  RELEASE_UNAVAILABLE: '暂时无法读取 GitHub 发布，请稍后重新检查',
  DRAIN_TIMEOUT: '现有任务未在规定时间内结束，已停止版本切换',
  INSUFFICIENT_BACKUP_SPACE: '备份空间不足，已停止版本切换',
  NEW_APP_NOT_READY: '新版本尚未通过健康检查，请查看原版本恢复结果',
  TARGET_IMAGE_BUILD_MISMATCH: '下载的镜像与发布信息不一致，已停止切换',
};
const readableReason = (value: string | undefined) => value ? reasonLabels[value] || (/^[A-Z][A-Z0-9_]+$/.test(value) ? '更新服务未能确认此操作，请查看执行日志。' : value) : '';

function catalogLabel(status: UpdatesStatus | null, error: string) {
  if (error) return '状态暂不可用';
  if (!status || status.catalog.state === 'unchecked') return '尚未检查更新';
  if (status.catalog.state === 'error') return status.catalog.latest ? '检查未完成 · 显示上次结果' : '暂时无法检查更新';
  if (status.catalog.stale) return '正在刷新发布信息';
  if (!status.catalog.latest) return '暂无可用正式发布';
  const comparison = compareReleaseVersions(status.catalog.latest.version, status.current.version);
  return comparison === 1 ? '有新版本可用' : comparison === 0 ? '已是最新版本' : comparison === -1 ? '当前版本高于最新发布' : '当前构建版本待确认';
}

export function VersionBadge({ controller, onOpen }: { controller: UpdatesController; onOpen: () => void }) {
  const { status, error, busy } = controller;
  return <button type="button" className="admin-version-badge" onClick={onOpen} aria-label="查看版本管理">
    <span className="admin-version-badge-icon"><GitBranch size={15} aria-hidden="true" /></span>
    <span><strong>{status ? `v${status.current.version.replace(/^v/, '')}` : '版本管理'}</strong><small>{busy ? '版本操作进行中' : catalogLabel(status, error)}</small></span>
    <ChevronRight size={14} aria-hidden="true" />
  </button>;
}

function updateDisabledReason(controller: UpdatesController, release: UpdateRelease | null) {
  const status = controller.status;
  if (!status) return '请先读取当前版本状态';
  if (controller.busy) return '已有版本操作进行中，请等待执行状态确认';
  if (status.updater.recoveryRequired) return '更新服务需要人工恢复，请先检查服务器';
  if (!status.updater.available) return readableReason(status.updater.reason) || '尚未连接独立更新服务';
  if (controller.error) return '连接恢复后重新检查版本，才能执行更新';
  if (status.catalog.state !== 'ready' || status.catalog.stale) return readableReason(status.catalog.error) || '请先成功检查 GitHub 版本';
  if (!release) return '尚无可用的正式发布';
  if (!release.compatible || !release.manifest) return readableReason(release.reason) || '此版本缺少兼容的发布清单';
  const comparison = compareReleaseVersions(release.version, status.current.version);
  if (comparison === undefined) return '当前版本不是可验证的正式版本，请先完成部署初始化';
  if (comparison !== 1) return '当前没有更高的正式版本';
  return '';
}

function ConfirmVersionDialog({ kind, version, currentVersion, onCancel, onConfirm }: {
  kind: UpdateOperation['kind']; version: string; currentVersion: string; onCancel: () => void; onConfirm: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const root = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [confirmation, setConfirmation] = useState('');
  const label = kind === 'upgrade' ? '更新' : '回退';
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancel.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onCancel(); }
      if (event.key !== 'Tab') return;
      const elements = root.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),a[href]');
      if (!elements?.length) return;
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keydown);
    return () => { document.removeEventListener('keydown', keydown); previous?.focus(); };
  }, [onCancel]);
  return <div className="updates-dialog-backdrop">
    <div ref={root} className="updates-dialog card" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId}>
      <span className="updates-dialog-icon"><History size={22} aria-hidden="true" /></span>
      <h3 id={titleId}>确认{label}到 v{version.replace(/^v/, '')}</h3>
      <p id={descriptionId}>当前 v{currentVersion.replace(/^v/, '')} 将切换为 v{version.replace(/^v/, '')}。应用与 Worker 会短暂停机，请等待当前任务结束。</p>
      <p className="updates-dialog-note">保留当前数据库、媒体文件和密钥；回退只切换程序版本，不恢复历史业务数据。数据库结构不兼容时会停止操作。</p>
      <label className="updates-confirm-label">输入目标版本 <strong>{version}</strong> 以确认
        <input autoComplete="off" className="input-field" value={confirmation} onChange={event => setConfirmation(event.target.value)} placeholder={version} aria-label="确认目标版本" />
      </label>
      <div className="updates-dialog-actions"><button ref={cancel} type="button" className="btn-ghost" onClick={onCancel}>取消</button><button type="button" className="btn-primary" disabled={confirmation !== version} onClick={onConfirm}>确认{label}</button></div>
    </div>
  </div>;
}

export function UpdatesTab({ controller, active = true, repoController }: { controller: UpdatesController; active?: boolean; repoController?: RepoUpdateController }) {
  const { status, loading, checking, error, actionError, busy, uncertain, reload, perform } = controller;
  const [confirmation, setConfirmation] = useState<{ kind: UpdateOperation['kind']; version: string; expectedCurrentVersion: string } | null>(null);
  const [rollbackVersion, setRollbackVersion] = useState('');
  const latest = status?.catalog.latest || null;
  const releaseUrl = status && safeGitHubReleaseUrl(latest?.url, status.repository.name);
  const disabledReason = updateDisabledReason(controller, latest);
  const operation = status?.updater.operation;
  const rollback = status?.updater.rollback;
  const rollbackReason = busy ? '已有版本操作进行中，请等待执行状态确认'
    : error ? '连接恢复后重新读取执行状态，才能回退'
    : status?.updater.recoveryRequired ? '更新服务需要人工恢复，请先检查服务器'
    : !status?.updater.available ? readableReason(status?.updater.reason) || '尚未连接独立更新服务'
    : !rollback?.available ? readableReason(rollback?.reason) || '还没有可用的回退记录' : '';
  const rollbackTarget = rollback?.version;
  const selectedRollback = rollbackVersion === rollbackTarget ? rollbackVersion : rollbackTarget || '';
  const closeConfirmation = useCallback(() => setConfirmation(null), []);
  const [prevActive, setPrevActive] = useState(active);
  if (active !== prevActive) {
    setPrevActive(active);
    if (!active) setConfirmation(null);
  }
  const confirm = () => {
    if (!confirmation) return;
    const action = confirmation;
    setConfirmation(null);
    void perform(action.kind, action.version, action.expectedCurrentVersion);
  };
  return <section className="updates-page" aria-label="版本管理">
    <header className="admin-page-heading updates-heading">
      <div><span className="updates-eyebrow">SYSTEM UPDATES</span><h2>版本管理</h2><p>检查 GitHub 发布，管理当前部署的更新与回退。</p></div>
      <button type="button" className="btn-ghost updates-button" disabled={loading || busy} onClick={() => void reload()}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} aria-hidden="true" />刷新状态</button>
    </header>
    {repoController && (
      <article
        className="card mb-5 rounded-2xl border p-5"
        style={{ borderColor: 'var(--line)', background: 'var(--bg-panel)' }}
        aria-label="仓库在线热更新"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)]">
                <Rocket size={15} />
              </span>
              <h3 className="text-base font-semibold" style={{ color: 'var(--fg)' }}>
                仓库在线更新中心（ChatGPT2API 模式）
              </h3>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                {repoController.repoStatus?.update_mode_label || '进程内 6 阶段流水线'}
              </span>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--fg-muted)' }}>
              无需额外部署宿主机守护进程，直接拉取 GitHub 仓库（
              <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px]">
                {repoController.repoStatus?.config.repository || 'lc020425-lang/tuhui-studio'}
              </code>
              ）或 Release 发布包执行 6 阶段在线校验、同步与平滑热更新，实时进度在右侧任务抽屉展示。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => repoController.setModalOpen(true)}
              className="btn-ghost inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium"
            >
              <Sparkles size={14} />
              <span>版本日志与仓库设置</span>
            </button>
            {repoController.repoTask && repoController.repoTask.events.length > 0 && (
              <button
                type="button"
                onClick={() => repoController.setProgressOpen(true)}
                className="btn-ghost inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium"
              >
                <Clock3 size={14} />
                <span>查看任务进度 ({repoController.repoTask.current}/{repoController.repoTask.total})</span>
              </button>
            )}
            <button
              type="button"
              disabled={repoController.starting || Boolean(repoController.repoTask?.busy)}
              onClick={() => void repoController.triggerUpdate()}
              className="btn-primary inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-semibold"
            >
              <Rocket size={14} />
              <span>
                {repoController.repoTask?.busy ? '正在同步仓库...' : '一键同步仓库更新'}
              </span>
            </button>
          </div>
        </div>
      </article>
    )}
    {error && <div role="alert" className="updates-notice updates-notice-error"><CircleAlert size={18} aria-hidden="true" /><div><strong>版本服务连接未确认</strong><p>{error}</p>{busy && <p>可能正在重启服务，将每 3 秒重新连接。关闭页面不会中断服务器上的操作。</p>}</div><button type="button" className="btn-ghost" disabled={loading} onClick={() => void reload()}>重新连接</button></div>}
    {actionError && <div role="alert" className="updates-notice updates-notice-error"><CircleAlert size={18} aria-hidden="true" /><div><strong>版本操作请求提示</strong><p>{actionError}</p></div></div>}
    {uncertain && !error && <p role="status" className="updates-notice"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />正在确认服务器执行状态，请勿重复操作。</p>}
    {!status && <div className="card updates-empty"><GitBranch size={26} aria-hidden="true" /><p>{loading ? '正在读取版本与更新服务状态…' : '尚未读取到版本状态'}</p>{!loading && <button type="button" className="btn-ghost" onClick={() => void reload()}>重试读取</button>}</div>}
    {status && <>
      <div className="updates-summary-grid">
        <article className="card updates-current">
          <div className="updates-card-top"><span>当前运行版本</span><span className="updates-build-type"><GitBranch size={13} aria-hidden="true" />{status.current.buildType === 'release' ? '正式发布' : '源码构建'}</span></div>
          <div className="updates-version">v{status.current.version.replace(/^v/, '')}<span className="updates-version-dot" /></div>
          <p className="updates-current-state">{catalogLabel(status, error)}</p>
          <dl className="updates-build-details"><div><dt>提交</dt><dd><code title={status.current.revision || ''}>{status.current.revision === 'unknown' ? '未记录' : status.current.revision?.slice(0, 12) || '未记录'}{status.current.revision?.includes('-dirty.') ? ' · 含本地修改' : ''}</code></dd></div><div><dt>构建时间</dt><dd>{formatTime(status.current.builtAt)}</dd></div></dl>
          <div className="updates-current-footer"><ShieldCheck size={15} aria-hidden="true" /><span>按镜像摘要切换，保留业务数据</span></div>
        </article>
        <article className="card updates-latest">
          <div className="updates-card-top"><span><Github size={16} aria-hidden="true" />GitHub 最新发布</span><button type="button" className="updates-check" disabled={loading || busy} onClick={() => void reload(true)}><RefreshCw size={14} className={checking ? 'animate-spin' : ''} aria-hidden="true" />{checking ? '正在检查' : '检查更新'}</button></div>
          {latest ? <><h3>{latest.name || `v${latest.version}`}</h3><p className="updates-release-meta">v{latest.version.replace(/^v/, '')} · {formatTime(latest.publishedAt)}</p><p className="updates-release-notes">{latest.notes || '此发布未填写更新说明。'}</p></> : <div className="updates-release-placeholder"><GitBranch size={23} aria-hidden="true" /><p>{catalogLabel(status, error)}</p></div>}
          {(status.catalog.error || status.catalog.stale) && <p className="updates-inline-error" role="status">{readableReason(status.catalog.error) || '当前显示缓存结果，请重新检查后再更新。'}</p>}
          <div className="updates-release-actions"><button type="button" className="btn-primary updates-button" disabled={Boolean(disabledReason)} onClick={() => latest && setConfirmation({ kind: 'upgrade', version: latest.version, expectedCurrentVersion: status.current.version })}><ArrowDownToLine size={16} aria-hidden="true" />更新到 {latest ? `v${latest.version.replace(/^v/, '')}` : '最新版本'}</button>{releaseUrl && <a className="updates-release-link" href={releaseUrl} target="_blank" rel="noopener noreferrer">查看发布<ExternalLink size={13} aria-hidden="true" /></a>}</div>
          {disabledReason && <p className="updates-action-reason">{disabledReason}</p>}
          <p className="updates-last-check"><Clock3 size={12} aria-hidden="true" />上次检查：{formatTime(status.catalog.checkedAt)}{status.catalog.cached ? ' · 缓存结果' : ''}</p>
        </article>
      </div>
      <article className="card updates-rollback">
        <div className="updates-section-title"><span className="updates-section-icon"><History size={20} aria-hidden="true" /></span><div><h3>版本回退</h3><p>恢复更新服务记录的上一个可用版本。</p></div></div>
        <div className="updates-rollback-controls"><label>回退目标<select aria-label="回退目标版本" className="input-field" value={selectedRollback} disabled={Boolean(rollbackReason) || !rollbackTarget} onChange={event => setRollbackVersion(event.target.value)}><option value="">暂无可用记录</option>{rollbackTarget && <option value={rollbackTarget}>v{rollbackTarget.replace(/^v/, '')}</option>}</select></label><button type="button" className="btn-ghost updates-button" disabled={Boolean(rollbackReason) || !selectedRollback} onClick={() => setConfirmation({ kind: 'rollback', version: selectedRollback, expectedCurrentVersion: status.current.version })}><History size={15} aria-hidden="true" />回退版本</button></div>
        <p className="updates-action-reason">{rollbackReason || '仅允许数据库结构兼容的回退；不会删除或恢复数据库、图片与用户配置。'}</p>
      </article>
      {operation && <article className="card updates-operation" aria-label="版本操作记录">
        <div className="updates-operation-heading"><div className="updates-section-title"><span className="updates-section-icon">{operation.active ? <LoaderCircle size={20} className="animate-spin" aria-hidden="true" /> : ['succeeded', 'completed'].includes(operation.phase) ? <Check size={20} aria-hidden="true" /> : <CircleAlert size={20} aria-hidden="true" />}</span><div><h3>{operation.kind === 'upgrade' ? '更新' : '回退'}到 v{operation.version.replace(/^v/, '')}</h3><p>开始于 {formatTime(operation.startedAt)}</p></div></div><span className={`updates-phase${operation.active ? ' active' : ''}`} role="status">{phaseLabel(operation.phase)}</span></div>
        {operation.active && <p className="updates-operation-hint">操作在服务器独立执行。服务切换时页面可能短暂断开，连接恢复后会继续显示进度。</p>}
        {operation.errorCode && <p className="updates-inline-error">执行结果：{readableReason(operation.errorCode)}</p>}
        <ol className="updates-log" aria-label="执行日志">{operation.logs.map((entry, index) => <li key={`${entry.at}-${index}`}><time dateTime={entry.at}>{formatTime(entry.at)}</time><span>{entry.message}</span></li>)}</ol>
      </article>}
      {status.updater.recoveryRequired && <div className="updates-notice updates-notice-error" role="alert"><CircleAlert size={18} aria-hidden="true" /><div><strong>需要在服务器完成恢复</strong><p>更新服务未能确认当前部署安全，已停止后续切换。请检查更新日志和原版本健康状态。</p></div></div>}
    </>}
    {confirmation && <ConfirmVersionDialog kind={confirmation.kind} version={confirmation.version} currentVersion={confirmation.expectedCurrentVersion} onCancel={closeConfirmation} onConfirm={confirm} />}
  </section>;
}
