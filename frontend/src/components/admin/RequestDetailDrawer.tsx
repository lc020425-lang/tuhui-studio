import { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, Clock3, Copy, ExternalLink, X, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import type { MonitorCallRecordView, MonitorMetricTone } from '../../api/monitor';
import { OverlayPortal } from '../common/OverlayPortal';

function toneBadgeClass(tone: MonitorMetricTone): string {
  switch (tone) {
    case 'success':
      return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30';
    case 'danger':
      return 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30';
    case 'warning':
      return 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30';
    case 'info':
      return 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30';
    default:
      return 'bg-black/5 text-[var(--theme-text-muted)] dark:bg-white/10 border-[var(--theme-border)]';
  }
}

export interface RequestDetailDrawerProps {
  open: boolean;
  record: MonitorCallRecordView | null;
  onClose: () => void;
}

/**
 * Slide-over request & stage timeline drawer modeled directly on chatgpt2api's
 * `RequestDetailDrawer` + `Monitor-CqljckPV.js` call detail drawer + `Logs-liFXCKue.js`.
 */
export function RequestDetailDrawer({ open, record, onClose }: RequestDetailDrawerProps) {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !record) return null;

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label}已复制`);
    } catch {
      toast.error('复制失败');
    }
  };

  return (
    <OverlayPortal>
      <div
        className="fixed inset-0 z-[130] flex justify-end bg-black/55 backdrop-blur-[2px]"
        onMouseDown={event => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <aside
          role="dialog"
          aria-modal="true"
          aria-label="请求详情"
          className="monitor-call-detail-drawer flex h-full w-full max-w-[44rem] flex-col overflow-hidden border-l bg-[var(--theme-panel)] shadow-2xl"
          style={{ borderColor: 'var(--theme-border)' }}
        >
          <header
            className="flex items-center justify-between border-b px-5 py-3.5"
            style={{ borderColor: 'var(--theme-border)' }}
          >
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
                请求详情
              </h2>
              {record.failure_code && (
                <span className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono text-[11px] text-rose-600 dark:text-rose-400">
                  {record.failure_code}
                </span>
              )}
              {record.upscaled && (
                <span className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-600 dark:text-sky-400">
                  Lanczos3 超分补齐
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="app-icon-button h-8 w-8 rounded-lg"
              aria-label="关闭请求详情"
            >
              <X size={16} />
            </button>
          </header>

          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {/* Summary Banner (matches .monitor-call-detail__summary) */}
            <section
              className="monitor-call-detail__summary flex flex-col justify-between gap-4 border-b pb-4 sm:flex-row sm:items-start"
              style={{ borderColor: 'var(--theme-border)' }}
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${toneBadgeClass(
                      record.presentation.status_tone,
                    )}`}
                  >
                    {record.status === 'completed' ? (
                      <CheckCircle2 size={12} />
                    ) : record.status === 'failed' ? (
                      <XCircle size={12} />
                    ) : (
                      <Clock3 size={12} className="animate-spin" />
                    )}
                    {record.presentation.status_label}
                  </span>
                  <span
                    className="rounded-md border px-2 py-0.5 font-mono text-xs"
                    style={{
                      borderColor: 'var(--theme-border)',
                      background: 'var(--theme-panel-muted)',
                      color: 'var(--theme-text)',
                    }}
                  >
                    {record.model || '-'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <p className="truncate font-mono text-xs" style={{ color: 'var(--theme-text)' }}>
                    {record.call_id}
                  </p>
                  <button
                    type="button"
                    onClick={() => void copyText(record.call_id, '调用 ID ')}
                    className="opacity-60 hover:opacity-100"
                    title="复制调用 ID"
                  >
                    <Copy size={12} />
                  </button>
                </div>
                <p className="text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                  {record.endpoint} · {record.provider_label} ({record.provider})
                </p>
              </div>

              <div className="monitor-call-detail__duration flex flex-col sm:items-end sm:text-right">
                <span className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                  总耗时
                </span>
                <strong className="text-xl font-bold tabular-nums" style={{ color: 'var(--theme-text)' }}>
                  {record.presentation.duration_text}
                </strong>
                <span className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                  {record.started_at} → {record.ended_at}
                </span>
              </div>
            </section>

            {/* 2x2 Facts Grid (matches .monitor-call-detail__facts) */}
            <section className="monitor-call-detail__facts grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div
                className="flex flex-col gap-1 rounded-xl p-3"
                style={{ background: 'var(--theme-panel-muted)' }}
              >
                <span className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                  用户 / 归属
                </span>
                <strong className="break-all text-xs font-semibold" style={{ color: 'var(--theme-text)' }}>
                  {record.user_label || '-'}
                </strong>
              </div>

              <div
                className="flex flex-col gap-1 rounded-xl p-3"
                style={{ background: 'var(--theme-panel-muted)' }}
              >
                <span className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                  渠道 / 出口
                </span>
                <strong className="break-all text-xs font-semibold" style={{ color: 'var(--theme-text)' }}>
                  {record.provider_label} · {record.presentation.egress_text}
                </strong>
              </div>

              <div
                className="flex flex-col gap-1 rounded-xl p-3"
                style={{ background: 'var(--theme-panel-muted)' }}
              >
                <span className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                  执行尝试
                </span>
                <strong className="text-xs font-semibold" style={{ color: 'var(--theme-text)' }}>
                  {record.presentation.account_attempt_text}
                  {record.status_code ? ` · HTTP ${record.status_code}` : ''}
                </strong>
              </div>

              <div
                className="flex flex-col gap-1 rounded-xl p-3"
                style={{ background: 'var(--theme-panel-muted)' }}
              >
                <span className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                  关键耗时
                </span>
                <strong className="break-words text-xs font-semibold" style={{ color: 'var(--theme-text)' }}>
                  {record.presentation.metric_digest}
                </strong>
              </div>
            </section>

            {/* Proportional Step Breakdown Bars (matches chatgpt2api Logs-liFXCKue.js timeline-breakdown) */}
            {record.stage_segments.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold" style={{ color: 'var(--theme-text)' }}>
                    步骤耗时
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                    按执行顺序展示，条形长度表示相对耗时
                  </span>
                </div>
                <div
                  className="space-y-2.5 rounded-xl border p-3.5"
                  style={{ borderColor: 'var(--theme-border)', background: 'var(--theme-panel-muted)' }}
                >
                  {record.stage_segments.map(seg => (
                    <div key={seg.key} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium" style={{ color: 'var(--theme-text)' }}>
                          {seg.label}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--theme-text-muted)' }}>
                          {seg.durationMs >= 1000
                            ? `${(seg.durationMs / 1000).toFixed(2)} s`
                            : `${seg.durationMs} ms`}{' '}
                          ({seg.percent}%)
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                        <div
                          className={`h-full rounded-full transition-all ${
                            seg.warning ? 'bg-amber-500' : 'bg-[var(--theme-primary)]'
                          }`}
                          style={{ width: `${seg.percent}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Stage Timeline (matches .monitor-call-timeline) */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold" style={{ color: 'var(--theme-text)' }}>
                  阶段时间线
                </span>
                <span
                  className="rounded-md border px-2 py-0.5 text-[11px]"
                  style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-subtle)' }}
                >
                  {record.timeline_events.length} 个阶段
                </span>
              </div>

              {record.timeline_events.length > 0 ? (
                <ol className="monitor-call-timeline space-y-0 pl-1">
                  {record.timeline_events.map((ev, index) => (
                    <li
                      key={`${ev.event}-${ev.time}-${index}`}
                      className="relative flex gap-3 pb-4 last:pb-0"
                    >
                      {index < record.timeline_events.length - 1 && (
                        <span
                          className="absolute bottom-0 left-[4px] top-3 w-px"
                          style={{ background: 'var(--theme-border)' }}
                        />
                      )}
                      <span
                        className="relative z-10 mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full border-2"
                        style={{
                          borderColor: 'var(--theme-panel)',
                          background: 'var(--theme-primary)',
                          boxShadow: '0 0 0 1px color-mix(in srgb, var(--theme-primary) 40%, transparent)',
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <strong className="text-xs font-semibold" style={{ color: 'var(--theme-text)' }}>
                            {ev.label || ev.event}
                          </strong>
                          <time className="font-mono text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                            {ev.time}
                          </time>
                        </div>
                        {ev.timing_text && ev.timing_text !== '-' && (
                          <p className="mt-0.5 font-mono text-[11px]" style={{ color: 'var(--theme-text-muted)' }}>
                            {ev.timing_text}
                          </p>
                        )}
                        {ev.detail_text && (
                          <p className="mt-0.5 break-words text-xs leading-5" style={{ color: 'var(--theme-text-subtle)' }}>
                            {ev.detail_text}
                          </p>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <div
                  className="rounded-xl border border-dashed p-4 text-center text-xs"
                  style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-subtle)' }}
                >
                  该请求没有保留可展示的阶段事件。
                </div>
              )}
            </section>

            {/* Prompt & Image Preview */}
            {(record.prompt_preview || record.image_url) && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold" style={{ color: 'var(--theme-text)' }}>
                    请求文本与结果预览
                  </span>
                  {record.prompt_preview && (
                    <button
                      type="button"
                      onClick={() => void copyText(record.prompt_preview, '提示词')}
                      className="flex items-center gap-1 text-[11px] opacity-70 hover:opacity-100"
                    >
                      <Copy size={11} />
                      复制提示词
                    </button>
                  )}
                </div>
                {record.prompt_preview && (
                  <div
                    className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border p-3 text-xs leading-5"
                    style={{
                      borderColor: 'var(--theme-border)',
                      background: 'var(--theme-panel-muted)',
                      color: 'var(--theme-text)',
                    }}
                  >
                    {record.prompt_preview}
                  </div>
                )}
                {record.image_url && (
                  <div
                    className="flex items-center justify-between gap-3 rounded-xl border p-3"
                    style={{ borderColor: 'var(--theme-border)', background: 'var(--theme-panel-muted)' }}
                  >
                    <img
                      src={record.image_url}
                      alt="生成结果预览"
                      className="h-20 w-20 rounded-lg object-cover"
                    />
                    <a
                      href={record.image_url}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-ghost flex items-center gap-1.5 px-3 py-1.5 text-xs"
                    >
                      <ExternalLink size={13} />
                      打开原图
                    </a>
                  </div>
                )}
              </section>
            )}

            {/* Failure / Error Diagnostics */}
            {(record.public_error || record.raw_error || record.presentation.error_text) && (
              <section className="space-y-2 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400">
                  <AlertTriangle size={14} />
                  <span>错误诊断详情</span>
                </div>
                {record.public_error && (
                  <div className="text-xs leading-5" style={{ color: 'var(--theme-text)' }}>
                    <span className="opacity-65">对外错误：</span>
                    {record.public_error}
                  </div>
                )}
                {(record.raw_error || record.presentation.error_text) && (
                  <div className="break-all rounded-lg bg-black/5 p-2.5 font-mono text-[11px] leading-5 dark:bg-white/5">
                    <span className="opacity-65">上游原始错误：</span>
                    {record.raw_error || record.presentation.error_text}
                  </div>
                )}
              </section>
            )}
          </div>
        </aside>
      </div>
    </OverlayPortal>
  );
}
