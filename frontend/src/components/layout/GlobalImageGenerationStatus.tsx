import { Activity, CircleAlert, Clock3 } from 'lucide-react';
import type { RuntimeStatus } from '../../api';

export function GlobalImageGenerationStatus({ status, compact = false }: { status: RuntimeStatus | null; compact?: boolean }) {
  const images = status?.images;
  const unavailable = !images;
  const degraded = Boolean(status?.degraded || status?.failure);
  const busy = Boolean(images && (images.active > 0 || images.queued > 0));
  const label = images ? '全站正在生图 ' + images.active + ' 张，排队 ' + images.queued + ' 张' : '全站生图数量暂不可用';
  const title = label + (degraded ? '；生成服务异常' : '') + '。统计全站图片任务；运行时约每 2 秒刷新，空闲时约每 10 秒刷新，页面在后台时暂停。';
  return <span className={'global-image-status' + (compact ? ' compact' : '') + (degraded ? ' degraded' : '') + (busy ? ' is-busy' : '') + (unavailable ? ' is-unavailable' : '')}
    role="status" aria-live="polite" aria-atomic="true" aria-label={label} title={title}>
    {degraded ? <CircleAlert size={16} /> : <Activity size={16} />}
    <span>{compact ? '生图' : '正在生图'}</span><strong>{unavailable ? '—' : images.active}</strong><span>张</span>
    {images && images.queued > 0 && <span className="global-image-queued"><Clock3 size={13} /><span>{compact ? '' : '排队 '}{images.queued}</span></span>}
  </span>;
}
