import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock3, Minus, X, XCircle } from 'lucide-react';
import { OverlayPortal } from '../common/OverlayPortal';
import type { RepoUpdateTaskEventView, RepoUpdateTaskTone } from '../../api/repoUpdates';

export interface OperationSummaryItem {
  key: string;
  label: string;
  value: string | number;
  tone?: RepoUpdateTaskTone;
}

export interface OperationProgressDrawerProps {
  open: boolean;
  title: string;
  subtitle?: string;
  total?: number;
  current?: number;
  percent?: number;
  statusLabel?: string;
  error?: string;
  busy?: boolean;
  tone?: RepoUpdateTaskTone;
  events: RepoUpdateTaskEventView[];
  summaryItems?: OperationSummaryItem[];
  onClose: () => void;
}

function toneBadgeClass(tone: RepoUpdateTaskTone): string {
  switch (tone) {
    case 'success':
      return 'border-emerald-500/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
    case 'danger':
      return 'border-rose-500/30 bg-rose-500/15 text-rose-600 dark:text-rose-400';
    case 'warning':
      return 'border-amber-500/30 bg-amber-500/15 text-amber-600 dark:text-amber-400';
    default:
      return 'border-sky-500/30 bg-sky-500/15 text-sky-600 dark:text-sky-400';
  }
}

function toneValueClass(tone?: RepoUpdateTaskTone): string {
  switch (tone) {
    case 'success':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'danger':
      return 'text-rose-600 dark:text-rose-400';
    case 'warning':
      return 'text-amber-600 dark:text-amber-400';
    default:
      return 'text-[var(--fg)]';
  }
}

function formatEventTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * 1:1 recreation of chatgpt2api's `OperationProgressDrawer` (`OperationProgressDrawer-BhNmFzxn.js` + `OperationProgressDrawer-DPkzTSKw.css`).
 * Supports minimizing into a right-edge floating dock (`ui-side-dock`) while an operation runs.
 */
