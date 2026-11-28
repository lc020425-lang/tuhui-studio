import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Activity, CheckCircle, Clock3, ChevronLeft, ChevronRight, Eye, Image, RefreshCw, Search, Trash2, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { deleteImage, deleteVideo, getLogs, type MonitorCallRecordView } from '../../api';
import { formatGenerationTimings } from '../common/GenerationFlow';
import type { GenerationTimings } from '../../lib/generationPhase';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { providerName } from './providerName';
import { RealtimeMonitorPanel } from './RealtimeMonitorPanel';
import { RequestDetailDrawer } from './RequestDetailDrawer';

interface Log {
  id: string;
  prompt: string;
  provider: string;
  status: string;
  duration: number;
  createdAt: string;
  thumbnailUrl?: string;
  imageUrl?: string;
  videoUrl?: string;
  kind?: 'image' | 'video';
  diagnostics?: string;
  error?: string | null;
  attempts?: number;
  width?: number;
  height?: number;
  model?: string;
  providerLabel?: string;
  userId?: string | null;
  username?: string | null;
  userDisplayName?: string | null;
}

interface ParsedDiagnostics {
  failure_code?: string;
  failure_scope?: string;
  error_type?: string;
  status_code?: number;
  retryable?: boolean;
  public_error?: string;
  raw_error?: string;
  phase?: string;
  attempt?: number;
  timings?: GenerationTimings;
  upscaled?: boolean;
}

function parseLogDiagnostics(log: Log): ParsedDiagnostics | null {
  if (!log.diagnostics) return null;
  try {
    const parsed = JSON.parse(log.diagnostics) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as ParsedDiagnostics) : null;
  } catch {
    return null;
  }
}

function phaseSummary(log: Log) {
  if (log.kind === 'video' || !log.diagnostics) return '';
  const parsed = parseLogDiagnostics(log);
  return formatGenerationTimings(parsed?.timings);
}

