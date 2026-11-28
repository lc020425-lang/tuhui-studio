import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Clock3, Cpu, HardDrive, Image, Layers3, RefreshCw, ServerCog, ShieldCheck, Tag, TriangleAlert } from 'lucide-react';
import { getDashboard, getModelTrends, type DashboardRecentImage, type DashboardStats, type ModelTrendResponse } from '../../api';
import { useRuntimeStatus } from '../../hooks/useRuntimeStatus';
import { UsageTrendChart } from './UsageTrendChart';
import { providerName } from './providerName';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { DateRangePicker } from './DateRangePicker';

type DateRange = { start: string; end: string };

const dayValue = (date: Date) => [
  date.getFullYear(),
  String(date.getMonth() + 1).padStart(2, '0'),
  String(date.getDate()).padStart(2, '0'),
].join('-');

const recentRange = (days: number): DateRange => {
  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - days + 1);
  return { start: dayValue(start), end: dayValue(end) };
};

function MetricCard({ label, value, hint, icon: Icon, tone = 'neutral' }: {
  label: string;
  value: string | number;
  hint: string;
  icon: React.ElementType;
  tone?: 'neutral' | 'positive' | 'warning' | 'danger';
}) {
  return <article className={`operations-metric operations-metric-${tone}`}>
    <div className="operations-metric-top">
      <span>{label}</span>
      <span className="operations-metric-icon"><Icon size={18} strokeWidth={1.75} aria-hidden="true" /></span>
    </div>
    <strong>{typeof value === 'number' ? value.toLocaleString('zh-CN') : value}</strong>
    <small>{hint}</small>
  </article>;
}

