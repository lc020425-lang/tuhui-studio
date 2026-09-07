import { useEffect, useState } from 'react';
import { Download, RefreshCw, RotateCcw } from 'lucide-react';
import { Dialog } from '../../components/common/Dialog';
import { hasRollback, hasUpgrade, needsRecoveryReview, updateSelection, useUpdates } from './useUpdates';
import type { BuildInfo, UpdateKind, UpdateOperation } from './types';

const notConfiguredReason = '尚未配置独立更新器。请由部署管理员在服务器端配置独立更新器和认证凭据。';
const updaterUnavailableReason = '独立更新器暂时不可用，请检查服务配置；中断的操作可能需要恢复。正在重试读取状态，请勿重复提交升级。';
const rollbackUnverifiedReason = '未连接独立更新器，暂时无法确认可用的兼容回滚版本。';
const rollbackUnavailableReason = '当前没有可用的兼容回滚版本。跨数据库结构的恢复需要单独审核的人工处理，不会自动恢复数据库备份。';
const availabilityReasons = new Map<string, string>([
  ['UPDATES_NOT_CONFIGURED', notConfiguredReason],
  ['Updates are not configured. Configure the independent updater and machine token on the server.', notConfiguredReason],
  ['UPDATER_UNAVAILABLE', updaterUnavailableReason],
  ['The updater is unavailable. Check the updater service and configuration; an interrupted operation may require recovery.', updaterUnavailableReason],
  ['The updater is unavailable. Check the updater service and its configuration; do not retry an upgrade blindly.', updaterUnavailableReason],
  ['Rollback availability cannot be verified without the updater.', rollbackUnverifiedReason],
  ['ROLLBACK_UNSAFE', rollbackUnavailableReason],
  ['No compatible rollback is currently available. Cross-schema recovery requires separately reviewed manual recovery; database backups are never restored automatically.', rollbackUnavailableReason],
]);

function availabilityReason(reason: string | undefined, fallback: string): string {
  const value = reason?.trim();
  if (!value) return fallback;
  // Bridge versions may supply fixed English messages/codes or Chinese copy. Never expose an
  // unknown English availability explanation; release notes and operation logs remain untouched.
  return availabilityReasons.get(value) ?? (/[\u3400-\u9fff]/u.test(value) ? value : fallback);
}

function BuildDetails({ build }: { build: BuildInfo }) {
  return <dl className="grid gap-3 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
    <dt className="text-[var(--theme-text-muted)]">版本</dt><dd className="font-semibold">{build.version}</dd>
    <dt className="text-[var(--theme-text-muted)]">提交修订</dt><dd className="break-all font-mono text-xs">{build.revision}</dd>
    <dt className="text-[var(--theme-text-muted)]">构建时间</dt><dd>{build.builtAt ? <time dateTime={build.builtAt}>{build.builtAt}</time> : '未提供'}</dd>
    <dt className="text-[var(--theme-text-muted)]">数据库结构指纹</dt><dd className="break-all font-mono text-xs">{build.schemaFingerprint}</dd>
    <dt className="text-[var(--theme-text-muted)]">数据兼容代次</dt><dd>{build.dataEpoch ?? '未知'}</dd>
  </dl>;
}

