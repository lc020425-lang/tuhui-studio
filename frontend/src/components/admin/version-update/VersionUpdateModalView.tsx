import { useEffect, useMemo, useState } from 'react';
import {
  CircleAlert,
  ExternalLink,
  GitBranch,
  History,
  RefreshCw,
  Rocket,
  Settings2,
  X,
} from 'lucide-react';
import type { UpdatesController } from '../UpdatesTab';
import { OverlayPortal } from '../../common/OverlayPortal';
import { OperationProgressDrawer } from '../OperationProgressDrawer';
import {
  changelogTagClass,
  parseStructuredChangelog,
  renderInlineCodeTokens,
} from './changelogParser';
import type { RepoUpdateController } from './useRepoUpdateController';

export function VersionUpdateModal({
  controller,
  hostUpdates,
  fallbackVersion = 'v1.2.1',
}: {
  controller: RepoUpdateController;
  hostUpdates?: UpdatesController;
  fallbackVersion?: string;
}) {
  const {
    repoStatus,
    repoTask,
    checking,
    starting,
    savingConfig,
    modalOpen,
    setModalOpen,
    progressOpen,
    setProgressOpen,
    checkStatus,
    triggerUpdate,
    updateConfig,
  } = controller;

  const [configOpen, setConfigOpen] = useState(false);
  const [repoInput, setRepoInput] = useState('');
  const [branchInput, setBranchInput] = useState('main');
  const [proxyInput, setProxyInput] = useState('');

  useEffect(() => {
    if (repoStatus?.config) {
      setRepoInput(repoStatus.config.repository);
      setBranchInput(repoStatus.config.branch);
      setProxyInput(repoStatus.config.proxyPrefix || '');
    }
  }, [repoStatus?.config]);

  const currentTag = repoStatus?.current_tag || fallbackVersion;
  const latestTag = repoStatus?.latest_tag || currentTag;
  const sections = useMemo(
    () => parseStructuredChangelog(repoStatus?.changelog || ''),
    [repoStatus?.changelog],
  );

  const summaryItems = useMemo(
    () => [
      { key: 'current-version', label: '当前版本', value: repoTask?.current_tag || currentTag },
      { key: 'target-version', label: '目标版本', value: repoTask?.latest_tag || latestTag },
    ],
    [repoTask?.current_tag, repoTask?.latest_tag, currentTag, latestTag],
  );

  const hostStatus = hostUpdates?.status;
  const hostRollback = hostStatus?.updater.rollback;
  const showHostUpdater = Boolean(
    hostStatus && (hostStatus.updater.available || hostStatus.updater.recoveryRequired || hostRollback?.available),
  );

  return (
    <>
      {modalOpen && (
        <OverlayPortal>
          <div
            className="fixed inset-0 z-[125] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
            onMouseDown={e => {
              if (e.target === e.currentTarget) setModalOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="版本更新"
              className="flex max-h-[84dvh] w-full max-w-[42rem] flex-col overflow-hidden rounded-2xl border bg-[var(--bg-panel)] p-6 shadow-2xl"
              style={{ borderColor: 'var(--line)' }}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold" style={{ color: 'var(--fg)' }}>
                    版本更新
                  </h2>
                  <p className="mt-0.5 text-xs" style={{ color: 'var(--fg-subtle)' }}>
                    查看当前版本和更新日志
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfigOpen(v => !v)}
                    className={`btn-ghost flex h-8 items-center gap-1.5 rounded-full px-3 text-xs ${
                      configOpen ? 'bg-[var(--bg-subtle)] text-[var(--fg)]' : ''
                    }`}
                    title="配置 GitHub 仓库、分支与镜像加速前缀"
                  >
                    <Settings2 size={13} />
                    <span>仓库源</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="app-icon-button h-8 w-8 rounded-full"
                    aria-label="关闭版本更新弹窗"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              {configOpen && (
                <div
                  className="mt-3.5 grid gap-2.5 rounded-2xl border p-3.5 text-xs sm:grid-cols-[1.15fr_6.5rem_0.9fr_auto]"
                  style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
                >
                  <label className="grid gap-1">
                    <span style={{ color: 'var(--fg-subtle)' }}>GitHub 仓库 (owner/repo)</span>
                    <input
                      type="text"
                      value={repoInput}
                      onChange={e => setRepoInput(e.target.value)}
                      placeholder="lc020425-lang/ai-drawing-platform"
                      className="input-field h-8 rounded-full px-3 text-xs"
                    />
                  </label>
                  <label className="grid gap-1">
                    <span style={{ color: 'var(--fg-subtle)' }}>跟踪分支</span>
                    <input
                      type="text"
                      value={branchInput}
                      onChange={e => setBranchInput(e.target.value)}
                      placeholder="main"
                      className="input-field h-8 rounded-full px-3 text-xs"
                    />
                  </label>
                  <label className="grid gap-1">
                    <span style={{ color: 'var(--fg-subtle)' }}>代理加速前缀（可选）</span>
                    <input
                      type="text"
                      value={proxyInput}
                      onChange={e => setProxyInput(e.target.value)}
                      placeholder="https://ghproxy..."
                      className="input-field h-8 rounded-full px-3 text-xs"
                    />
                  </label>
                  <div className="flex items-end">
                    <button
                      type="button"
                      disabled={savingConfig}
                      onClick={() =>
                        void updateConfig({
                          repository: repoInput,
                          branch: branchInput,
                          proxyPrefix: proxyInput,
                        })
                      }
                      className="btn-primary h-8 rounded-full px-3.5 text-xs"
                    >
                      {savingConfig ? '保存中...' : '保存并检查'}
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div
                  className="rounded-2xl border px-4 py-3.5"
                  style={{ borderColor: 'var(--line)', background: 'var(--theme-bg)' }}
                >
                  <p className="text-xs" style={{ color: 'var(--fg-subtle)' }}>
                    当前版本
                  </p>
                  <p className="mt-1.5 font-mono text-base font-semibold tracking-tight" style={{ color: 'var(--fg)' }}>
                    {currentTag}
                  </p>
                </div>

                <div
                  className="rounded-2xl border px-4 py-3.5"
                  style={{ borderColor: 'var(--line)', background: 'var(--theme-bg)' }}
                >
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs" style={{ color: 'var(--fg-subtle)' }}>
                      最新版本
                    </p>
                    <button
                      type="button"
                      disabled={checking}
                      onClick={() => {
                        void checkStatus(true, true);
                        if (hostUpdates) void hostUpdates.reload(true);
                      }}
                      className="inline-flex items-center gap-1 text-xs underline-offset-2 hover:underline disabled:opacity-60"
                      style={{ color: 'var(--fg-muted)' }}
                    >
                      <RefreshCw size={11} className={checking ? 'animate-spin' : ''} />
                      {checking ? '检查中...' : '检查更新'}
                    </button>
                  </div>
                  <p
                    className={`mt-1.5 font-mono text-base font-semibold tracking-tight ${
                      repoStatus?.update_available
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-[var(--fg)]'
                    }`}
                  >
                    {latestTag}
                  </p>
                </div>
              </div>

              <div
                className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 text-[13px] ${
                  checking
                    ? 'border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                    : repoStatus?.update_available
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-[var(--line)] bg-[var(--theme-panel-muted)] text-[var(--fg-muted)]'
                }`}
              >
                <span className="min-w-0 flex-1 font-medium">
                  {checking
                    ? '正在检查云端仓库版本与更新清单...'
                    : repoStatus?.status_message || `当前版本 ${currentTag} 无需更新。`}
                </span>
                <span className="shrink-0 rounded-full border border-current/20 bg-[var(--bg-panel)] px-2.5 py-0.5 text-[11px] font-semibold">
                  {checking ? '检查中' : repoStatus?.status_label || '已至最新'}
                </span>
              </div>

              <div className="mt-4 min-h-0 flex-1 space-y-5 overflow-y-auto pr-1.5">
                {sections.map(section => {
                  const normalizedVer = section.version.startsWith('v')
                    ? section.version
                    : `v${section.version}`;
                  return (
                    <div
                      key={`${section.version}-${section.date}`}
                      className="border-l pl-4"
                      style={{ borderColor: 'var(--line-strong)' }}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold" style={{ color: 'var(--fg)' }}>
                          {section.version === 'Unreleased' ? '未发布' : section.version}
                        </span>
                        {section.date && (
                          <span className="text-xs" style={{ color: 'var(--fg-subtle)' }}>
                            {section.date}
                          </span>
                        )}
                        {normalizedVer === latestTag && (
                          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                            最新
                          </span>
                        )}
                        {normalizedVer === currentTag && (
                          <span className="rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--fg-muted)]">
                            当前
                          </span>
                        )}
                      </div>

                      <div className="mt-2 space-y-1.5">
                        {section.items.map((item, idx) => (
                          <div
                            key={`${section.version}-${idx}`}
                            className="flex items-start gap-2.5 text-[13px] leading-6"
                            style={{ color: 'var(--fg-muted)' }}
                          >
                            <span
                              className={`mt-1 inline-flex shrink-0 items-center rounded-full border px-2 py-0 text-[10px] font-semibold leading-4 ${changelogTagClass(
                                item.type,
                              )}`}
                            >
                              {item.type}
                            </span>
                            <span className="min-w-0 flex-1" style={{ color: 'var(--fg)' }}>
                              {renderInlineCodeTokens(item.content).map((tok, tokIdx) =>
                                tok.kind === 'code' ? (
                                  <code
                                    key={tokIdx}
                                    className="mx-0.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px]"
                                  >
                                    {tok.content}
                                  </code>
                                ) : (
                                  <span key={tokIdx}>{tok.content}</span>
                                ),
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
                {sections.length === 0 && (
                  <div
                    className="rounded-2xl border border-dashed px-4 py-6 text-center text-xs"
                    style={{ borderColor: 'var(--line)', color: 'var(--fg-subtle)' }}
                  >
                    暂无更新日志。
                  </div>
                )}
              </div>

              {showHostUpdater && (
                <div
                  className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 text-xs"
                  style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
                >
                  <div className="flex items-center gap-2">
                    {hostStatus?.updater.recoveryRequired ? (
                      <CircleAlert size={14} className="text-rose-500" />
                    ) : (
                      <History size={14} className="text-[var(--accent-text)]" />
                    )}
                    <span className="font-medium" style={{ color: 'var(--fg)' }}>
                      {hostStatus?.updater.recoveryRequired
                        ? '宿主更新服务需要确认恢复状态'
                        : hostRollback?.available && hostRollback.version
                          ? `宿主镜像可回退版本：v${hostRollback.version.replace(/^v/, '')}`
                          : '宿主镜像更新服务已连接'}
                    </span>
                  </div>
                  {hostRollback?.available && hostRollback.version && hostUpdates && (
                    <button
                      type="button"
                      disabled={hostUpdates.busy}
                      onClick={() => {
                        const targetVer = hostRollback.version!;
                        if (window.confirm(`确认通过宿主更新服务回退至 v${targetVer.replace(/^v/, '')}？`)) {
                          void hostUpdates.perform('rollback', targetVer, hostStatus!.current.version);
                        }
                      }}
                      className="btn-ghost inline-flex h-7 items-center gap-1 rounded-full px-3 text-[11px]"
                    >
                      <History size={12} />
                      <span>回退至上一版本</span>
                    </button>
                  )}
                </div>
              )}

              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="flex flex-wrap items-center gap-2">
                  {repoTask && repoTask.events.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalOpen(false);
                        setProgressOpen(true);
                      }}
                      className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs"
                    >
                      <GitBranch size={12} />
                      <span>更新进度 ({repoTask.current}/{repoTask.total})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={starting || repoTask?.busy}
                    onClick={() => void triggerUpdate(latestTag)}
                    className={
                      repoStatus?.update_available
                        ? 'btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold'
                        : 'btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs'
                    }
                  >
                    <Rocket size={12} />
                    <span>
                      {repoTask?.busy
                        ? '正在同步...'
                        : repoStatus?.update_available
                          ? `立即更新 (${latestTag})`
                          : '立即同步仓库'}
                    </span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <a
                    href={repoStatus?.release_url || 'https://github.com/lc020425-lang/ai-drawing-platform/releases'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs"
                  >
                    <span>打开发布页</span>
                    <ExternalLink size={12} />
                  </a>
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className={
                      repoStatus?.update_available
                        ? 'btn-ghost h-8 rounded-full px-3.5 text-xs'
                        : 'btn-primary h-8 rounded-full px-4 text-xs font-semibold'
                    }
                  >
                    知道了
                  </button>
                </div>
              </div>
            </div>
          </div>
        </OverlayPortal>
      )}

      <OperationProgressDrawer
        open={progressOpen}
        title={repoTask?.busy ? '正在同步更新图绘仓库' : '图绘仓库在线更新'}
        subtitle={repoTask?.latest_tag ? `目标版本 ${repoTask.latest_tag}` : `目标版本 ${latestTag}`}
        total={repoTask?.total || 6}
        current={repoTask?.current || 0}
        statusLabel={repoTask?.status_label || '准备中'}
        error={repoTask?.error || ''}
        busy={Boolean(repoTask?.busy)}
        tone={repoTask?.tone || 'info'}
        events={repoTask?.events || []}
        summaryItems={summaryItems}
        onClose={() => setProgressOpen(false)}
      />
    </>
  );
}
