import { readableProviderName } from '../../services/providerLabels';
import {
  buildMetricDigest,
  buildStageSegments,
  computePercentileSummary,
  formatMonitorMs,
  stageLabelForPhase,
  type ActiveGenerationCallView,
  type CompletedGenerationCallView,
  type MonitorCallRecordView,
  type MonitorDiagnosticGroupView,
  type MonitorDiagnosticItemView,
  type MonitorMetricTone,
  type MonitorSlowMetricPillView,
  type MonitorTaskPhase,
  type MonitorTimelineEventView,
  type RealtimeMonitorSnapshotView,
} from './monitor.view';

interface ActiveCallState {
  id: string;
  endpoint: string;
  provider: string;
  providerLabel?: string;
  model: string;
  userLabel?: string;
  promptPreview?: string;
  egressLabel?: string;
  phase: MonitorTaskPhase;
  attempt: number;
  startedAtMs: number;
  events: MonitorTimelineEventView[];
}

export interface CompletedCallSeed {
  id: string;
  endpoint?: string;
  provider: string;
  providerLabel?: string;
  model: string;
  userLabel?: string;
  promptPreview?: string;
  imageUrl?: string | null;
  outputUrl?: string | null;
  status: 'completed' | 'failed';
  durationMs: number;
  attempt?: number;
  timings?: Partial<Record<'request' | 'generate' | 'download', number>>;
  failureCode?: string | null;
  failureScope?: string | null;
  statusCode?: number | null;
  retryable?: boolean;
  upscaled?: boolean;
  publicError?: string | null;
  rawError?: string | null;
  startedAt?: string;
  finishedAt?: string;
}

const MAX_RECENT_CALLS = 120;

function diagItem(
  key: string,
  label: string,
  value: string | number,
  meta: string,
  tone: MonitorMetricTone = 'muted',
): MonitorDiagnosticItemView {
  return { key, label, value, meta, tone };
}