export function OperationProgressDrawer({
  open,
  title,
  subtitle = '',
  total = 6,
  current = 0,
  percent,
  statusLabel = '处理中',
  error = '',
  busy = false,
  tone = 'info',
  events,
  summaryItems = [],
  onClose,
}: OperationProgressDrawerProps) {
  const [minimized, setMinimized] = useState(false);
  const [prevOpen, setPrevOpen] = useState(open);
  const listRef = useRef<HTMLOListElement | null>(null);
  const dockId = useId();

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) setMinimized(false);
  }

  const computedPercent = useMemo(() => {
    if (typeof percent === 'number' && Number.isFinite(percent)) {
      return Math.min(100, Math.max(0, Math.round(percent)));
    }
    if (total > 0) {
      return Math.min(100, Math.max(0, Math.round((current / total) * 100)));
    }
    return busy ? 0 : 100;
  }, [percent, total, current, busy]);

  const effectiveTone: RepoUpdateTaskTone = error ? 'danger' : tone;

  const metrics = useMemo<OperationSummaryItem[]>(() => {
    if (summaryItems.length > 0) {
      return [
        ...summaryItems,
        { key: 'processed', label: '已完成步数', value: `${current} / ${total}` },
        { key: 'percent', label: '当前进度', value: `${computedPercent}%`, tone: effectiveTone },
      ];
    }
    return [
      { key: 'processed', label: '已处理', value: current },
      { key: 'remaining', label: '待处理', value: Math.max(0, total - current) },
      { key: 'total', label: '总数', value: total },
    ];
  }, [summaryItems, current, total, computedPercent, effectiveTone]);

  useEffect(() => {
    if (!open || minimized) return;
    const node = listRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [events.length, open, minimized, busy]);

  if (!open) return null;

  return (
    <OverlayPortal>
      {/* Expanded Slide-over Drawer */}
      {!minimized && (
        <div className="pointer-events-none fixed inset-0 z-[135] flex justify-end p-2 sm:p-4">
          <aside
            role="region"
            aria-label={title}
            className="operation-progress-drawer pointer-events-auto flex h-full w-full max-w-[30rem] flex-col overflow-hidden rounded-2xl border bg-[var(--bg-panel)] shadow-2xl"
            style={{ borderColor: 'var(--line)' }}
          >
            {/* Header */}
            <header
              className="operation-progress-header flex items-start justify-between gap-3 border-b px-4 py-3.5"
              style={{ borderColor: 'var(--line)' }}
            >
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <p className="truncate text-sm font-semibold" style={{ color: 'var(--fg)' }}>
                    {title}
                  </p>
                  <span
                    className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${toneBadgeClass(
                      effectiveTone,
                    )}`}
                  >
                    {statusLabel}
                  </span>
                </div>
                {subtitle && (
                  <p className="mt-1 truncate text-xs" style={{ color: 'var(--fg-subtle)' }}>
                    {subtitle}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setMinimized(true)}
                  className="app-icon-button h-7 w-7 rounded-lg"
                  aria-label="收起任务面板"
                  title="收起为右侧悬浮条"
                >
                  <Minus size={15} />
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  className="app-icon-button h-7 w-7 rounded-lg disabled:opacity-40"
                  aria-label={busy ? '任务运行中，暂时无法关闭' : '关闭任务记录'}
                  title={busy ? '任务运行中，可先点击左侧按钮收起面板' : '关闭任务记录'}
                >
                  <X size={15} />
                </button>
              </div>
            </header>

            {/* Progress Bar & Metrics Strip */}
            <section
              aria-label="任务进度"
              className="operation-progress-summary border-b px-4 py-3.5"
              style={{ borderColor: 'var(--line)' }}
            >
              <div
                role="progressbar"
                aria-label={`${title}进度`}
                aria-valuenow={computedPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
              >
                <div
                  className={`h-full rounded-full transition-[width] duration-300 ${
                    effectiveTone === 'danger'
                      ? 'bg-rose-500'
                      : effectiveTone === 'success'
                        ? 'bg-emerald-500'
                        : 'bg-[var(--theme-primary)]'
                  }`}
                  style={{ width: `${computedPercent}%` }}
                />
              </div>

              <div
                className="operation-progress-metrics mt-3.5 grid grid-cols-2 overflow-hidden rounded-xl border sm:grid-cols-4"
                style={{
                  borderColor: 'var(--line)',
                  background: 'var(--theme-panel-muted)',
                }}
              >
                {metrics.map((item, index) => (
                  <div
                    key={item.key}
                    className={`flex min-w-0 flex-col gap-0.5 px-3 py-2.5 ${
                      index > 0 ? 'border-l border-[var(--line)]' : ''
                    }`}
                  >
                    <span className="truncate text-[11px]" style={{ color: 'var(--fg-subtle)' }}>
                      {item.label}
                    </span>
                    <strong className={`truncate text-sm font-semibold tabular-nums ${toneValueClass(item.tone)}`}>
                      {item.value}
                    </strong>
                  </div>
                ))}
              </div>
            </section>

            {/* Live Event Stream */}
            <section aria-label="任务记录" className="operation-progress-events flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between gap-3 px-4 pb-2 pt-3">
                <p className="text-xs font-semibold" style={{ color: 'var(--fg)' }}>
                  任务记录
                </p>
                <span className="text-[11px] tabular-nums" style={{ color: 'var(--fg-subtle)' }}>
                  {events.length} 条
                </span>
              </div>

              <ol
                ref={listRef}
                aria-live="polite"
                className="flex-1 space-y-0 overflow-y-auto px-4 pb-4 pt-1"
              >
                {events.length === 0 ? (
                  <li className="py-8 text-center text-xs" style={{ color: 'var(--fg-subtle)' }}>
                    {busy ? '等待任务记录...' : '暂无任务记录'}
                  </li>
                ) : (
                  events.map((ev, idx) => {
                    const isLast = idx === events.length - 1;
                    return (
                      <li key={ev.id} className="relative flex gap-2.5 py-2">
                        {!isLast && (
                          <span
                            aria-hidden="true"
                            className="absolute bottom-[-6px] left-[8px] top-[26px] w-px bg-[var(--line)]"
                          />
                        )}
                        <span
                          className={`relative z-[1] mt-0.5 inline-flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full bg-[var(--bg-panel)] ${
                            ev.tone === 'success'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : ev.tone === 'danger'
                                ? 'text-rose-600 dark:text-rose-400'
                                : ev.tone === 'warning'
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-[var(--theme-primary)]'
                          }`}
                        >
                          {ev.tone === 'success' ? (
                            <CheckCircle2 size={14} />
                          ) : ev.tone === 'danger' ? (
                            <XCircle size={14} />
                          ) : ev.tone === 'warning' ? (
                            <AlertTriangle size={14} />
                          ) : (
                            <Clock3 size={14} className={busy && isLast ? 'animate-spin' : ''} />
                          )}
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-baseline justify-between gap-3">
                            <p className="truncate text-xs font-semibold" style={{ color: 'var(--fg)' }}>
                              {ev.label}
                            </p>
                            <time
                              dateTime={ev.timestamp}
                              className="shrink-0 font-mono text-[10px] tabular-nums"
                              style={{ color: 'var(--fg-subtle)' }}
                            >
                              {formatEventTime(ev.timestamp)}
                            </time>
                          </div>
                          <p
                            className={`mt-0.5 break-words text-xs leading-5 ${
                              ev.tone === 'danger'
                                ? 'text-rose-600 dark:text-rose-400'
                                : ev.tone === 'warning'
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-[var(--fg-muted)]'
                            }`}
                          >
                            {ev.message}
                          </p>
                        </div>
                      </li>
                    );
                  })
                )}
              </ol>
            </section>
          </aside>
        </div>
      )}

      {/* Minimized Floating Side Dock (matches chatgpt2api .ui-side-dock) */}
      {minimized && (
        <button
          type="button"
          onClick={() => setMinimized(false)}
          aria-label="展开任务面板"
          aria-describedby={dockId}
          className="fixed right-0 top-24 z-[135] grid w-60 gap-1.5 rounded-l-2xl border border-r-0 bg-[var(--bg-panel)]/95 px-3.5 py-2.5 text-left shadow-xl backdrop-blur-md transition-colors hover:bg-[var(--bg-subtle)]"
          style={{ borderColor: 'var(--line)' }}
        >
          <span className="flex min-w-0 items-center justify-between gap-2 text-xs">
            <span className="truncate font-semibold" style={{ color: 'var(--fg)' }}>
              {title}
            </span>
            <strong className="shrink-0 font-mono text-[11px] tabular-nums" style={{ color: 'var(--theme-primary)' }}>
              {computedPercent}%
            </strong>
          </span>
          <span id={dockId} className="truncate text-[11px]" style={{ color: 'var(--fg-subtle)' }}>
            {statusLabel}
            {subtitle ? ` · ${subtitle}` : ''}
          </span>
          <span className="block h-1 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]" aria-hidden="true">
            <span
              className="block h-full rounded-full bg-[var(--theme-primary)] transition-[width] duration-200"
              style={{ width: `${computedPercent}%` }}
            />
          </span>
        </button>
      )}
    </OverlayPortal>
  );
}
