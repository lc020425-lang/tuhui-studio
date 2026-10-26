import { Activity, Clock3 } from 'lucide-react';
import { useRuntimeStatus } from '../../hooks/useRuntimeStatus';
import { useUserStore } from '../../store';

export function RuntimeStatusBadge({ inline = false }: { inline?: boolean }) {
  const token = useUserStore(state => state.token);
  const status = useRuntimeStatus();
  if (!token) return null;

  const active = status?.active;
  const limit = status?.limit;
  const queued = status?.queued ?? 0;
  const busy = Boolean(active && active > 0);
  const degraded = Boolean(status?.degraded || status?.failure || status?.redis === 'unavailable' || status?.worker === 'unavailable');
  const statusText = degraded ? '生成服务离线' : status ? 'AI' : 'AI 状态不可用';

  return (
    <aside
      className={`runtime-status-badge ${inline ? 'inline-flex h-8' : 'fixed bottom-3 right-3 z-[70] hidden h-9 sm:flex'} items-center gap-2 border px-3 text-xs shadow-lg backdrop-blur-md`}
      style={{
        borderRadius: 6,
        color: 'var(--theme-text-soft)',
        borderColor: busy ? 'color-mix(in srgb, var(--theme-primary) 58%, var(--theme-border))' : 'var(--theme-border)',
        background: 'color-mix(in srgb, var(--theme-panel-strong) 88%, transparent)',
      }}
      aria-live="polite"
      role={degraded ? 'alert' : undefined}
      aria-label={degraded ? `生成服务离线，当前 AI 并发 ${active}/${limit}，排队 ${queued}` : status ? `当前 AI 并发 ${active}/${limit}，排队 ${queued}` : 'AI 并发状态暂不可用'}
      title={status ? `运行中 ${active}/${limit}，排队 ${queued}` : 'AI 并发状态暂不可用'}
    >
      <Activity size={15} className={busy ? 'animate-pulse' : ''} style={{ color: busy ? 'var(--theme-primary-soft)' : 'var(--theme-text-muted)' }} />
      <span className="tabular-nums">{statusText} {status ? `${active}/${limit}` : '--/--'}</span>
      <span className="flex items-center gap-1 border-l pl-2 tabular-nums" style={{ borderColor: 'var(--theme-border)', color: queued > 0 ? 'var(--theme-accent)' : 'var(--theme-text-muted)' }}>
        <Clock3 size={13} />{status ? queued : '--'}
      </span>
    </aside>
  );
}
