import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Clock3, Pause, Play, RefreshCw } from 'lucide-react';
import {
  getRealtimeMonitorSnapshot,
  type MonitorCallRecordView,
  type MonitorMetricTone,
  type RealtimeMonitorSnapshotView,
} from '../../api';
import { RequestDetailDrawer } from './RequestDetailDrawer';

const REFRESH_STORAGE_KEY = 'chatgpt2api_monitor_refresh_interval_secs';
const DEFAULT_INTERVAL_SECS = 5;

function readSavedIntervalSecs(): number {
  try {
    const raw = Number(window.localStorage.getItem(REFRESH_STORAGE_KEY) || DEFAULT_INTERVAL_SECS);
    return Number.isFinite(raw) ? Math.min(300, Math.max(1, Math.round(raw))) : DEFAULT_INTERVAL_SECS;
  } catch {
    return DEFAULT_INTERVAL_SECS;
  }
}

function toneTextClass(tone: MonitorMetricTone, value: string | number): string {
  if (value === '-' || value === '—') return 'text-[var(--theme-text-subtle)]';
  switch (tone) {
    case 'success':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'danger':
      return 'text-rose-600 dark:text-rose-400';
    case 'warning':
      return 'text-amber-600 dark:text-amber-400';
    case 'info':
      return 'text-sky-600 dark:text-sky-400';
    default:
      return 'text-[var(--theme-text)]';
  }
}

function statusPillClass(tone: MonitorMetricTone): string {
  switch (tone) {
    case 'success':
      return 'border-emerald-500/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
    case 'danger':
      return 'border-rose-500/30 bg-rose-500/15 text-rose-600 dark:text-rose-400';
    case 'warning':
      return 'border-amber-500/30 bg-amber-500/15 text-amber-600 dark:text-amber-400';
    case 'info':
      return 'border-sky-500/30 bg-sky-500/15 text-sky-600 dark:text-sky-400';
    default:
      return 'border-[var(--theme-border)] bg-[var(--theme-panel-muted)] text-[var(--theme-text-muted)]';
  }
}

function shortCallId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

/**
 * Full chatgpt2api-style Realtime Monitor view (`Monitor-CqljckPV.js` + `Monitor-D_azQj1Z.css`).
 * Features:
 * - Auto-refresh timer (configurable 1-300s interval persisted to localStorage, pause/resume)
 * - 2x2 grid of 4 Diagnostic Metric Group cards (8 metric cells each = 32 live diagnostic cells)
 * - Segmented detail panel with `活跃请求`, `最近完成`, and `慢请求` (2-column slow diagnostic cards)
 * - Slide-over `RequestDetailDrawer` with proportional step bars & vertical stage timeline on click
 */