function formatTimeShort(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

function buildRecordFromCompleted(seed: CompletedCallSeed): MonitorCallRecordView {
  const finishedAt = seed.finishedAt || new Date().toISOString();
  const durationMs = Math.max(0, Math.round(seed.durationMs || 0));
  const startedAt =
    seed.startedAt || new Date(Math.max(0, new Date(finishedAt).getTime() - durationMs)).toISOString();
  const timings = seed.timings || {};
  const providerLabel = readableProviderName(seed.provider, seed.providerLabel);
  const statusTone: MonitorMetricTone = seed.status === 'completed' ? 'success' : 'danger';
  const statusLabel = seed.status === 'completed' ? '成功' : '失败';
  const durationText = formatMonitorMs(durationMs);
  const metricDigest = buildMetricDigest(timings);
  const attempt = Math.max(1, seed.attempt ?? 1);
  const egressText = seed.provider.startsWith('custom-') ? '自定义兼容网关' : '内置渠道直连/代理';
  const userLabel = seed.userLabel || '系统用户';

  const slowMetrics: MonitorSlowMetricPillView[] = [
    {
      key: 'request',
      label: '入口准备',
      value_text: formatMonitorMs(timings.request),
      important: (timings.request ?? 0) >= 3_000,
    },
    {
      key: 'generate',
      label: '上游生成',
      value_text: formatMonitorMs(timings.generate ?? durationMs),
      important: (timings.generate ?? durationMs) >= 30_000,
    },
    {
      key: 'download',
      label: '下载落盘',
      value_text: formatMonitorMs(timings.download),
      important: (timings.download ?? 0) >= 5_000,
    },
    {
      key: 'attempt',
      label: '执行尝试',
      value_text: `${attempt} 次`,
      important: attempt > 1,
    },
  ];

  const endpoint = seed.endpoint || '/api/generate';
  const isVideo = endpoint === '/api/videos';
  const outputFile = seed.outputUrl ?? seed.imageUrl ?? null;

  const slowReasons: string[] = [];
  if (durationMs >= 120_000) slowReasons.push('总耗时超过 120 秒');
  if ((timings.generate ?? 0) >= 45_000) slowReasons.push('主要耗时集中在上游模型生成阶段');
  if ((timings.download ?? 0) >= 8_000) slowReasons.push(isVideo ? '结果视频下载落盘耗时较高' : '结果图片拉取或转码落盘耗时较高');
  if (attempt > 1) slowReasons.push(`经过 ${attempt} 次重试`);

  const timelineEvents: MonitorTimelineEventView[] = [
    {
      event: 'request',
      label: '进入队列与准备参数',
      time: formatTimeShort(startedAt),
      timing_text: typeof timings.request === 'number' ? `耗时 ${formatMonitorMs(timings.request)}` : '已就绪',
      detail_text: `渠道：${providerLabel} · 模型：${seed.model}`,
    },
    {
      event: 'generate',
      label: isVideo ? '调用上游视频生成接口' : '调用上游生图接口',
      time: formatTimeShort(startedAt),
      timing_text:
        typeof timings.generate === 'number'
          ? `耗时 ${formatMonitorMs(timings.generate)}`
          : `总耗时 ${durationText}`,
      detail_text: attempt > 1 ? `第 ${attempt} 次尝试` : '首次尝试直接执行',
    },
  ];

  if (typeof timings.download === 'number' || seed.status === 'completed') {
    timelineEvents.push({
      event: 'download',
      label: seed.upscaled ? '结果处理、Lanczos3 超分与落盘' : '结果处理与本地归档落盘',
      time: formatTimeShort(finishedAt),
      timing_text: typeof timings.download === 'number' ? `耗时 ${formatMonitorMs(timings.download)}` : '-',
      detail_text: outputFile ? `输出文件：${outputFile}` : '已完成存储落盘',
    });
  }

  timelineEvents.push({
    event: seed.status,
    label: seed.status === 'completed' ? '请求完成' : `请求失败${seed.failureCode ? ` (${seed.failureCode})` : ''}`,
    time: formatTimeShort(finishedAt),
    timing_text: `总耗时 ${durationText}`,
    detail_text:
      seed.status === 'failed'
        ? seed.publicError || seed.rawError || '执行失败'
        : isVideo
          ? '视频结果已就绪并通知工作台'
          : '生图结果已就绪并通知工作台',
  });

  return {
    call_id: seed.id,
    endpoint,
    provider: seed.provider,
    provider_label: providerLabel,
    model: seed.model,
    user_label: userLabel,
    status: seed.status,
    stage: seed.status,
    stage_label: stageLabelForPhase(seed.status),
    started_at: formatTimeShort(startedAt),
    ended_at: formatTimeShort(finishedAt),
    updated_at: formatTimeShort(finishedAt),
    elapsed_ms: durationMs,
    duration_ms: durationMs,
    attempt,
    timings,
    failure_code: seed.failureCode || null,
    failure_scope: seed.failureScope || null,
    status_code: seed.statusCode ?? null,
    retryable: Boolean(seed.retryable),
    upscaled: Boolean(seed.upscaled),
    public_error: seed.publicError || null,
    raw_error: seed.rawError || null,
    prompt_preview: seed.promptPreview || '',
    image_url: seed.imageUrl || null,
    presentation: {
      status_label: statusLabel,
      status_tone: statusTone,
      duration_text: durationText,
      metric_digest: metricDigest,
      egress_text: egressText,
      account_attempt_text: `第 ${attempt} 次尝试`,
      account_egress_text: `${userLabel} · ${providerLabel}`,
      slow_metrics: slowMetrics,
      slow_reason: slowReasons.join('；') || '上游生成耗时占主导',
      error_text: seed.publicError || seed.rawError || '',
    },
    timeline_events: timelineEvents,
    stage_segments: buildStageSegments(timings, durationMs),
  };
}

/**
 * In-memory ring-buffer realtime monitor modeled directly on chatgpt2api's
 * `RealtimeMonitorService` + `monitor_view.py`.
 */
export class RealtimeMonitorService {
  private readonly activeCalls = new Map<string, ActiveCallState>();
  private readonly recentRecords: MonitorCallRecordView[] = [];
  private concurrencyLimit = 4;

  setConcurrencyLimit(limit: number): void {
    if (Number.isInteger(limit) && limit > 0) {
      this.concurrencyLimit = limit;
    }
  }

  recordStart(input: {
    startedAtMs?: number;
    id: string;
    endpoint?: string;
    provider: string;
    providerLabel?: string;
    model: string;
    userLabel?: string;
    promptPreview?: string;
    attempt?: number;
  }): void {
    const nowIso = new Date(input.startedAtMs ?? Date.now()).toISOString();
    const attempt = input.attempt ?? 1;
    this.activeCalls.set(input.id, {
      id: input.id,
      endpoint: input.endpoint || '/api/generate',
      provider: input.provider,
      providerLabel: input.providerLabel,
      model: input.model,
      userLabel: input.userLabel,
      promptPreview: input.promptPreview,
      phase: 'request',
      attempt,
      startedAtMs: input.startedAtMs ?? Date.now(),
      events: [
        {
          event: 'request',
          label: '任务启动与参数校验',
          time: formatTimeShort(nowIso),
          timing_text: `第 ${attempt} 次尝试`,
          detail_text: `${readableProviderName(input.provider, input.providerLabel)} / ${input.model}`,
        },
      ],
    });
  }

  recordPhase(id: string, phase: MonitorTaskPhase): void {
    const existing = this.activeCalls.get(id);
    if (!existing) return;
    existing.phase = phase;
    existing.events.push({
      event: phase,
      label: stageLabelForPhase(phase),
      time: formatTimeShort(new Date().toISOString()),
      timing_text: `已耗时 ${formatMonitorMs(Date.now() - existing.startedAtMs)}`,
      detail_text: `进入阶段：${stageLabelForPhase(phase)}`,
    });
  }

  recordFinish(input: CompletedCallSeed): void {
    const active = this.activeCalls.get(input.id);
    this.activeCalls.delete(input.id);
    const record = buildRecordFromCompleted({
      ...input,
      endpoint: input.endpoint ?? active?.endpoint,
      providerLabel: input.providerLabel ?? active?.providerLabel,
      userLabel: input.userLabel ?? active?.userLabel,
      promptPreview: input.promptPreview ?? active?.promptPreview,
      attempt: input.attempt ?? active?.attempt,
      startedAt:
        input.startedAt
        ?? (active ? new Date(active.startedAtMs).toISOString() : undefined),
    });

    const existingIdx = this.recentRecords.findIndex(item => item.call_id === record.call_id);
    if (existingIdx >= 0) {
      this.recentRecords.splice(existingIdx, 1);
    }
    this.recentRecords.unshift(record);
    if (this.recentRecords.length > MAX_RECENT_CALLS) {
      this.recentRecords.length = MAX_RECENT_CALLS;
    }
  }

  /**
   * Hydrates historical completed/failed records from the database if the in-memory
   * window is empty (e.g. right after service restart).
   */
  seedFromHistory(seeds: CompletedCallSeed[]): void {
    const existingIds = new Set(this.recentRecords.map(item => item.call_id));
    for (const seed of seeds) {
      if (existingIds.has(seed.id) || this.activeCalls.has(seed.id)) continue;
      this.recentRecords.push(buildRecordFromCompleted(seed));
      existingIds.add(seed.id);
      if (this.recentRecords.length >= MAX_RECENT_CALLS) break;
    }
  }

  getCallDetail(callId: string, nowMs = Date.now()): MonitorCallRecordView | null {
    const active = this.activeCalls.get(callId);
    if (active) {
      return this.buildActiveRecordView(active, nowMs);
    }
    return this.recentRecords.find(item => item.call_id === callId) || null;
  }

  private buildActiveRecordView(item: ActiveCallState, nowMs: number): MonitorCallRecordView {
    const elapsedMs = Math.max(0, nowMs - item.startedAtMs);
    const providerLabel = readableProviderName(item.provider, item.providerLabel);
    const startedIso = new Date(item.startedAtMs).toISOString();
    const egressText = item.provider.startsWith('custom-') ? '自定义兼容网关' : '内置渠道直连/代理';
    const userLabel = item.userLabel || '在线用户';
    return {
      call_id: item.id,
      endpoint: item.endpoint || '/api/generate',
      provider: item.provider,
      provider_label: providerLabel,
      model: item.model,
      user_label: userLabel,
      status: 'running',
      stage: item.phase,
      stage_label: stageLabelForPhase(item.phase),
      started_at: formatTimeShort(startedIso),
      ended_at: '-',
      updated_at: formatTimeShort(new Date(nowMs).toISOString()),
      elapsed_ms: elapsedMs,
      duration_ms: elapsedMs,
      attempt: item.attempt,
      timings: {},
      failure_code: null,
      failure_scope: null,
      status_code: null,
      retryable: false,
      upscaled: false,
      public_error: null,
      raw_error: null,
      prompt_preview: item.promptPreview || '',
      image_url: null,
      presentation: {
        status_label: stageLabelForPhase(item.phase),
        status_tone: 'info',
        duration_text: formatMonitorMs(elapsedMs),
        metric_digest: `当前阶段：${stageLabelForPhase(item.phase)}`,
        egress_text: egressText,
        account_attempt_text: `第 ${item.attempt} 次尝试`,
        account_egress_text: `${userLabel} · ${providerLabel}`,
        slow_metrics: [],
        slow_reason: '',
        error_text: '',
      },
      timeline_events: item.events,
      stage_segments: [],
    };
  }

  snapshot(nowMs = Date.now()): RealtimeMonitorSnapshotView {
    const activeViews = [...this.activeCalls.values()].map(item => this.buildActiveRecordView(item, nowMs));
    const activeCalls: ActiveGenerationCallView[] = [...this.activeCalls.values()].map(item => ({
      id: item.id,
      provider: item.provider,
      model: item.model,
      phase: item.phase,
      attempt: item.attempt,
      startedAt: new Date(item.startedAtMs).toISOString(),
      elapsedMs: Math.max(0, nowMs - item.startedAtMs),
    }));

    const recentCalls: CompletedGenerationCallView[] = this.recentRecords.slice(0, 50).map(item => ({
      id: item.call_id,
      provider: item.provider,
      model: item.model,
      status: item.status === 'completed' ? 'completed' : 'failed',
      durationMs: item.duration_ms,
      timings: item.timings,
      failureCode: item.failure_code,
      finishedAt: item.ended_at,
    }));

    const failureBreakdown: Record<string, number> = {};
    const totalSamples: number[] = [];
    const requestSamples: number[] = [];
    const generateSamples: number[] = [];
    const downloadSamples: number[] = [];

    let successCount = 0;
    let failedCount = 0;
    let slowOver120s = 0;
    let rateLimitedCount = 0;
    let upscaledCount = 0;
    let multiAttemptCount = 0;
    let multiAttemptSuccess = 0;
    let totalAttemptsSum = 0;
    let timeoutCount = 0;
    let networkGatewayErrors = 0;
    let authQuotaErrors = 0;
    let emptyImageErrors = 0;
    let policyErrors = 0;

    for (const rec of this.recentRecords) {
      totalAttemptsSum += rec.attempt;
      if (rec.attempt > 1) {
        multiAttemptCount += 1;
        if (rec.status === 'completed') multiAttemptSuccess += 1;
      }
      if (rec.upscaled) upscaledCount += 1;
      if (rec.duration_ms >= 120_000) slowOver120s += 1;

      if (rec.status === 'completed') {
        successCount += 1;
        if (rec.duration_ms > 0) totalSamples.push(rec.duration_ms);
      } else {
        failedCount += 1;
        const code = rec.failure_code || 'unknown_failure';
        failureBreakdown[code] = (failureBreakdown[code] || 0) + 1;
        if (code === 'upstream_rate_limit' || rec.status_code === 429) rateLimitedCount += 1;
        if (code === 'upstream_timeout' || code === 'image_poll_timeout' || rec.status_code === 504) timeoutCount += 1;
        if (code === 'network_unreachable' || code === 'upstream_gateway_error') networkGatewayErrors += 1;
        if (code === 'upstream_auth_failed' || code === 'upstream_quota_exceeded') authQuotaErrors += 1;
        if (code === 'empty_image_output' || code === 'text_review_only') emptyImageErrors += 1;
        if (code === 'content_policy_violation') policyErrors += 1;
      }

      if (typeof rec.timings.request === 'number') requestSamples.push(rec.timings.request);
      if (typeof rec.timings.generate === 'number') generateSamples.push(rec.timings.generate);
      if (typeof rec.timings.download === 'number') downloadSamples.push(rec.timings.download);
    }

    const totalCompleted = this.recentRecords.length;
    const successRate = totalCompleted > 0 ? Math.round((successCount / totalCompleted) * 1000) / 10 : 100;
    const avgDurationMs =
      totalSamples.length > 0
        ? Math.round(totalSamples.reduce((a, b) => a + b, 0) / totalSamples.length)
        : 0;
    const maxDurationMs = totalSamples.length > 0 ? Math.max(...totalSamples) : 0;
    const minDurationMs = totalSamples.length > 0 ? Math.min(...totalSamples) : 0;

    const totalPct = computePercentileSummary(totalSamples);
    const reqPct = computePercentileSummary(requestSamples);
    const genPct = computePercentileSummary(generateSamples);
    const dlPct = computePercentileSummary(downloadSamples);

    const completedWindowText = `窗口 ${totalCompleted} / ${MAX_RECENT_CALLS}`;
    const entryQueueText = formatMonitorMs(reqPct.p95Ms ?? 0);

    const stageCounts = new Map<string, number>();
    const activeModels = new Set<string>();
    const activeProviders = new Set<string>();
    for (const act of activeViews) {
      stageCounts.set(act.stage_label, (stageCounts.get(act.stage_label) || 0) + 1);
      activeModels.add(act.model);
      activeProviders.add(act.provider);
    }
    const activeStageItems = [...stageCounts.entries()].map(([label, count]) => ({ label, count }));

    const recoveryRate =
      multiAttemptCount > 0 ? Math.round((multiAttemptSuccess / multiAttemptCount) * 1000) / 10 : 0;
    const avgAttempts =
      totalCompleted > 0 ? Math.round((totalAttemptsSum / totalCompleted) * 10) / 10 : 1;

    const diagnosticGroups: MonitorDiagnosticGroupView[] = [
      {
        key: 'overview',
        title: '实时概览',
        meta: '窗口与结果',
        items: [
          diagItem('active', '当前并发', activeViews.length, `并发容量 ${this.concurrencyLimit}`, activeViews.length > 0 ? 'info' : 'muted'),
          diagItem('completed', '完成窗口', totalCompleted, completedWindowText, 'muted'),
          diagItem('success', '成功数', successCount, '窗口内成功', 'success'),
          diagItem('failed', '失败数', failedCount, '窗口内失败', failedCount > 0 ? 'danger' : 'muted'),
          diagItem('upscaled', '超分补齐', upscaledCount, 'Lanczos3 智能超分', upscaledCount > 0 ? 'info' : 'muted'),
          diagItem('success_rate', '成功率', `${successRate}%`, '窗口内生成成功率', successRate >= 90 ? 'success' : 'warning'),
          diagItem('slow_total', '慢请求', slowOver120s, '总耗时超过 120 秒', slowOver120s > 0 ? 'warning' : 'muted'),
          diagItem('rate_limited', '限流数', rateLimitedCount, '窗口内 429 限流', rateLimitedCount > 0 ? 'warning' : 'muted'),
        ],
      },
      {
        key: 'entry_egress',
        title: '入口与出口',
        meta: '并发容量、队列调度、代理出口',
        items: [
          diagItem('thread_capacity', '并发容量', this.concurrencyLimit, 'Worker 并发上限', 'muted'),
          diagItem('handler_queue_p95', '入口排队 P95', formatMonitorMs(reqPct.p95Ms), `样本 ${reqPct.sampleCount}`, 'info'),
          diagItem('handler_queue_p50', '入口排队 P50', formatMonitorMs(reqPct.p50Ms), '请求准备中位数', 'info'),
          diagItem('active_providers', '活跃渠道', activeProviders.size, activeProviders.size ? '当前正在处理请求' : '暂无活跃渠道', 'info'),
          diagItem('active_models', '活跃模型', activeModels.size, activeModels.size ? [...activeModels].slice(0, 2).join(', ') : '暂无活跃模型', 'info'),
          diagItem('policy_reject', '内容安全拦截', policyErrors, '触发上游安全策略', policyErrors > 0 ? 'warning' : 'muted'),
          diagItem('auth_quota', '鉴权/配额异常', authQuotaErrors, '401 / 403 / 余额不足', authQuotaErrors > 0 ? 'danger' : 'muted'),
          diagItem('failure_types', '故障码种类', Object.keys(failureBreakdown).length, '窗口内不同故障类型', Object.keys(failureBreakdown).length > 0 ? 'warning' : 'muted'),
        ],
      },
      {
        key: 'retry_recovery',
        title: '渠道与重试',
        meta: '队列重试、故障切换、恢复结果',
        items: [
          diagItem('retry_requests', '重试请求', multiAttemptCount, '发生过多次尝试', multiAttemptCount > 0 ? 'warning' : 'muted'),
          diagItem('total_attempts', '累计尝试', totalAttemptsSum, '窗口内总执行次数', 'muted'),
          diagItem('retry_success', '重试后成功', multiAttemptSuccess, multiAttemptCount ? '已通过重试恢复' : '暂无重试请求', multiAttemptSuccess > 0 ? 'success' : 'muted'),
          diagItem('retry_recovery_rate', '重试恢复率', `${recoveryRate}%`, '重试成功 / 重试请求', multiAttemptSuccess > 0 ? 'success' : 'muted'),
          diagItem('retry_unrecovered', '重试未恢复', Math.max(0, multiAttemptCount - multiAttemptSuccess), '重试耗尽仍失败', multiAttemptCount > multiAttemptSuccess ? 'danger' : 'muted'),
          diagItem('avg_attempts', '平均尝试', avgAttempts, '每个完成请求', multiAttemptCount > 0 ? 'warning' : 'muted'),
          diagItem('network_gateway', '网关/网络异常', networkGatewayErrors, '502 / 503 / 连接失败', networkGatewayErrors > 0 ? 'danger' : 'muted'),
          diagItem('timeout_count', '上游超时数', timeoutCount, '504 / 轮询超时', timeoutCount > 0 ? 'danger' : 'muted'),
        ],
      },
      {
        key: 'result_delivery',
        title: '生成与交付',
        meta: '上游生成、下载落盘、总耗时分布',
        items: [
          diagItem('average', '平均总耗时', formatMonitorMs(avgDurationMs || null), '成功样本均值', 'info'),
          diagItem('p50_total', 'P50 总耗时', formatMonitorMs(totalPct.p50Ms), '中位完成耗时', 'info'),
          diagItem('p95_total', 'P95 总耗时', formatMonitorMs(totalPct.p95Ms), '慢请求参考线', 'info'),
          diagItem('generate_p50', '上游生成 P50', formatMonitorMs(genPct.p50Ms), '模型推理中位数', 'success'),
          diagItem('generate_p95', '上游生成 P95', formatMonitorMs(genPct.p95Ms), '模型推理 P95', 'info'),
          diagItem('download_p95', '下载落盘 P95', formatMonitorMs(dlPct.p95Ms), '拉取与转码保存', 'info'),
          diagItem('max_duration', '峰值耗时', formatMonitorMs(maxDurationMs || null), `最快 ${formatMonitorMs(minDurationMs || null)}`, maxDurationMs >= 120_000 ? 'warning' : 'muted'),
          diagItem('empty_image', '空图/仅文本', emptyImageErrors, '上游未返回图片数据', emptyImageErrors > 0 ? 'warning' : 'muted'),
        ],
      },
    ];

    const slowRecords = [...this.recentRecords]
      .filter(item => item.duration_ms >= 15_000 || item.status === 'failed' || item.attempt > 1)
      .sort((a, b) => b.duration_ms - a.duration_ms)
      .slice(0, 12);

    const nowIso = new Date(nowMs).toISOString();
    return {
      schemaVersion: 1,
      generatedAt: nowIso,
      updated_at: formatTimeShort(nowIso),
      activeCount: activeViews.length,
      concurrencyLimit: this.concurrencyLimit,
      completed_window_text: completedWindowText,
      entry_queue_text: entryQueueText,
      active_stage_items: activeStageItems,
      diagnostic_groups: diagnosticGroups,
      active: activeViews,
      recent: this.recentRecords.slice(0, 30),
      slow: slowRecords,
      activeCalls,
      recentCalls,
      stageLatencies: {
        total: totalPct,
        request: reqPct,
        generate: genPct,
        download: dlPct,
      },
      failureBreakdown,
    };
  }

  reset(): void {
    this.activeCalls.clear();
    this.recentRecords.length = 0;
  }
}

export const realtimeMonitorService = new RealtimeMonitorService();