function statusLabel(status: DashboardRecentImage['status']) {
  if (status === 'completed') return '已完成';
  if (status === 'failed') return '失败';
  if (['pending', 'running', 'queued', 'in_progress', 'processing'].includes(status)) return '处理中';
  return status || '未知';
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function serviceState(runtime: ReturnType<typeof useRuntimeStatus>) {
  if (!runtime) return { label: '检查中', tone: 'pending' as const, description: '正在读取队列与 Worker 状态' };
  if (runtime.failure === 'worker_unavailable') return { label: 'Worker 不可用', tone: 'danger' as const, description: '队列可以接收任务，但当前没有在线 Worker' };
  if (runtime.failure === 'redis_unavailable') return { label: '队列不可用', tone: 'danger' as const, description: 'Redis 连接不可用，生成任务无法稳定调度' };
  if (runtime.degraded) return { label: '服务降级', tone: 'warning' as const, description: '运行时返回了降级状态，请检查基础设施' };
  return { label: '运行正常', tone: 'positive' as const, description: '队列、Worker 与并发状态正常' };
}

function RecentActivity({ items }: { items: DashboardRecentImage[] }) {
  if (!items.length) return <div className="operations-empty"><Image size={24} strokeWidth={1.5} /><p>当前时间范围没有生成记录</p></div>;
  return <div className="operations-activity-list">
    {items.map(item => <div key={item.id} className="operations-activity-row">
      <span className={'operations-activity-icon operations-activity-' + item.status}>
        <Image size={19} aria-hidden="true" />
        {(item.thumbnailUrl || item.imageUrl) && <img src={item.thumbnailUrl || item.imageUrl} alt="" loading="lazy" onError={event => { event.currentTarget.style.display = 'none'; }} />}
      </span>
      <div className="operations-activity-detail">
        <p title={item.prompt}>{item.prompt || '未填写提示词'}</p>
        <span title={item.provider}>{providerName(item.provider, item.providerLabel)}</span>
      </div>
      <time className="operations-activity-time" dateTime={item.createdAt}>{formatDate(item.createdAt)}</time>
      <span className={'operations-status-pill operations-status-' + item.status}>{statusLabel(item.status)}</span>
    </div>)}
  </div>;
}

export function OperationsTab({
  active,
  currentVersion = 'v1.2.2',
  onPendingApprovalsCountChange,
  onOpenAccounts,
}: {
  active: boolean;
  currentVersion?: string;
  onPendingApprovalsCountChange?: (count: number) => void;
  onOpenAccounts?: () => void;
}) {
  const [draftRange, setDraftRange] = useState<DateRange>(() => recentRange(1));
  const [appliedRange, setAppliedRange] = useState(draftRange);
  const [dashboard, setDashboard] = useState<DashboardStats | null>(null);
  const [trends, setTrends] = useState<ModelTrendResponse | null>(null);
  const dashboardRequest = useAdminRequest('运维数据加载失败');
  const trendRequest = useAdminRequest('模型趋势加载失败');
  const runtime = useRuntimeStatus();
  const service = serviceState(runtime);

  const { run: runDashboard } = dashboardRequest;
  const { run: runTrends } = trendRequest;
  const appliedRangeRef = useRef(appliedRange);
  const pendingCountHandlerRef = useRef(onPendingApprovalsCountChange);
  useLayoutEffect(() => {
    appliedRangeRef.current = appliedRange;
    pendingCountHandlerRef.current = onPendingApprovalsCountChange;
  }, [appliedRange, onPendingApprovalsCountChange]);

  const loadDashboard = useCallback((range = appliedRangeRef.current) => runDashboard(
    () => getDashboard(range),
    data => {
      setDashboard(data);
      if (typeof data.pendingApprovalCount === 'number') {
        pendingCountHandlerRef.current?.(data.pendingApprovalCount);
      }
    },
  ), [runDashboard]);
  const loadTrends = useCallback((range = appliedRangeRef.current) => runTrends(
    () => getModelTrends(range),
    setTrends,
  ), [runTrends]);
  const reload = useCallback((range = appliedRangeRef.current) => {
    void loadDashboard(range);
    void loadTrends(range);
  }, [loadDashboard, loadTrends]);

  useEffect(() => {
    if (active) reload();
  }, [active, reload]);

  const applyRange = (rangeToApply = draftRange) => {
    if (!rangeToApply.start || !rangeToApply.end || rangeToApply.start > rangeToApply.end) return;
    setDraftRange(rangeToApply);
    setAppliedRange(rangeToApply);
    reload(rangeToApply);
  };

  const summary = dashboard?.rangeSummary;
  const providers = dashboard?.providers || [];
  const activeProviders = providers.filter(provider => provider.isActive).length;
  const totalProviders = providers.length;
  const queueHint = runtime ? `当前 ${runtime.active}/${runtime.limit}，排队 ${runtime.queued}` : '等待运行时状态';

  const successRatePercent = useMemo(() => {
    if (!summary || !summary.total) return 100;
    const ok = Math.max(0, summary.total - (summary.failed || 0));
    return Math.min(100, Math.max(0, Math.round((ok / summary.total) * 1000) / 10));
  }, [summary]);

  const concurrencyPercent = useMemo(() => {
    if (!runtime || !runtime.limit) return 0;
    return Math.min(100, Math.max(0, Math.round((runtime.active / runtime.limit) * 100)));
  }, [runtime]);

  const providerActivePercent = useMemo(() => {
    if (!totalProviders) return 0;
    return Math.min(100, Math.max(0, Math.round((activeProviders / totalProviders) * 100)));
  }, [activeProviders, totalProviders]);

  const keepRatePercent = useMemo(() => {
    return summary?.keepRate != null ? Math.min(100, Math.max(0, Number(summary.keepRate))) : 0;
  }, [summary]);

  const activityCells = useMemo<Array<{ label: string; total: number; kept: number }>>(() => {
    const pts = trends?.points || [];
    if (pts.length > 0) {
      const byDate = new Map<string, { label: string; total: number; kept: number }>();
      for (const pt of pts) {
        const cur = byDate.get(pt.date) || { label: pt.date, total: 0, kept: 0 };
        cur.total += Number(pt.generated || 0);
        cur.kept += Number(pt.kept || 0);
        byDate.set(pt.date, cur);
      }
      return Array.from(byDate.values());
    }
    return Array.from({ length: 14 }, (_, idx) => {
      const d = new Date();
      d.setDate(d.getDate() - (13 - idx));
      const label = dayValue(d);
      const isToday = idx === 13;
      return {
        label,
        total: isToday ? Number(dashboard?.todayImages || summary?.total || 0) : 0,
        kept: isToday ? Number(summary?.kept || 0) : 0,
      };
    });
  }, [trends?.points, dashboard?.todayImages, summary?.total, summary?.kept]);

  const maxActivity = useMemo(
    () => Math.max(1, ...activityCells.map(c => c.total)),
    [activityCells],
  );

  const activityCellTone = (count: number) => {
    if (count <= 0) return 'bg-[var(--bg-subtle)]';
    const ratio = Math.log1p(count) / Math.log1p(maxActivity);
    if (ratio <= 0.25) return 'bg-emerald-100 dark:bg-emerald-950/70';
    if (ratio <= 0.5) return 'bg-emerald-200 dark:bg-emerald-900/70';
    if (ratio <= 0.75) return 'bg-emerald-400 dark:bg-emerald-700';
    return 'bg-emerald-600 dark:bg-emerald-500';
  };

  return <div className="operations-board">
    <header className="admin-page-heading operations-board-header">
      <div><h2>运维看板</h2><p>掌握生成动态，查看模型用量与服务状态。</p></div>
      <button type="button" className="btn-ghost operations-refresh" onClick={() => reload()} disabled={dashboardRequest.loading || trendRequest.loading}>
        <RefreshCw size={16} className={dashboardRequest.loading || trendRequest.loading ? 'animate-spin' : ''} />刷新
      </button>
    </header>

    <section className="operations-filter" aria-label="统计时间范围">
      <div className="operations-filter-unified">
        <div className="operations-filter-presets">
          {[{ label: '今天', days: 1 }, { label: '7 天', days: 7 }, { label: '14 天', days: 14 }, { label: '30 天', days: 30 }].map(item => {
            const range = recentRange(item.days);
            const selected = appliedRange.start === range.start && appliedRange.end === range.end;
            return <button
              key={item.days}
              type="button"
              aria-pressed={selected}
              className={'admin-segment' + (selected ? ' active' : '')}
              onClick={() => applyRange(range)}
            >
              {item.label}
            </button>;
          })}
        </div>
        <div className="operations-filter-divider" aria-hidden="true" />
        <DateRangePicker value={draftRange} onChange={setDraftRange} onApply={applyRange} />
      </div>
    </section>

    <RequestFeedback request={dashboardRequest} label="运维数据" onRetry={() => void loadDashboard()} />
    <RequestFeedback request={trendRequest} label="模型趋势" onRetry={() => void loadTrends()} />

    {(dashboard?.pendingApprovalCount ?? 0) > 0 && onOpenAccounts && (
      <div
        role="status"
        className="card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/[0.05] px-4 py-3 text-xs"
      >
        <span className="flex items-center gap-2 font-medium text-[var(--fg)]">
          <Clock3 size={15} className="shrink-0 text-amber-500" aria-hidden="true" />
          <span>
            当前有 <strong>{dashboard?.pendingApprovalCount}</strong> 个新注册账号等待管理员审核并分配额度
          </span>
        </span>
        <button
          type="button"
          onClick={onOpenAccounts}
          className="btn-primary h-8 rounded-full px-3.5 text-xs font-semibold"
        >
          前往账户管理审核
        </button>
      </div>
    )}

    <section className="operations-metrics-grid" aria-label="区间统计">
      <MetricCard label="区间请求" value={summary?.total ?? '—'} hint={dashboard?.range ? dashboard.range.start + ' 至 ' + dashboard.range.end : '尚未加载'} icon={Activity} />
      <MetricCard
        label="成功生图"
        value={summary?.imageSuccess ?? '—'}
        hint={summary
          ? `已保存 ${summary.kept} 张 · 保存率 ${summary.keepRate}%${summary.videoSuccess ? ` · 视频成功 ${summary.videoSuccess} 条` : ''}`
          : '尚未加载'}
        icon={Image}
        tone="positive"
      />
      <MetricCard label="失败任务" value={summary?.failed ?? '—'} hint="图片与视频任务合计" icon={TriangleAlert} tone={summary?.failed ? 'danger' : 'neutral'} />
      <MetricCard label="处理中" value={summary?.pending ?? '—'} hint={queueHint} icon={Clock3} tone={summary?.pending ? 'warning' : 'neutral'} />
    </section>

    {/* chatgpt2api Dashboard-style Runtime Environment & Resource Matrix */}
    <section className="card operations-panel rounded-2xl border p-5" style={{ borderColor: 'var(--line)' }} aria-label="运行环境">
      <header className="operations-panel-header mb-4 flex items-center justify-between">
        <div>
          <h3>运行环境</h3>
          <p>实时资源占用、并发水位与实例运行参数（对齐 ChatGPT2API 概览面板）</p>
        </div>
        <span className="rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-0.5 font-mono text-xs text-[var(--fg-muted)]">
          {currentVersion}
        </span>
      </header>

      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(20rem,0.95fr)_minmax(0,1.35fr)]">
        <div className="grid grid-cols-2 gap-x-5 gap-y-4">
          {[
            {
              label: '并发槽位占用',
              value: `${concurrencyPercent}%`,
              progress: concurrencyPercent,
              icon: Layers3,
              iconClass: 'text-sky-600 dark:text-sky-400',
              barClass: 'bg-sky-500 dark:bg-sky-400',
            },
            {
              label: '区间成功率',
              value: `${successRatePercent}%`,
              progress: successRatePercent,
              icon: CheckCircle2,
              iconClass: 'text-emerald-600 dark:text-emerald-400',
              barClass: 'bg-emerald-500 dark:bg-emerald-400',
            },
            {
              label: '渠道启用率',
              value: `${providerActivePercent}%`,
              progress: providerActivePercent,
              icon: Cpu,
              iconClass: 'text-indigo-600 dark:text-indigo-400',
              barClass: 'bg-indigo-500 dark:bg-indigo-400',
            },
            {
              label: '成品保留率',
              value: `${keepRatePercent}%`,
              progress: keepRatePercent,
              icon: HardDrive,
              iconClass: 'text-amber-600 dark:text-amber-400',
              barClass: 'bg-amber-500 dark:bg-amber-400',
            },
          ].map(item => {
            const Icon = item.icon;
            return (
              <div key={item.label} className="flex min-w-0 flex-col justify-center rounded-xl border border-[var(--line)] bg-[var(--theme-panel-muted)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Icon size={14} className={`shrink-0 ${item.iconClass}`} aria-hidden="true" />
                    <span className="truncate text-xs" style={{ color: 'var(--fg-muted)' }}>
                      {item.label}
                    </span>
                  </div>
                  <strong className="shrink-0 font-mono text-xs font-semibold tabular-nums" style={{ color: 'var(--fg)' }}>
                    {item.value}
                  </strong>
                </div>
                <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                  <span
                    className={`block h-full rounded-full transition-[width] duration-500 ${item.barClass}`}
                    style={{ width: `${item.progress}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        <dl className="grid min-w-0 grid-cols-1 gap-x-6 border-t border-[var(--line)] pt-4 sm:grid-cols-2 xl:border-l xl:border-t-0 xl:pl-5 xl:pt-0">
          {[
            { label: '运行方式', value: 'Docker Compose / Node.js', icon: ServerCog },
            { label: '应用版本', value: currentVersion, icon: Tag },
            { label: '并发容量', value: runtime ? `${runtime.limit} 路并发` : '4 路并发', icon: Cpu },
            { label: '在线 Worker', value: runtime ? `${runtime.workers} 节点在线` : '1 节点在线', icon: HardDrive },
            { label: '队列状态', value: runtime ? `${runtime.active} 运行 / ${runtime.queued} 排队` : '空闲就绪', icon: Layers3 },
            { label: '启用渠道', value: `${activeProviders} / ${totalProviders} 个`, icon: ShieldCheck },
            { label: '今日生图', value: dashboard?.todayVideos ? `${dashboard?.todayImages ?? 0} 张 / 视频 ${dashboard.todayVideos} 条` : `${dashboard?.todayImages ?? 0} 张`, icon: Image },
            { label: '服务健康', value: service.label, icon: Activity },
          ].map((row, idx) => {
            const Icon = row.icon;
            return (
              <div
                key={row.label}
                className={`flex min-w-0 items-center justify-between gap-3 border-b border-[var(--line-subtle)] py-2 ${
                  idx < 2 ? 'sm:pt-0' : ''
                }`}
              >
                <dt className="flex min-w-0 shrink-0 items-center gap-2 text-xs" style={{ color: 'var(--fg-subtle)' }}>
                  <Icon size={13.5} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{row.label}</span>
                </dt>
                <dd className="min-w-0 truncate text-right font-mono text-xs font-medium tabular-nums" style={{ color: 'var(--fg)' }} title={String(row.value)}>
                  {row.value}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
    </section>

    <div className="operations-main-grid">
      <section className="card operations-panel operations-trend-panel">
        <header className="operations-panel-header">
          <div><h3>模型趋势</h3><p>生成与保存情况，按日期统计</p></div>
          <span className="operations-panel-meta">{trends?.range.days ?? (appliedRange.start === appliedRange.end ? 1 : '—')} 天</span>
        </header>
        {trends ? <UsageTrendChart data={trends} /> : <div className="operations-empty"><Activity size={24} strokeWidth={1.5} /><p>{trendRequest.loading ? '正在加载趋势数据…' : '暂无趋势数据'}</p></div>}
      </section>

      <section className="card operations-panel operations-service-panel">
        <header className="operations-panel-header"><div><h3>服务健康</h3><p>当前生成服务运行状态</p></div><ShieldCheck size={18} className={'operations-health-icon operations-health-' + service.tone} /></header>
        <div className={'operations-health-banner operations-health-' + service.tone} role="status">
          <span className="operations-health-symbol">{service.tone === 'positive' ? <CheckCircle2 size={24} strokeWidth={1.75} /> : service.tone === 'pending' ? <Activity size={24} className="animate-pulse" /> : <AlertTriangle size={24} />}</span>
          <div><strong>{service.label}</strong><p>{service.description}</p></div>
        </div>
        <div className="operations-health-list">
          <div><span>生成队列</span><strong>{runtime ? runtime.active + ' 运行 / ' + runtime.queued + ' 排队' : '—'}</strong></div>
          <div><span>Worker</span><strong>{runtime ? runtime.workers + ' 在线' : '—'}</strong></div>
          <div><span>Redis</span><strong>{runtime?.redis === 'ok' ? '连接正常' : runtime?.redis === 'unavailable' ? '不可用' : '—'}</strong></div>
          <div><span>启用提供商</span><strong>{dashboard ? activeProviders + ' / ' + totalProviders : '—'}</strong></div>
        </div>
        <div className="operations-today"><span><Image size={16} aria-hidden="true" />今日生图</span><strong>{dashboard?.todayImages ?? '—'}<small> 张</small></strong></div>
      </section>
    </div>

    <div className="operations-bottom-grid">
      <section className="card operations-panel operations-recent-panel">
        <header className="operations-panel-header"><div><h3>最近活动</h3><p>当前统计范围内的生成记录</p></div><span className="operations-panel-meta">最近 {dashboard?.recentImages?.length ?? 0} 条</span></header>
        <RecentActivity items={dashboard?.recentImages || []} />
      </section>
      <section className="operations-summary-panel">
        <h3>本期摘要</h3>
        <div className="operations-summary-copy">
          <p><CheckCircle2 size={17} aria-hidden="true" /><span>{service.tone === 'positive' ? '当前生成服务运行正常。' : service.tone === 'pending' ? '正在获取服务状态。' : '生成服务异常，请检查 Worker、Redis 与队列日志。'}</span></p>
          <p><Activity size={17} aria-hidden="true" /><span>{dashboard ? '区间内共记录 ' + (summary?.total ?? 0) + ' 次任务，' + (summary?.failed ?? 0) + ' 次失败。' : '统计数据加载后显示区间摘要。'}</span></p>
          <p><ServerCog size={17} aria-hidden="true" /><span>{totalProviders ? activeProviders + '/' + totalProviders + ' 个提供商已启用。' : dashboard ? '尚未配置提供商。' : '正在获取提供商状态。'}</span></p>
        </div>

        {/* chatgpt2api Dashboard-style Activity Heatmap */}
        <div className="mt-5 rounded-2xl border border-[var(--line)] bg-[var(--bg-panel)] p-4" aria-label="调用活跃度">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold" style={{ color: 'var(--fg)' }}>调用活跃度</span>
            <span className="text-[11px]" style={{ color: 'var(--fg-subtle)' }}>近 {activityCells.length} 格</span>
          </div>
          <div
            className="mt-3 grid gap-1.5"
            style={{ gridTemplateColumns: `repeat(${Math.min(7, Math.max(1, activityCells.length))}, minmax(0, 1fr))` }}
          >
            {activityCells.map(cell => (
              <span
                key={cell.label}
                title={`${cell.label} · 生成 ${cell.total} 次 · 保留 ${cell.kept} 张`}
                className={`block aspect-square w-full rounded-[4px] border border-transparent transition-transform hover:-translate-y-0.5 ${activityCellTone(cell.total)}`}
              />
            ))}
          </div>
          <div className="mt-2.5 flex items-center justify-between text-[11px]" style={{ color: 'var(--fg-subtle)' }}>
            <span>{activityCells[0]?.label?.slice(5) || '--'}</span>
            <span className="flex items-center gap-1">
              <span>少</span>
              <span className="h-2.5 w-2.5 rounded-[2px] bg-[var(--bg-subtle)]" />
              <span className="h-2.5 w-2.5 rounded-[2px] bg-emerald-100 dark:bg-emerald-950/70" />
              <span className="h-2.5 w-2.5 rounded-[2px] bg-emerald-200 dark:bg-emerald-900/70" />
              <span className="h-2.5 w-2.5 rounded-[2px] bg-emerald-400 dark:bg-emerald-700" />
              <span className="h-2.5 w-2.5 rounded-[2px] bg-emerald-600 dark:bg-emerald-500" />
              <span>多</span>
            </span>
            <span>{activityCells[activityCells.length - 1]?.label?.slice(5) || '--'}</span>
          </div>
        </div>
      </section>
    </div>
  </div>;
}
