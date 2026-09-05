import { useEffect, useState } from 'react';
import { Activity, Clock3 } from 'lucide-react';
import { getRuntimeStatus, type RuntimeStatus } from '../../api';

const POLL_INTERVAL_MS = 2_000;

export function RuntimeStatusBadge() {
  const [status, setStatus] = useState<RuntimeStatus | null>(null);

  useEffect(() => {
    let disposed = false;
    let timeout: number | undefined;
    const refresh = async () => {
      try {
        const next = await getRuntimeStatus();
        if (!disposed) setStatus(next);
      } catch {
        if (!disposed) setStatus(null);
      } finally {
        // 先清理旧的timeout，避免竞态条件
        if (timeout !== undefined) {
          window.clearTimeout(timeout);
          timeout = undefined;
        }
        if (!disposed) {
          timeout = window.setTimeout(() => void refresh(), POLL_INTERVAL_MS);
        }
      }
    };
    void refresh();
    return () => {
      disposed = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, []);

  const active = status?.active;
  const limit = status?.limit;
  const queued = status?.queued || 0;
  const busy = Boolean(active && active > 0);

  return (
    <aside
      className="runtime-status-badge fixed bottom-3 right-3 z-[70] hidden h-9 items-center gap-2 border px-3 text-xs shadow-lg backdrop-blur-md sm:flex"
      style={{
        borderRadius: 6,
        color: 'var(--theme-text-soft)',
        borderColor: busy ? 'color-mix(in srgb, var(--theme-primary) 58%, var(--theme-border))' : 'var(--theme-border)',
        background: 'color-mix(in srgb, var(--theme-panel-strong) 88%, transparent)',
      }}
      aria-live="polite"
      aria-label={status ? `当前 AI 并发 ${active}/${limit}，排队 ${queued}` : 'AI 并发状态暂不可用'}
      title={status ? `运行中 ${active}/${limit}，排队 ${queued}` : 'AI 并发状态暂不可用'}
    >
      <Activity size={15} className={busy ? 'animate-pulse' : ''} style={{ color: busy ? 'var(--theme-primary-soft)' : 'var(--theme-text-muted)' }} />
      <span className="tabular-nums">AI {status ? `${active}/${limit}` : '--/--'}</span>
      {queued > 0 && (
        <span className="flex items-center gap-1 border-l pl-2 tabular-nums" style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-accent)' }}>
          <Clock3 size={13} />{queued}
        </span>
      )}
    </aside>
  );
}
