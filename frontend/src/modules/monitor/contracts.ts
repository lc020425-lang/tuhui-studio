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
  updated_at?: string;
  activeCount: number;
  concurrencyLimit?: number;
  completed_window_text?: string;
  entry_queue_text?: string;
  active_stage_items?: Array<{ label: string; count: number }>;
  diagnostic_groups?: MonitorDiagnosticGroupView[];
  active?: MonitorCallRecordView[];
  recent?: MonitorCallRecordView[];
  slow?: MonitorCallRecordView[];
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
