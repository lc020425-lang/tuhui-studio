import { PaidImageReviews } from './PaidImageReviews';
import { canPlayVideo, videoStatusLabel, type VideoMediaState } from '../../lib/videoMedia';
import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle, Clock3, ChevronLeft, ChevronRight, RefreshCw, Trash2, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { deleteImage, deleteVideo, getLogs } from '../../api';
import { formatGenerationTimings } from '../common/GenerationFlow';
import type { GenerationTimings } from '../../lib/generationPhase';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { providerName } from './providerName';

interface Log {
  id: string; prompt: string; provider: string; status: string; duration: number; createdAt: string;
  thumbnailUrl?: string; imageUrl?: string; videoUrl?: string; kind?: 'image' | 'video';
  diagnostics?: string;
  mediaState?: VideoMediaState; reviewRequired?: boolean;
  model?: string; providerLabel?: string; userId?: string | null; username?: string | null; userDisplayName?: string | null;
}

function phaseSummary(log: Log) {
  if (log.kind === 'video' || !log.diagnostics) return '';
  try {
    const parsed = JSON.parse(log.diagnostics) as { timings?: GenerationTimings };
    return formatGenerationTimings(parsed.timings);
  } catch {
    return '';
  }
}
interface LogPage { items: Log[]; page: number; total: number; totalPages: number }

export function LogsTab({ active }: { active: boolean }) {
  const [data, setData] = useState<LogPage>({ items: [], page: 1, total: 0, totalPages: 1 });
  const request = useAdminRequest('日志加载失败');
  const removal = useAdminRequest('作品删除失败');
  const [failedLog, setFailedLog] = useState<Log | null>(null);
  const requestedPage = useRef(1);
  const load = (page = data.page) => {
    requestedPage.current = page;
    return request.run(() => getLogs({ page, limit: 20 }), setData);
  };
  useEffect(() => { if (active) void load(); }, [active]);
  const remove = async (log: Log) => {
    if (!window.confirm(`永久删除${log.kind === 'video' ? '视频' : '图片'}作品？\n所属用户：${log.userDisplayName || log.username || '未知用户'}\n作品 ID：${log.id}\n这不是仅删除日志：原文件和作品记录都会删除，即使已收藏也无法继续访问。此操作不可撤销。`)) return;
    setFailedLog(log);
    await removal.run(() => log.kind === 'video' ? deleteVideo(log.id) : deleteImage(log.id), () => {
      setFailedLog(null); toast.success('已删除');
      void load(data.items.length === 1 ? Math.max(1, data.page - 1) : data.page);
    });
  };
  return <motion.div initial={false} className="space-y-5">
    {active && <PaidImageReviews />}
    <div className="admin-page-heading"><div><h2>生成日志</h2><p>查看每次生成的结果与耗时，追踪异常任务。</p></div><button type="button" disabled={request.loading} onClick={() => void load()} className="btn-ghost flex items-center gap-2 px-3 py-2 text-sm"><RefreshCw size={14} />刷新日志</button></div>
    <RequestFeedback request={request} label="生成日志" onRetry={() => void load(requestedPage.current)} />
    <RequestFeedback request={removal} label="作品删除" onRetry={failedLog ? () => void remove(failedLog) : undefined} />
    <div className="card overflow-hidden"><div className="overflow-x-auto"><table className="admin-log-table w-full text-sm">
      <thead><tr>{['类型', '提示词', '供应商 / 模型', '生成用户', '状态', '耗时', '时间', '操作'].map(text => <th key={text} scope="col">{text}</th>)}</tr></thead>
      <tbody>{data.items.map(log => <tr key={(log.kind || 'image') + '-' + log.id}>
        <td>{log.kind === 'video' ? '视频' : '图片'}</td>
        <td><div className="admin-log-prompt">
          {log.kind === 'video' ? canPlayVideo(log) && <video src={log.videoUrl} muted playsInline preload="metadata" /> : (log.thumbnailUrl || log.imageUrl) && <img src={log.thumbnailUrl || log.imageUrl} alt="" />}
          <span title={log.prompt}>{log.prompt}</span>
        </div></td>
        <td><div className="admin-log-supplier"><strong title={providerName(log.provider, log.providerLabel) + ' / ' + log.provider}>{providerName(log.provider, log.providerLabel)}</strong><span title={log.model}>{log.model || '未记录模型'}</span></div></td>
        <td><div className="admin-log-user" title={log.userId || undefined}><strong>{log.userDisplayName || log.username || '未记录用户'}</strong>{log.userDisplayName && log.username && log.userDisplayName !== log.username && <span>@{log.username}</span>}</div></td>
        <td><span className={'admin-log-status ' + (log.status === 'completed' && (log.kind !== 'video' || canPlayVideo(log)) ? 'success' : log.status === 'failed' ? 'failed' : 'pending')}>
          {log.status === 'completed' && (log.kind !== 'video' || canPlayVideo(log)) ? <CheckCircle size={12} /> : log.status === 'failed' ? <XCircle size={12} /> : <Clock3 size={12} />}
          {log.kind === 'video' ? videoStatusLabel(log) : log.status === 'completed' ? '已完成' : log.status === 'failed' ? '失败' : ['pending', 'queued'].includes(log.status) ? '排队中' : ['running', 'in_progress', 'processing'].includes(log.status) ? '生成中' : log.status}
        </span></td>
        <td><span className="admin-log-timings">{phaseSummary(log) || (log.duration ? (log.duration / 1000).toFixed(1) + 's' : '—')}</span></td>
        <td><time className="admin-log-time" dateTime={log.createdAt}><span>{new Date(log.createdAt).toLocaleDateString('zh-CN')}</span><span>{new Date(log.createdAt).toLocaleTimeString('zh-CN', { hour12: false })}</span></time></td>
        <td><button type="button" disabled={removal.loading} onClick={() => void remove(log)} className="admin-log-delete" aria-label={'删除' + (log.kind === 'video' ? '视频' : '图片') + '作品（永久删除） ' + log.id}><Trash2 size={15} /></button></td>
      </tr>)}
      {!data.items.length && !request.loading && <tr><td colSpan={8} className="admin-table-empty">暂无日志</td></tr>}
      </tbody></table></div>
      {data.totalPages > 1 && <div className="flex items-center justify-between border-t border-surface-border px-4 py-3 text-xs"><span>共 {data.total} 条，第 {data.page} / {data.totalPages} 页</span><div className="flex items-center gap-2"><button type="button" disabled={request.loading || data.page <= 1} onClick={() => void load(data.page - 1)} className="btn-ghost p-1.5" aria-label="上一页"><ChevronLeft size={16} /></button><button type="button" disabled={request.loading || data.page >= data.totalPages} onClick={() => void load(data.page + 1)} className="btn-ghost p-1.5" aria-label="下一页"><ChevronRight size={16} /></button></div></div>}
    </div>
  </motion.div>;
}