function releaseLink(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

function OperationLog({ operation }: { operation: UpdateOperation }) {
  return <section className="card min-w-0 space-y-4 p-5" aria-label="更新操作日志">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="font-semibold">{operation.kind === 'upgrade' ? '升级' : '回滚'}操作 · {operation.targetVersion}</h3>
        <p className="mt-1 break-all font-mono text-xs text-[var(--theme-text-muted)]">{operation.id}</p>
      </div>
      <p role="status" className="text-sm">{operation.active ? '操作进行中' : '操作已停止'} · 阶段：<span>{operation.phase}</span></p>
    </header>
    <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-[var(--theme-text-muted)]">
      <p>开始：<time dateTime={operation.startedAt}>{operation.startedAt}</time></p>
      <p>最后更新：<time dateTime={operation.updatedAt}>{operation.updatedAt}</time></p>
    </div>
    <div role="log" aria-label="实时阶段日志" aria-live="polite" aria-relevant="additions text" tabIndex={0}
      className="max-h-80 overflow-auto rounded-md border border-surface-border p-3 text-sm">
      {operation.logs.length ? <ol className="space-y-3">{operation.logs.map((entry, index) => <li key={`${operation.id}-${index}`} className="space-y-1">
        <div className="flex flex-wrap gap-2 text-xs text-[var(--theme-text-muted)]">
          <time dateTime={entry.at}>{entry.at}</time><span>{entry.level === 'error' ? '错误' : '信息'}</span>
        </div>
        <p className="whitespace-pre-wrap break-words">{entry.message}</p>
      </li>)}</ol> : <p>尚无阶段日志，等待更新器报告。</p>}
    </div>
    {operation.error && <p role="alert" className="whitespace-pre-wrap break-words">{operation.error}</p>}
  </section>;
}

interface Confirmation { kind: UpdateKind; version: string; currentVersion: string; selection: string }

export function UpdatePanel() {
  const updates = useUpdates();
  const { status } = updates;
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  useEffect(() => { setConfirmation(null); setAcknowledged(false); }, [updates.adminToken, updates.userToken, updates.sessionEpoch]);
  const upgrade = !!status && hasUpgrade(status);
  const rollback = !!status && hasRollback(status);
  const recoveryReview = !!status && needsRecoveryReview(status);
  const beginConfirmation = (kind: UpdateKind) => {
    if (!status || updates.locked || !(kind === 'upgrade' ? upgrade : rollback)) return;
    const version = kind === 'upgrade' ? status.release!.version : status.rollback.version!;
    setAcknowledged(false);
    setConfirmation({ kind, version, currentVersion: status.current.version, selection: updateSelection(status, kind) });
  };
  const selectionChanged = !!confirmation && !!status && confirmation.selection !== updateSelection(status, confirmation.kind);
  const canConfirm = !!confirmation && !!status && !updates.locked && acknowledged && !selectionChanged;
  const confirm = () => {
    if (!canConfirm || !confirmation) return;
    updates.start(confirmation.kind, confirmation.version, confirmation.selection);
    setConfirmation(null);
  };
  const url = status?.release && releaseLink(status.release.url);

  return <section className="min-w-0 space-y-5 text-[var(--theme-text)]" aria-label="版本更新">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h2 className="text-2xl font-bold">版本更新</h2>
        <p className="mt-2 max-w-3xl text-sm text-[var(--theme-text-muted)]">发布检查不会自动升级。升级与兼容回滚需要管理员确认，应用将有短暂维护停机。</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-ghost flex items-center gap-2 px-3 py-2 text-sm" disabled={!!updates.busy || !updates.adminToken} onClick={updates.refresh}>
          <RefreshCw size={15} aria-hidden="true" className={updates.busy === 'read' ? 'animate-spin' : ''} />重新读取状态
        </button>
        <button type="button" className="btn-primary flex items-center gap-2 px-3 py-2 text-sm" disabled={updates.locked} onClick={updates.check}>
          <RefreshCw size={15} aria-hidden="true" className={updates.busy === 'check' ? 'animate-spin' : ''} />检查更新
        </button>
      </div>
    </header>

    {updates.message && <p role="alert" className="card p-4 text-sm">{updates.message}</p>}
    {updates.busy === 'check' && <p role="status">正在检查稳定发布…</p>}
    {updates.awaitingOperation && <p role="status" className="card p-4 text-sm">尚未确认操作是否已受理，请勿重复提交。正在只读查询更新器的持久化操作记录；如长期无法确认，请由部署管理员检查更新器。</p>}
    {status && !status.updater.configured && <aside className="card space-y-2 p-4 text-sm" aria-label="更新器配置说明">
      <h3 className="font-semibold">未配置独立更新器</h3>
      <p className="whitespace-pre-wrap break-words">{availabilityReason(status.updater.reason, notConfiguredReason)}</p>
      <p>本地开发不会显示虚构的正式发布版本。请由部署管理员按 Linux Docker Compose 安装文档配置独立更新器、可信发布源和服务端凭据，再重新读取状态；不要在浏览器中输入令牌或镜像地址。</p>
    </aside>}
    {status?.updater.configured && !status.updater.available && <p role="status" className="card whitespace-pre-wrap break-words p-4 text-sm">{availabilityReason(status.updater.reason, updaterUnavailableReason)}</p>}
    {status && (updates.connection === 'retrying' || !status.updater.available && status.updater.configured) && <p className="text-sm text-[var(--theme-text-muted)]">以下为最后已知状态，不代表操作已完成。恢复连接后将继续读取阶段日志。</p>}

    <section className="card min-w-0 space-y-4 p-5" aria-label="当前构建">
      <h3 className="font-semibold">当前构建</h3>
      {status ? <>
        {status.current.version === '0.0.0-dev' && <p className="text-sm text-[var(--theme-text-muted)]">本地开发构建</p>}
        <BuildDetails build={status.current} />
      </> : <p role="status" className="text-sm text-[var(--theme-text-muted)]">{updates.busy ? '正在读取当前构建…' : '尚未取得当前构建信息'}</p>}
    </section>

    <section className="card min-w-0 space-y-4 p-5" aria-label="稳定发布">
      <h3 className="font-semibold">稳定发布</h3>
      {status?.release ? <>
        <BuildDetails build={status.release} />
        <p className="text-sm">发布时间：<time dateTime={status.release.publishedAt}>{status.release.publishedAt}</time></p>
        <p className="break-all font-mono text-xs">{status.release.image}</p>
        {url && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-block text-sm underline underline-offset-4">查看发布页面</a>}
        <h4 className="text-sm font-semibold">发布说明</h4>
        <pre aria-label="发布说明" className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed">{status.release.notes || '此发布未提供说明。'}</pre>
        {!upgrade && !recoveryReview && <p className="text-sm text-[var(--theme-text-muted)]">此发布不是可升级的新稳定版本，不会执行降级或重复安装。</p>}
      </> : <p className="text-sm text-[var(--theme-text-muted)]">尚未取得发布信息</p>}
      {recoveryReview && <p role="status" className="text-sm">请先处理失败或中断的操作，确认维护与恢复状态后再升级；目前仅允许更新器确认可用的兼容回滚，或由部署管理员人工处理。</p>}
      <button type="button" className="btn-primary flex items-center gap-2 px-4 py-2 text-sm" disabled={updates.locked || !upgrade} onClick={() => beginConfirmation('upgrade')}>
        <Download size={15} aria-hidden="true" />升级版本
      </button>
    </section>

    <section className="card space-y-4 p-5" aria-label="兼容回滚">
      <h3 className="font-semibold">兼容回滚</h3>
      <p className="text-sm text-[var(--theme-text-muted)]">仅可回滚到更新器记录、数据库结构指纹与数据兼容代次均一致的上一版本；保留当前数据库，不会自动恢复数据库备份。跨数据库结构的失败升级需要单独审核的人工恢复。</p>
      {rollback && <p className="text-sm">可回滚版本：{status!.rollback.version}</p>}
      {status?.rollback.reason && <p className="whitespace-pre-wrap break-words text-sm">{availabilityReason(status.rollback.reason, status.updater.available ? '回滚仅在更新器确认兼容时可用。' : rollbackUnverifiedReason)}</p>}
      <button type="button" className="btn-ghost flex items-center gap-2 px-4 py-2 text-sm" disabled={updates.locked || !rollback} onClick={() => beginConfirmation('rollback')}>
        <RotateCcw size={15} aria-hidden="true" />回滚版本
      </button>
    </section>

    {status?.operation && <OperationLog operation={status.operation} />}

    <Dialog open={!!confirmation} onClose={() => setConfirmation(null)} size="sm"
      title={confirmation ? `确认${confirmation.kind === 'upgrade' ? '升级' : '回滚'}至 ${confirmation.version}` : undefined}
      footer={<div className="flex justify-end gap-3">
        <button type="button" className="btn-ghost px-4 py-2 text-sm" onClick={() => setConfirmation(null)}>取消</button>
        <button type="button" className="btn-primary px-4 py-2 text-sm" disabled={!canConfirm} onClick={confirm}>{confirmation?.kind === 'rollback' ? '确认回滚' : '确认升级'}</button>
      </div>}>
      {confirmation && <div className="space-y-4 p-5 text-sm">
        <p>将从 {confirmation.currentVersion} {confirmation.kind === 'upgrade' ? '升级' : '回滚'}至 {confirmation.version}。</p>
        <p>应用将进入维护模式，等待已有任务排空并短暂不可用。页面会自动恢复状态轮询，请勿重复提交操作。</p>
        <p>{confirmation.kind === 'upgrade'
          ? '更新器将校验镜像、备份并预演数据库迁移，再切换应用并验证健康状态。失败时可能继续保持维护；不会自动恢复数据库备份。'
          : '仅回退到记录的兼容镜像，保留当前数据库；不会自动恢复数据库备份。数据库结构不兼容时必须另行审核人工恢复。'}</p>
        <label className="flex cursor-pointer items-start gap-3">
          <input type="checkbox" className="mt-1" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />
          <span>我已了解维护停机与恢复限制</span>
        </label>
        {selectionChanged && <p role="alert">版本或运行状态已变化，请取消后重新确认。</p>}
        {updates.locked && <p role="status">正在读取状态、连接不可用或已有操作，暂不能提交。</p>}
      </div>}
    </Dialog>
  </section>;
}