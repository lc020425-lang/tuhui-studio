export type MonitorTaskPhase = 'queued' | 'request' | 'generate' | 'download' | 'completed' | 'failed';
export type MonitorMetricTone = 'muted' | 'info' | 'success' | 'warning' | 'danger';

export interface MonitorDiagnosticItemView {
  key: string;
  label: string;
  value: string | number;
  meta: string;
  tone: MonitorMetricTone;
}

export interface MonitorDiagnosticGroupView {
  key: string;
  title: string;
  meta: string;
  items: MonitorDiagnosticItemView[];
}

export interface MonitorSlowMetricPillView {
  key: string;
  label: string;
  value_text: string;
  important: boolean;
}

export interface MonitorTimelineEventView {
  event: string;
  label: string;
  time: string;
  timing_text: string;
  detail_text: string;
}

export interface MonitorStageSegmentView {
  key: string;
  label: string;
  durationMs: number;
  percent: number;
  warning: boolean;
}

export interface MonitorCallPresentationView {
  status_label: string;
  status_tone: MonitorMetricTone;
  duration_text: string;
  metric_digest: string;
  egress_text: string;
  account_attempt_text: string;
  account_egress_text: string;
  slow_metrics: MonitorSlowMetricPillView[];
  slow_reason: string;
  error_text: string;
}

export interface MonitorCallRecordView {
  call_id: string;
  endpoint: string;
  provider: string;
  provider_label: string;
  model: string;
  user_label: string;
  status: 'running' | 'completed' | 'failed';
  stage: MonitorTaskPhase;
  stage_label: string;
  started_at: string;
  ended_at: string;
  updated_at: string;
  elapsed_ms: number;
  duration_ms: number;
  attempt: number;
  timings: Partial<Record<'request' | 'generate' | 'download', number>>;
  failure_code: string | null;
  failure_scope: string | null;
  status_code: number | null;
  retryable: boolean;
  upscaled: boolean;
  public_error: string | null;
  raw_error: string | null;
  prompt_preview: string;
  image_url: string | null;
  presentation: MonitorCallPresentationView;
  timeline_events: MonitorTimelineEventView[];
  stage_segments: MonitorStageSegmentView[];
}

export interface ActiveGenerationCallView {
  id: string;
  provider: string;
  model: string;
  phase: MonitorTaskPhase;
  attempt: number;
  startedAt: string;
  elapsedMs: number;
}

export interface CompletedGenerationCallView {
  id: string;
  provider: string;
  model: string;
  status: 'completed' | 'failed';
  durationMs: number;
  timings: Partial<Record<'request' | 'generate' | 'download', number>>;
  failureCode: string | null;
  finishedAt: string;
}

export interface LatencyPercentileSummary {
  sampleCount: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

export interface RealtimeMonitorSnapshotView {
  schemaVersion: 1;
  generatedAt: string;
  updated_at: string;
  activeCount: number;
  concurrencyLimit: number;
  completed_window_text: string;
  entry_queue_text: string;
  active_stage_items: Array<{ label: string; count: number }>;
  diagnostic_groups: MonitorDiagnosticGroupView[];
  active: MonitorCallRecordView[];
  recent: MonitorCallRecordView[];
  slow: MonitorCallRecordView[];
  activeCalls: ActiveGenerationCallView[];
  recentCalls: CompletedGenerationCallView[];
  stageLatencies: {
    total: LatencyPercentileSummary;
    request: LatencyPercentileSummary;
    generate: LatencyPercentileSummary;
    download: LatencyPercentileSummary;
  };
  failureBreakdown: Record<string, number>;
}

export function formatMonitorMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-';
  if (ms === 0) return '0 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function stageLabelForPhase(phase: MonitorTaskPhase): string {
  switch (phase) {
    case 'queued':
      return '排队等待';
    case 'request':
      return '准备与入队';
    case 'generate':
      return '上游生成中';
    case 'download':
      return '结果处理与落盘';
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    default:
      return phase;
  }
}

export function computePercentileSummary(values: number[]): LatencyPercentileSummary {
  const valid = values.filter(v => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (valid.length === 0) {
    return { sampleCount: 0, p50Ms: null, p95Ms: null };
  }
  const pick = (q: number) => {
    const idx = Math.min(valid.length - 1, Math.max(0, Math.ceil(valid.length * q) - 1));
    return Math.round(valid[idx]);
  };
  return {
    sampleCount: valid.length,
    p50Ms: pick(0.5),
    p95Ms: pick(0.95),
  };
}

export function buildMetricDigest(
  timings: Partial<Record<'request' | 'generate' | 'download', number>>,
): string {
  const parts: string[] = [];
  if (typeof timings.request === 'number') parts.push(`准备 ${formatMonitorMs(timings.request)}`);
  if (typeof timings.generate === 'number') parts.push(`上游生成 ${formatMonitorMs(timings.generate)}`);
  if (typeof timings.download === 'number') parts.push(`下载落盘 ${formatMonitorMs(timings.download)}`);
  return parts.length > 0 ? parts.join(' · ') : '暂无分段埋点';
}

export function buildStageSegments(
  timings: Partial<Record<'request' | 'generate' | 'download', number>>,
  totalMs: number,
): MonitorStageSegmentView[] {
  const reqMs = Math.max(0, timings.request ?? 0);
  const genMs = Math.max(0, timings.generate ?? 0);
  const dlMs = Math.max(0, timings.download ?? 0);
  const sum = Math.max(1, reqMs + genMs + dlMs || totalMs || 1);
  const raw: Array<{ key: string; label: string; durationMs: number; warnThreshold: number }> = [
    { key: 'request', label: '入口与准备', durationMs: reqMs, warnThreshold: 5_000 },
    { key: 'generate', label: '上游模型生成', durationMs: genMs, warnThreshold: 60_000 },
    { key: 'download', label: '结果处理与下载落盘', durationMs: dlMs, warnThreshold: 15_000 },
  ];
  return raw
    .filter(item => item.durationMs > 0)
    .map(item => ({
      key: item.key,
      label: item.label,
      durationMs: item.durationMs,
      percent: Math.min(100, Math.max(2, Math.round((item.durationMs / sum) * 100))),
      warning: item.durationMs >= item.warnThreshold,
    }));
}