function formatMs(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function logToDrawerRecord(log: Log): MonitorCallRecordView {
  const diag = parseLogDiagnostics(log);
  const timings = diag?.timings || {};
  const durationMs = Math.max(0, log.duration || 0);
  const pLabel = providerName(log.provider, log.providerLabel);
  const userLabel = log.userDisplayName || log.username || '未记录用户';
  const attempt = diag?.attempt ?? log.attempts ?? 1;
  const createdTime = new Date(log.createdAt).toLocaleTimeString('zh-CN', { hour12: false });

  const reqMs = Math.max(0, timings.request ?? 0);
  const genMs = Math.max(0, timings.generate ?? 0);
  const dlMs = Math.max(0, timings.download ?? 0);
  const sumMs = Math.max(1, reqMs + genMs + dlMs || durationMs || 1);

  const stageSegments = [
    { key: 'request', label: '入口与准备', durationMs: reqMs, warn: 5_000 },
    { key: 'generate', label: '上游模型生成', durationMs: genMs, warn: 60_000 },
    { key: 'download', label: '结果处理与下载落盘', durationMs: dlMs, warn: 15_000 },
  ]
    .filter(s => s.durationMs > 0)
    .map(s => ({
      key: s.key,
      label: s.label,
      durationMs: s.durationMs,
      percent: Math.min(100, Math.max(2, Math.round((s.durationMs / sumMs) * 100))),
      warning: s.durationMs >= s.warn,
    }));

  const timelineEvents = [
    {
      event: 'request',
      label: '进入队列与请求准备',
      time: createdTime,
      timing_text: reqMs > 0 ? `耗时 ${formatMs(reqMs)}` : '已就绪',
      detail_text: `供应商：${pLabel} · 模型：${log.model || '未记录模型'}`,
    },
    {
      event: 'generate',
      label: log.kind === 'video' ? '调用上游视频生成接口' : '调用上游生图接口',
      time: createdTime,
      timing_text: genMs > 0 ? `耗时 ${formatMs(genMs)}` : `总耗时 ${formatMs(durationMs)}`,
      detail_text: attempt > 1 ? `经过 ${attempt} 次尝试` : '单次执行',
    },
  ];
  if (dlMs > 0 || log.status === 'completed') {
    timelineEvents.push({
      event: 'download',
      label: diag?.upscaled ? '结果处理、Lanczos3 超分与落盘' : '结果处理与本地归档落盘',
      time: createdTime,
      timing_text: dlMs > 0 ? `耗时 ${formatMs(dlMs)}` : '-',
      detail_text: log.imageUrl || log.videoUrl || '已完成存储落盘',
    });
  }

  return {
    call_id: log.id,
    endpoint: log.kind === 'video' ? '/api/videos' : '/api/generate',
    provider: log.provider,
    provider_label: pLabel,
    model: log.model || '未记录模型',
    user_label: userLabel,
    status: log.status === 'completed' ? 'completed' : log.status === 'failed' ? 'failed' : 'running',
    stage: log.status === 'completed' ? 'completed' : log.status === 'failed' ? 'failed' : 'generate',
    stage_label: log.status === 'completed' ? '已完成' : log.status === 'failed' ? '失败' : '生成中',
    started_at: createdTime,
    ended_at: createdTime,
    updated_at: createdTime,
    elapsed_ms: durationMs,
    duration_ms: durationMs,
    attempt,
    timings,
    failure_code: diag?.failure_code || diag?.error_type || null,
    failure_scope: diag?.failure_scope || null,
    status_code: diag?.status_code ?? null,
    retryable: Boolean(diag?.retryable),
    upscaled: Boolean(diag?.upscaled),
    public_error: diag?.public_error || log.error || null,
    raw_error: diag?.raw_error || log.error || null,
    prompt_preview: log.prompt || '',
    image_url: log.imageUrl || log.thumbnailUrl || null,
    presentation: {
      status_label: log.status === 'completed' ? '已完成' : log.status === 'failed' ? '失败' : '生成中',
      status_tone: log.status === 'completed' ? 'success' : log.status === 'failed' ? 'danger' : 'info',
      duration_text: durationMs ? `${(durationMs / 1000).toFixed(1)}s` : '—',
      metric_digest: phaseSummary(log) || (durationMs ? `总耗时 ${(durationMs / 1000).toFixed(1)}s` : '暂无分段埋点'),
      egress_text: log.provider.startsWith('custom-') ? '自定义兼容网关' : '内置渠道直连/代理',
      account_attempt_text: `第 ${attempt} 次尝试`,
      account_egress_text: `${userLabel} · ${pLabel}`,
      slow_metrics: [],
      slow_reason: '',
      error_text: diag?.raw_error || log.error || '',
    },
    timeline_events: timelineEvents,
    stage_segments: stageSegments,
  };
}

interface LogPage {
  items: Log[];
  page: number;
  total: number;
  totalPages: number;
}

export function LogsTab({
  active,
  view: controlledView,
  onViewChange,
}: {
  active: boolean;
  view?: 'logs' | 'monitor';
  onViewChange?: (view: 'logs' | 'monitor') => void;
}) {
  const [data, setData] = useState<LogPage>({ items: [], page: 1, total: 0, totalPages: 1 });
  const request = useAdminRequest('日志加载失败');
  const removal = useAdminRequest('日志删除失败');
  const [failedLog, setFailedLog] = useState<Log | null>(null);
  const [selectedLog, setSelectedLog] = useState<Log | null>(null);
  const [internalView, setInternalView] = useState<'logs' | 'monitor'>('logs');
  const view = controlledView ?? internalView;
  const selectView = (next: 'logs' | 'monitor') => {
    setInternalView(next);
    onViewChange?.(next);
  };
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'failed' | 'pending'>('all');
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video'>('all');
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const requestedPage = useRef(1);

  useEffect(() => {
    const trimmed = keyword.trim();
    const timer = window.setTimeout(() => setDebouncedKeyword(trimmed), trimmed ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const { run: runLogsRequest } = request;
  const fetchLogsPage = useCallback((
    page: number,
    query: { kind: 'all' | 'image' | 'video'; status: 'all' | 'completed' | 'failed' | 'pending'; q: string },
  ) => {
    requestedPage.current = page;
    const trimmed = query.q.trim();
    return runLogsRequest(() => getLogs({
      page,
      limit: 20,
      ...(query.kind !== 'all' ? { kind: query.kind } : {}),
      ...(query.status !== 'all' ? { status: query.status } : {}),
      ...(trimmed ? { q: trimmed } : {}),
    }), setData);
  }, [runLogsRequest]);

  const load = (
    page = data.page,
    overrides?: {
      kind?: 'all' | 'image' | 'video';
      status?: 'all' | 'completed' | 'failed' | 'pending';
      q?: string;
    },
  ) => fetchLogsPage(page, {
    kind: overrides?.kind ?? kindFilter,
    status: overrides?.status ?? statusFilter,
    q: overrides?.q ?? debouncedKeyword,
  });

  useEffect(() => {
    if (active && view === 'logs') void fetchLogsPage(1, { kind: kindFilter, status: statusFilter, q: debouncedKeyword });
  }, [active, view, kindFilter, statusFilter, debouncedKeyword, fetchLogsPage]);

  const remove = async (log: Log) => {
    setFailedLog(log);
    await removal.run(
      () => (log.kind === 'video' ? deleteVideo(log.id) : deleteImage(log.id)),
      () => {
        setFailedLog(null);
        toast.success('已删除');
        void load(data.items.length === 1 ? Math.max(1, data.page - 1) : data.page);
      },
    );
  };

  const pageStats = useMemo(() => {
    const items = data.items;
    return {
      total: items.length,
      success: items.filter(i => i.status === 'completed').length,
      failed: items.filter(i => i.status === 'failed').length,
      pending: items.filter(i => i.status !== 'completed' && i.status !== 'failed').length,
      images: items.filter(i => (i.kind || 'image') === 'image').length,
      videos: items.filter(i => i.kind === 'video').length,
    };
  }, [data.items]);

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return data.items.filter(log => {
      if (statusFilter === 'completed' && log.status !== 'completed') return false;
      if (statusFilter === 'failed' && log.status !== 'failed') return false;
      if (statusFilter === 'pending' && (log.status === 'completed' || log.status === 'failed')) return false;
      if (kindFilter !== 'all' && (log.kind || 'image') !== kindFilter) return false;
      if (!q) return true;
      return [
        log.id,
        log.prompt,
        log.provider,
        log.providerLabel,
        log.model,
        log.username,
        log.userDisplayName,
        log.error,
        log.diagnostics,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [data.items, statusFilter, kindFilter, keyword]);

  return (
    <motion.div initial={false} className="space-y-5">
      <div className="admin-page-heading">
        <div>
          <h2>监控与日志</h2>
          <p>
            {view === 'logs'
              ? '查看每次生成的结果与分段耗时，点击任意记录可打开阶段时间线与诊断抽屉。'
              : '观察进程内实时排队、渠道重试、上游生成与落盘指标；点击任意调用可查看阶段时间线。'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="segmented" role="group" aria-label="监控与日志视图">
            <button
              type="button"
              aria-pressed={view === 'logs'}
              onClick={() => selectView('logs')}
            >
              <Image size={14} />
              生成日志
            </button>
            <button
              type="button"
              aria-pressed={view === 'monitor'}
              onClick={() => selectView('monitor')}
            >
              <Activity size={14} />
              实时监控
            </button>
          </div>
          {view === 'logs' && (
            <button
              type="button"
              disabled={request.loading}
              onClick={() => void load()}
              className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium"
            >
              <RefreshCw size={13} className={request.loading ? 'animate-spin' : ''} />
              刷新日志
            </button>
          )}
        </div>
      </div>

      <RealtimeMonitorPanel open={active && view === 'monitor'} />

      {view === 'logs' && (
        <>
          {/* chatgpt2api Logs-style Summary Strip & Filter Bar */}
          <div className="card space-y-3 rounded-2xl p-4" style={{ borderColor: 'var(--theme-border)' }}>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: '本页总数', value: pageStats.total, meta: `总计 ${data.total} 条`, tone: 'text-[var(--theme-text)]' },
            { label: '本页成功', value: pageStats.success, meta: '已完成交付', tone: 'text-emerald-600 dark:text-emerald-400' },
            { label: '本页失败', value: pageStats.failed, meta: '含超时/拦截', tone: pageStats.failed ? 'text-rose-600 dark:text-rose-400' : 'text-[var(--theme-text)]' },
            { label: '排队/生成中', value: pageStats.pending, meta: '活跃执行中', tone: pageStats.pending ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--theme-text)]' },
            { label: '本页图片', value: pageStats.images, meta: '图像生成', tone: 'text-sky-600 dark:text-sky-400' },
            { label: '本页视频', value: pageStats.videos, meta: '视频生成', tone: 'text-violet-600 dark:text-violet-400' },
          ].map(cell => (
            <div
              key={cell.label}
              className="flex flex-col justify-center rounded-xl px-3 py-2.5"
              style={{ background: 'var(--theme-panel-muted)' }}
            >
              <span className="text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                {cell.label}
              </span>
              <strong className={`mt-1 text-base font-semibold tabular-nums ${cell.tone}`}>
                {cell.value}
              </strong>
              <span className="mt-0.5 text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                {cell.meta}
              </span>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: '全部状态' },
                { key: 'completed', label: '成功' },
                { key: 'failed', label: '只看失败' },
                { key: 'pending', label: '排队/生成中' },
              ] as const
            ).map(item => (
              <button
                key={item.key}
                type="button"
                onClick={() => setStatusFilter(item.key)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  statusFilter === item.key
                    ? 'border-[var(--theme-primary)] bg-[var(--theme-primary)]/10 text-[var(--theme-primary)]'
                    : 'border-[var(--theme-border)] text-[var(--theme-text-muted)]'
                }`}
              >
                {item.label}
              </button>
            ))}

            <div className="mx-1 h-4 w-px bg-[var(--theme-border)]" />

            {(
              [
                { key: 'all', label: '全部类型' },
                { key: 'image', label: '图片' },
                { key: 'video', label: '视频' },
              ] as const
            ).map(item => (
              <button
                key={item.key}
                type="button"
                onClick={() => setKindFilter(item.key)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  kindFilter === item.key
                    ? 'border-[var(--theme-primary)] bg-[var(--theme-primary)]/10 text-[var(--theme-primary)]'
                    : 'border-[var(--theme-border)] text-[var(--theme-text-muted)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div
            className="flex min-w-[15rem] items-center gap-2 rounded-full border px-3 py-1.5"
            style={{ borderColor: 'var(--theme-border)', background: 'var(--theme-bg)' }}
          >
            <Search size={13} className=" opacity-50" />
            <input
              type="text"
              value={keyword}
              onChange={event => setKeyword(event.target.value)}
              placeholder="搜索关键词、用户、模型、错误码"
              aria-label="搜索日志关键词"
              className="w-full bg-transparent text-xs outline-none"
              style={{ color: 'var(--theme-text)' }}
            />
          </div>
        </div>
      </div>

      <RequestFeedback request={request} label="生成日志" onRetry={() => void load(requestedPage.current)} />
      <RequestFeedback request={removal} label="日志删除" onRetry={failedLog ? () => void remove(failedLog) : undefined} />

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="admin-log-table w-full text-sm">
            <thead>
              <tr>
                {['类型', '提示词', '供应商 / 模型', '生成用户', '状态', '耗时', '时间', '操作'].map(text => (
                  <th key={text} scope="col">
                    {text}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredItems.map(log => (
                <tr
                  key={(log.kind || 'image') + '-' + log.id}
                  onClick={() => setSelectedLog(log)}
                  className="cursor-pointer transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
                >
                  <td>{log.kind === 'video' ? '视频' : '图片'}</td>
                  <td>
                    <div className="admin-log-prompt">
                      {log.kind === 'video'
                        ? log.videoUrl && <video src={log.videoUrl} muted playsInline preload="metadata" />
                        : (log.thumbnailUrl || log.imageUrl) && <img src={log.thumbnailUrl || log.imageUrl} alt="" />}
                      <span title={log.prompt}>{log.prompt}</span>
                    </div>
                  </td>
                  <td>
                    <div className="admin-log-supplier">
                      <strong title={providerName(log.provider, log.providerLabel) + ' / ' + log.provider}>
                        {providerName(log.provider, log.providerLabel)}
                      </strong>
                      <span title={log.model}>{log.model || '未记录模型'}</span>
                    </div>
                  </td>
                  <td>
                    <div className="admin-log-user" title={log.userId || undefined}>
                      <strong>{log.userDisplayName || log.username || '未记录用户'}</strong>
                      {log.userDisplayName && log.username && log.userDisplayName !== log.username && (
                        <span>@{log.username}</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <span
                      className={
                        'admin-log-status ' +
                        (log.status === 'completed' ? 'success' : log.status === 'failed' ? 'failed' : 'pending')
                      }
                    >
                      {log.status === 'completed' ? (
                        <CheckCircle size={12} />
                      ) : log.status === 'failed' ? (
                        <XCircle size={12} />
                      ) : (
                        <Clock3 size={12} />
                      )}
                      {log.status === 'completed'
                        ? '已完成'
                        : log.status === 'failed'
                          ? '失败'
                          : ['pending', 'queued'].includes(log.status)
                            ? '排队中'
                            : ['running', 'in_progress', 'processing'].includes(log.status)
                              ? '生成中'
                              : log.status}
                    </span>
                  </td>
                  <td>
                    <span className="admin-log-timings">
                      {phaseSummary(log) || (log.duration ? (log.duration / 1000).toFixed(1) + 's' : '—')}
                    </span>
                  </td>
                  <td>
                    <time className="admin-log-time" dateTime={log.createdAt}>
                      <span>{new Date(log.createdAt).toLocaleDateString('zh-CN')}</span>
                      <span>{new Date(log.createdAt).toLocaleTimeString('zh-CN', { hour12: false })}</span>
                    </time>
                  </td>
                  <td onClick={event => event.stopPropagation()}>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedLog(log)}
                        className="admin-log-delete"
                        title="查看阶段与诊断详情"
                        aria-label={'查看日志诊断详情 ' + log.id}
                      >
                        <Eye size={15} />
                      </button>
                      <button
                        type="button"
                        disabled={removal.loading}
                        onClick={() => void remove(log)}
                        className="admin-log-delete"
                        aria-label={'删除' + (log.kind === 'video' ? '视频' : '图片') + '日志 ' + log.id}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {!filteredItems.length && !request.loading && (
                <tr>
                  <td colSpan={8} className="admin-table-empty">
                    暂无日志
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {data.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-surface-border px-4 py-3 text-xs">
            <span>
              共 {data.total} 条，第 {data.page} / {data.totalPages} 页
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={request.loading || data.page <= 1}
                onClick={() => void load(data.page - 1)}
                className="btn-ghost p-1.5"
                aria-label="上一页"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                disabled={request.loading || data.page >= data.totalPages}
                onClick={() => void load(data.page + 1)}
                className="btn-ghost p-1.5"
                aria-label="下一页"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>

      <RequestDetailDrawer
        open={Boolean(selectedLog)}
        record={selectedLog ? logToDrawerRecord(selectedLog) : null}
        onClose={() => setSelectedLog(null)}
      />
        </>
      )}
    </motion.div>
  );
}