export function RealtimeMonitorPanel({ open = true }: { open?: boolean }) {
  const [snapshot, setSnapshot] = useState<RealtimeMonitorSnapshotView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [intervalSecs, setIntervalSecs] = useState<number>(readSavedIntervalSecs);
  const [detailTab, setDetailTab] = useState<'active' | 'recent' | 'slow'>('recent');
  const [selectedRecord, setSelectedRecord] = useState<MonitorCallRecordView | null>(null);

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const data = await getRealtimeMonitorSnapshot();
      setSnapshot(data);
      setSelectedRecord(current => {
        if (!current) return null;
        const updated =
          data.active?.find(r => r.call_id === current.call_id)
          || data.recent?.find(r => r.call_id === current.call_id);
        return updated || current;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '实时监控加载失败');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void refresh(false);
    });
    return () => { cancelled = true; };
  }, [open, refresh]);

  useEffect(() => {
    if (!open || !autoRefresh) return undefined;
    const ms = Math.min(300, Math.max(1, intervalSecs)) * 1000;
    const timer = window.setInterval(() => {
      void refresh(true);
    }, ms);
    return () => window.clearInterval(timer);
  }, [open, autoRefresh, intervalSecs, refresh]);

  const updateInterval = (value: number) => {
    const clamped = Number.isFinite(value) ? Math.min(300, Math.max(1, Math.round(value))) : DEFAULT_INTERVAL_SECS;
    setIntervalSecs(clamped);
    try {
      window.localStorage.setItem(REFRESH_STORAGE_KEY, String(clamped));
    } catch {
      /* ignore storage errors */
    }
  };

  const activeRows = useMemo(() => snapshot?.active || [], [snapshot?.active]);
  const recentRows = useMemo(() => snapshot?.recent || [], [snapshot?.recent]);
  const slowRows = useMemo(() => snapshot?.slow || [], [snapshot?.slow]);
  const diagnosticGroups = useMemo(() => snapshot?.diagnostic_groups || [], [snapshot?.diagnostic_groups]);

  if (!open) return null;

  return (
    <div className="monitor-page space-y-5" aria-label="实时监控面板">
      {/* Top Overview Panel (.monitor-overview-panel) */}
      <section
        className="monitor-overview-panel card space-y-4 p-4 sm:p-5"
        style={{ borderColor: 'var(--theme-border)' }}
      >
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Activity size={17} className="text-[var(--theme-primary)]" />
              <h2 className="text-base font-semibold" style={{ color: 'var(--theme-text)' }}>
                实时监控
              </h2>
            </div>
            <p className="mt-1 text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
              进程内实时窗口，用于观察入口排队、代理出口、渠道重试、上游生成和下载落盘；点击任意调用可查看阶段时间线。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className="rounded-full border px-3 py-1"
              style={{
                borderColor: 'var(--theme-border)',
                background: 'var(--theme-panel-muted)',
                color: 'var(--theme-text-muted)',
              }}
            >
              最近更新：{snapshot?.updated_at || '未获取'}
            </span>

            <span
              className={`rounded-full border px-3 py-1 font-medium ${
                autoRefresh
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
              }`}
            >
              {autoRefresh ? '自动刷新' : '已暂停'}
            </span>

            <label
              className="flex items-center gap-1.5 rounded-full border px-3 py-0.5"
              style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-muted)' }}
            >
              <span className="whitespace-nowrap">间隔</span>
              <input
                type="number"
                aria-label="自动刷新间隔秒数"
                min={1}
                max={300}
                step={1}
                value={intervalSecs}
                onChange={event => updateInterval(Number(event.target.value))}
                className="w-12 bg-transparent text-center font-semibold tabular-nums outline-none"
                style={{ color: 'var(--theme-text)' }}
              />
              <span className="whitespace-nowrap">秒</span>
            </label>

            <button
              type="button"
              disabled={loading}
              onClick={() => void refresh(false)}
              className="btn-ghost flex h-7 items-center gap-1.5 rounded-full px-3 text-xs"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              {loading ? '刷新中...' : '立即刷新'}
            </button>

            <button
              type="button"
              onClick={() => setAutoRefresh(v => !v)}
              className="btn-ghost flex h-7 items-center gap-1.5 rounded-full px-3 text-xs"
            >
              {autoRefresh ? <Pause size={12} /> : <Play size={12} />}
              {autoRefresh ? '暂停刷新' : '继续刷新'}
            </button>
          </div>
        </header>

        {error && (
          <div role="alert" className="alert alert-danger flex items-center gap-2 text-xs">
            <AlertTriangle size={14} />
            <span>实时监控加载失败：{error}</span>
          </div>
        )}

        {/* 2x2 Grid of Diagnostic Metric Groups (.monitor-metric-group / .monitor-metric-cell) */}
        {diagnosticGroups.length > 0 && (
          <div className="grid gap-3 xl:grid-cols-2">
            {diagnosticGroups.map(group => (
              <div
                key={group.key}
                className="monitor-metric-group rounded-2xl border p-3.5"
                style={{
                  borderColor: 'var(--theme-border)',
                  background: 'var(--theme-bg)',
                }}
              >
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
                    {group.title}
                  </p>
                  <p className="text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                    {group.meta}
                  </p>
                </div>

                <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                  {group.items.map(cell => (
                    <div
                      key={`${group.key}-${cell.key}`}
                      className="monitor-metric-cell flex min-h-[4.5rem] min-w-0 flex-col justify-center rounded-xl px-3 py-2.5"
                      style={{ background: 'var(--theme-panel-muted)' }}
                    >
                      <p className="text-xs leading-4" style={{ color: 'var(--theme-text-subtle)' }}>
                        {cell.label}
                      </p>
                      <p
                        className={`mt-1 text-base font-semibold leading-none tabular-nums ${toneTextClass(
                          cell.tone,
                          cell.value,
                        )}`}
                      >
                        {cell.value}
                      </p>
                      {cell.meta && (
                        <p
                          className="mt-1 break-words text-[11px] leading-4"
                          style={{ color: 'var(--theme-text-subtle)' }}
                        >
                          {cell.meta}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Bottom Detail Panel (.monitor-detail-panel) */}
      {snapshot && (
        <section
          className="monitor-detail-panel card overflow-hidden"
          style={{ borderColor: 'var(--theme-border)' }}
        >
          <div
            className="monitor-detail-tabs flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
            style={{ borderColor: 'var(--theme-border)' }}
          >
            <div
              role="tablist"
              aria-label="实时监控明细"
              className="inline-flex rounded-lg border p-0.5"
              style={{ borderColor: 'var(--theme-border)', background: 'var(--theme-panel-muted)' }}
            >
              {[
                { key: 'active' as const, label: '活跃请求', count: activeRows.length },
                { key: 'recent' as const, label: '最近完成', count: recentRows.length },
                { key: 'slow' as const, label: '慢请求', count: slowRows.length },
              ].map(tab => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={detailTab === tab.key}
                  onClick={() => setDetailTab(tab.key)}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    detailTab === tab.key
                      ? 'bg-[var(--theme-primary)] text-white shadow-sm'
                      : 'text-[var(--theme-text-muted)] hover:text-[var(--theme-text)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[10px] tabular-nums ${
                      detailTab === tab.key ? 'bg-white/20 text-white' : 'bg-black/5 dark:bg-white/10'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className="rounded-md border px-2 py-0.5"
                style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-subtle)' }}
              >
                当前并发 {activeRows.length} / {snapshot.concurrencyLimit ?? 4}
              </span>
              <span
                className="rounded-md border px-2 py-0.5"
                style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-subtle)' }}
              >
                入口排队 P95 {snapshot.entry_queue_text || '-'}
              </span>
              <span
                className="rounded-md border px-2 py-0.5"
                style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-subtle)' }}
              >
                {snapshot.completed_window_text || '窗口 0 / 120'}
              </span>
            </div>
          </div>

          {/* Tab 1: Active Requests */}
          {detailTab === 'active' && (
            <div className="monitor-detail-section">
              <div className="monitor-detail-header flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div>
                  <h3 className="text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
                    活跃请求
                  </h3>
                  <p className="mt-0.5 text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                    正在运行的生图与视频请求，按进入时间排序。
                  </p>
                </div>
                {snapshot.active_stage_items && snapshot.active_stage_items.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {snapshot.active_stage_items.map(item => (
                      <span key={item.label} className="badge badge-accent text-xs">
                        {item.label} {item.count}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="admin-log-table monitor-table w-full text-xs">
                  <thead>
                    <tr>
                      {['请求', '模型', '阶段', '已耗时', '关键耗时', '出口', '用户 / 渠道'].map(col => (
                        <th key={col} scope="col">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {activeRows.map(row => (
                      <tr
                        key={row.call_id}
                        tabIndex={0}
                        onClick={() => setSelectedRecord(row)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setSelectedRecord(row);
                          }
                        }}
                        className="cursor-pointer transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
                      >
                        <td>
                          <p className="flex items-center gap-1.5 font-mono text-xs font-medium">
                            <span>{shortCallId(row.call_id)}</span>
                            <span className="rounded bg-black/5 px-1.5 py-0.5 font-sans text-[10px] font-medium dark:bg-white/10">
                              {row.endpoint === '/api/videos' ? '视频' : '图片'}
                            </span>
                          </p>
                          <p className="mt-0.5 text-[11px] opacity-60">{row.started_at}</p>
                        </td>
                        <td className="font-medium">{row.model}</td>
                        <td>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusPillClass(
                              row.presentation.status_tone,
                            )}`}
                          >
                            <Clock3 size={11} className="animate-spin" />
                            {row.stage_label}
                          </span>
                        </td>
                        <td className="font-mono font-semibold tabular-nums">{row.presentation.duration_text}</td>
                        <td className="opacity-75">{row.presentation.metric_digest}</td>
                        <td className="opacity-75">{row.presentation.egress_text}</td>
                        <td>{row.presentation.account_egress_text}</td>
                      </tr>
                    ))}
                    {activeRows.length === 0 && (
                      <tr>
                        <td colSpan={7} className="admin-table-empty py-10 text-center">
                          <div className="font-medium">暂无活跃请求</div>
                          <div className="mt-1 text-xs opacity-60">
                            发起生图请求后，这里会实时展示运行中的调用与所处阶段。
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Tab 2: Recent Completed Calls */}
          {detailTab === 'recent' && (
            <div className="monitor-detail-section">
              <div className="monitor-detail-header flex items-center justify-between gap-2 px-4 py-3">
                <div>
                  <h3 className="text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
                    最近完成
                  </h3>
                  <p className="mt-0.5 text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                    最近完成的生图与视频调用，点击任意行可展开阶段时间线与诊断详情抽屉。
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="admin-log-table monitor-table w-full text-xs">
                  <thead>
                    <tr>
                      {['请求', '状态', '模型', '总耗时', '关键耗时', '用户 / 渠道'].map(col => (
                        <th key={col} scope="col">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {recentRows.map(row => (
                      <tr
                        key={`recent-${row.call_id}-${row.ended_at}`}
                        tabIndex={0}
                        onClick={() => setSelectedRecord(row)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setSelectedRecord(row);
                          }
                        }}
                        className="cursor-pointer transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
                      >
                        <td>
                          <p className="flex items-center gap-1.5 font-mono text-xs font-medium">
                            <span>{shortCallId(row.call_id)}</span>
                            <span className="rounded bg-black/5 px-1.5 py-0.5 font-sans text-[10px] font-medium dark:bg-white/10">
                              {row.endpoint === '/api/videos' ? '视频' : '图片'}
                            </span>
                          </p>
                          <p className="mt-0.5 text-[11px] opacity-60">{row.ended_at}</p>
                        </td>
                        <td>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusPillClass(
                              row.presentation.status_tone,
                            )}`}
                          >
                            {row.presentation.status_label}
                          </span>
                        </td>
                        <td className="max-w-[14rem] truncate font-medium" title={row.model}>
                          {row.model}
                        </td>
                        <td className="font-mono font-semibold tabular-nums">{row.presentation.duration_text}</td>
                        <td className="max-w-[18rem] break-words opacity-80">{row.presentation.metric_digest}</td>
                        <td>{row.presentation.account_egress_text}</td>
                      </tr>
                    ))}
                    {recentRows.length === 0 && (
                      <tr>
                        <td colSpan={6} className="admin-table-empty py-10 text-center">
                          <div className="font-medium">暂无完成记录</div>
                          <div className="mt-1 text-xs opacity-60">当前窗口还没有已完成的图片调用记录。</div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Tab 3: Slow / Bottleneck Requests (2-column card grid matching MonitorSlowCard) */}
          {detailTab === 'slow' && (
            <div className="monitor-detail-section">
              <div className="monitor-detail-header px-4 py-3">
                <h3 className="text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
                  慢请求与异常瓶颈
                </h3>
                <p className="mt-0.5 text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                  按入口排队、上游生成、重试次数与总耗时综合排序，点击卡片可查看阶段瓶颈拆解。
                </p>
              </div>

              {slowRows.length > 0 ? (
                <div className="monitor-detail-card-list grid gap-3 px-4 pb-4 sm:grid-cols-2">
                  {slowRows.map(row => (
                    <button
                      key={`slow-${row.call_id}-${row.ended_at}`}
                      type="button"
                      onClick={() => setSelectedRecord(row)}
                      className="w-full rounded-2xl border p-3.5 text-left transition-colors hover:border-[var(--theme-primary)]"
                      style={{
                        borderColor: 'var(--theme-border)',
                        background: 'var(--theme-bg)',
                      }}
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
                            {row.model}{' '}
                            <span className="font-mono text-xs font-normal opacity-60">
                              {shortCallId(row.call_id)}
                            </span>
                          </p>
                          <p className="mt-0.5 text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                            {row.provider_label} · {row.endpoint}
                          </p>
                        </div>
                        <span
                          className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 font-mono text-xs font-semibold ${statusPillClass(
                            row.presentation.status_tone,
                          )}`}
                        >
                          {row.presentation.duration_text}
                        </span>
                      </div>

                      <div className="mt-3 grid auto-rows-fr grid-cols-2 gap-2 text-xs">
                        {row.presentation.slow_metrics.map(metric => (
                          <span
                            key={`${row.call_id}-${metric.key}`}
                            className={`flex min-h-8 min-w-0 items-center justify-between rounded-xl px-2.5 py-1 ${
                              metric.important
                                ? 'bg-[var(--theme-primary)]/12 font-semibold text-[var(--theme-primary)]'
                                : 'bg-[var(--theme-panel-muted)] text-[var(--theme-text-muted)]'
                            }`}
                          >
                            <span>{metric.label}</span>
                            <span className="font-mono tabular-nums">{metric.value_text}</span>
                          </span>
                        ))}
                      </div>

                      {row.presentation.slow_reason && (
                        <p className="mt-2.5 text-xs leading-5" style={{ color: 'var(--theme-text-muted)' }}>
                          {row.presentation.slow_reason}
                        </p>
                      )}
                      {row.presentation.error_text && (
                        <p className="mt-1 line-clamp-2 text-xs leading-5 text-rose-600 dark:text-rose-400">
                          {row.presentation.error_text}
                        </p>
                      )}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="px-4 pb-8 pt-4 text-center text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                  窗口内没有慢请求或异常记录。
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <RequestDetailDrawer
        open={Boolean(selectedRecord)}
        record={selectedRecord}
        onClose={() => setSelectedRecord(null)}
      />
    </div>
  );
}
