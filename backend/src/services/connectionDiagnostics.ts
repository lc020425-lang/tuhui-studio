import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RequestHandler } from 'express';

export const DIAGNOSTIC_CATEGORIES = ['network_error', 'timeout', 'offline', 'auth_expired', 'permission_denied', 'rate_limited', 'server_error', 'http_error', 'slow_request', 'script_error', 'resource_error', 'chunk_error', 'bootstrap_error', 'stream_error', 'storage_error', 'stale_build', 'self_test'] as const;
export type DiagnosticCategory = typeof DIAGNOSTIC_CATEGORIES[number];
const pages = new Set(['/', '/login', '/workspace', '/agent', '/video', '/gallery', '/mask-edit', '/image-compress', '/admin/dashboard', '/diagnostics/']);
const segments = new Set('api auth user-auth login logout me admin config public site-config runtime-status health generate tasks lookup batch status images videos gallery assets agent sessions messages events companion chat attachments chat-attachments skills prompt feedback platforms suite-packs'.split(' '));
export function diagnosticRoute(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.split(/[?#]/, 1)[0];
  if (!raw.startsWith('/api/')) return raw.startsWith('/assets/') ? '/assets/:file' : '';
  return '/' + raw.split('/').filter(Boolean).slice(0, 7).map(s => segments.has(s) ? s : ':id').join('/');
}
export function diagnosticBrowser(ua: string): { browser: string; platform: string } {
  const found = /Edg(?:A|iOS)?\/(\d+)/.exec(ua) || /(?:Chrome|CriOS)\/(\d+)/.exec(ua) || /(?:Firefox|FxiOS)\/(\d+)/.exec(ua) || /Version\/(\d+).*Safari/.exec(ua);
  const family = /Edg(?:A|iOS)?\//.test(ua) ? 'Edge' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'Other';
  return { browser: `${family}${found ? ' ' + found[1].slice(0, 4) : ''}`, platform: /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other' };
}
const uuid = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(v) ? v.toLowerCase() : '';
const bounded = (v: unknown, max: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : 0;
const build = (v: unknown) => typeof v === 'string' && /^(?:index-)?[A-Za-z0-9_.-]{1,80}$/.test(v) ? v : '';
const checkNames = new Set(['network', 'latency', 'session', 'storage', 'cookies', 'stream', 'upload', 'assets', 'build', 'runtime', 'features']);
export interface DiagnosticCheck { key: string; state: 'pass' | 'warn' | 'fail' | 'skip'; durationMs: number; value: number; code: string }
export interface DiagnosticRecord {
  id: string; at: string; source: 'client' | 'server' | 'selftest'; category: DiagnosticCategory;
  session: string; page: string; browser: string; platform: string; build: string; route: string;
  requestId: string; status: number; durationMs: number; online: boolean | null; ipFamily: string; checks?: DiagnosticCheck[];
}
/** Only enumerated diagnostics cross the storage boundary: never bodies, URLs, tokens or exception text. */
export function sanitizeDiagnostic(input: unknown, ua: string, ipFamily: string, now = new Date()): DiagnosticRecord | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const v = input as Record<string, unknown>;
  if (!DIAGNOSTIC_CATEGORIES.includes(v.category as DiagnosticCategory)) return null;
  const checks = Array.isArray(v.checks) ? v.checks.slice(0, 12).flatMap(c => {
    if (!c || typeof c !== 'object' || !checkNames.has(c.key) || !['pass', 'warn', 'fail', 'skip'].includes(c.state)) return [];
    const codes = new Set(['ok', 'offline', 'timeout', 'network_error', 'expired', 'not_signed_in', 'blocked', 'unsupported', 'buffered', 'interrupted', 'http_error', 'mismatch', 'unavailable', 'slow', 'unknown']);
    return [{ key: c.key, state: c.state, durationMs: bounded(c.durationMs, 600_000), value: bounded(c.value, 10_000_000), code: codes.has(c.code) ? c.code : 'unknown' } as DiagnosticCheck];
  }) : undefined;
  return { id: randomUUID(), at: now.toISOString(), source: v.category === 'self_test' ? 'selftest' : 'client',
    category: v.category as DiagnosticCategory, session: uuid(v.session), page: typeof v.page === 'string' && pages.has(v.page) ? v.page : '/other',
    ...diagnosticBrowser(ua), build: build(v.build), route: diagnosticRoute(v.route), requestId: uuid(v.requestId),
    status: bounded(v.status, 599), durationMs: bounded(v.durationMs, 600_000), online: typeof v.online === 'boolean' ? v.online : null,
    ipFamily: ['IPv4', 'IPv6'].includes(ipFamily) ? ipFamily : 'unknown', ...(checks ? { checks } : {}) };
}
export interface RequestMetric { type: 'metric'; at: string; total: number; failed: number; serverFailed: number; slow: number; durationSum: number }
type Stored = DiagnosticRecord | RequestMetric;
export class DiagnosticsStore {
  private queue: Stored[] = [];
  private writing: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cleanupDay = '';
  private readCache: { until: number; rows: Stored[] } | null = null;
  private metric: RequestMetric | null = null;
  private metricTimer: ReturnType<typeof setInterval> | null = null;
  private dropped = 0;
  private storageError = false;
  constructor(readonly directory: string, readonly maxDailyBytes = 4 * 1024 * 1024, readonly retentionDays = 14) {}
  status() { return { dropped: this.dropped, storageError: this.storageError }; }
  record(event: DiagnosticRecord) { this.enqueue(event); }
  count(status: number, durationMs: number) {
    if (!this.metric) this.metric = { type: 'metric', at: new Date().toISOString(), total: 0, failed: 0, serverFailed: 0, slow: 0, durationSum: 0 };
    this.metric.total++; this.metric.failed += status >= 400 || status === 0 ? 1 : 0; this.metric.serverFailed += status >= 500 ? 1 : 0;
    this.metric.slow += durationMs > 10_000 ? 1 : 0; this.metric.durationSum += bounded(durationMs, 600_000);
    if (!this.metricTimer) { this.metricTimer = setInterval(() => this.saveMetric(), 60_000); this.metricTimer.unref(); }
  }
  private saveMetric() { if (this.metric) { this.enqueue(this.metric); this.metric = null; } }
  private enqueue(row: Stored) {
    if (process.env.NODE_ENV === 'test' && !process.env.DIAGNOSTICS_DIR) return;
    if (this.queue.length >= 500) { this.dropped++; return; }
    this.queue.push(row);
    if (!this.timer) { this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, 2000); this.timer.unref(); }
  }
  async flush(): Promise<void> {
    if (this.writing) return this.writing;
    if (!this.queue.length) return;
    const batch = this.queue.splice(0);
    this.writing = (async () => {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      const day = new Date().toISOString().slice(0, 10);
      const file = path.join(this.directory, day + '.jsonl');
      let size = await fs.stat(file).then(s => s.size, () => 0);
      const lines: string[] = [];
      for (const row of batch) { const line = JSON.stringify(row) + '\n'; const bytes = Buffer.byteLength(line); if (size + bytes > this.maxDailyBytes) { this.dropped++; continue; } size += bytes; lines.push(line); }
      if (lines.length) await fs.appendFile(file, lines.join(''), { mode: 0o600 });
      this.storageError = false; this.readCache = null;
      if (this.cleanupDay !== day) {
        const cutoff = Date.now() - this.retentionDays * 86400_000;
        for (const name of await fs.readdir(this.directory)) if (/^\d{4}-\d\d-\d\d\.jsonl$/.test(name) && Date.parse(name.slice(0, 10) + 'T00:00:00Z') < cutoff - 86400_000) await fs.unlink(path.join(this.directory, name));
        this.cleanupDay = day;
      }
    })().catch(() => { this.storageError = true; this.dropped += batch.length; }).finally(() => { this.writing = null; });
    return this.writing;
  }
  async snapshot(hours: number, query = '') {
    this.saveMetric(); await this.flush();
    let rows = this.readCache?.until && this.readCache.until > Date.now() ? this.readCache.rows : null;
    if (!rows) {
      rows = [];
      const names = await fs.readdir(this.directory).catch(() => []);
      for (const name of names.filter(n => /^\d{4}-\d\d-\d\d\.jsonl$/.test(n)).sort().slice(-(this.retentionDays + 1))) {
        const file = path.join(this.directory, name); const stat = await fs.stat(file);
        if (stat.size > this.maxDailyBytes + 4096) continue;
        for (const line of (await fs.readFile(file, 'utf8')).split('\n')) { try { const row = JSON.parse(line); if (row.at) rows.push(row); } catch { /* tolerate an interrupted last append */ } }
      }
      this.readCache = { until: Date.now() + 15_000, rows };
    }
    const cutoff = Date.now() - hours * 3600_000;
    const selected = rows.filter(x => Date.parse(x.at) >= cutoff);
    const metrics = selected.filter((x): x is RequestMetric => 'type' in x && x.type === 'metric');
    const events = selected.filter((x): x is DiagnosticRecord => !('type' in x));
    const by = (field: 'category' | 'browser' | 'build') => Object.entries(events.filter(e => e.source === 'client').reduce<Record<string, number>>((acc, e) => { const key = e[field] || 'unknown'; acc[key] = (acc[key] || 0) + 1; return acc; }, {})).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
    const normalized = query.toLowerCase();
    const filtered = normalized ? events.filter(e => [e.id, e.session, e.requestId].some(x => x.toLowerCase().includes(normalized))) : events;
    const recent = filtered.slice().reverse().slice(0, 100);
    const totals = metrics.reduce((acc, m) => ({ total: acc.total + m.total, failed: acc.failed + m.failed, serverFailed: acc.serverFailed + m.serverFailed, slow: acc.slow + m.slow, durationSum: acc.durationSum + m.durationSum }), { total: 0, failed: 0, serverFailed: 0, slow: 0, durationSum: 0 });
    return { generatedAt: new Date().toISOString(), hours, retentionDays: this.retentionDays, telemetry: { dropped: this.dropped, storageError: this.storageError }, requests: totals,
      clientEvents: events.filter(e => e.source === 'client').length, serverEvents: events.filter(e => e.source === 'server').length, selfTests: events.filter(e => e.source === 'selftest').length,
      affectedBrowserSessions: new Set(events.filter(e => e.source === 'client' && e.session).map(e => e.session)).size,
      categories: by('category'), browsers: by('browser'), builds: by('build'), recent, matching: filtered.length };
  }
}
export const diagnosticsStore = new DiagnosticsStore(process.env.DIAGNOSTICS_DIR || path.resolve('/data/diagnostics'));
export function categoryForStatus(status: number): DiagnosticCategory { return status === 401 ? 'auth_expired' : status === 403 ? 'permission_denied' : status === 429 ? 'rate_limited' : status >= 500 ? 'server_error' : status === 0 ? 'network_error' : 'http_error'; }
export function clientIpFamily(address?: string): string { return address && address.includes(':') && !address.startsWith('::ffff:') ? 'IPv6' : address ? 'IPv4' : 'unknown'; }
export const connectionObserver: RequestHandler = (req, res, next) => {
  if (!req.path.startsWith('/api/') || /^\/api\/(?:diagnostics|admin\/connection-diagnostics|health|runtime-status|maintenance-status)(?:\/|$)/.test(req.path)) { next(); return; }
  const started = Date.now(); let recorded = false;
  const finish = (aborted: boolean) => {
    if (recorded) return; recorded = true;
    const duration = Date.now() - started; const status = aborted ? 0 : res.statusCode;
    diagnosticsStore.count(status, duration);
    if (status < 400 && status !== 0 && duration < 30_000) return;
    const event = sanitizeDiagnostic({ category: aborted ? 'stream_error' : status >= 400 ? categoryForStatus(status) : 'slow_request', route: req.originalUrl, requestId: res.locals.requestId, durationMs: duration, status, session: req.get('x-diagnostic-session'), build: req.get('x-diagnostic-build') }, req.get('user-agent') || '', clientIpFamily(req.ip));
    if (event) { event.source = 'server'; diagnosticsStore.record(event); }
  };
  res.once('finish', () => finish(false)); res.once('close', () => { if (!res.writableFinished) finish(true); });
  next();
};
