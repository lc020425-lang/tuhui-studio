import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, Bot, Brush, ChevronDown, Film, Image, Layers, Square } from 'lucide-react';
import type { TaskKind, TaskView } from '../../api/tasks';
import { TaskStatus } from './TaskStatus';

export const TASK_KIND_LABELS: Record<TaskKind, string> = { image: '图片', video: '视频', agent_text: '助手回复', agent_image: '助手图片', mask: '蒙版改图' };
const KIND_ICONS = { image: Image, video: Film, agent_text: Bot, agent_image: Image, mask: Brush };

export function TaskItem({ task, onOpen, onStop }: { task: TaskView; onOpen?: () => void; onStop?: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [canExpand, setCanExpand] = useState(false);
  const promptRef = useRef<HTMLParagraphElement>(null);
  const promptId = useId();
  const label = TASK_KIND_LABELS[task.kind];
  const Icon = KIND_ICONS[task.kind];
  const prompt = task.safeParams.prompt || (task.kind === 'agent_text' ? '与 AI 助手的对话' : label + '任务');
  const active = ['queued', 'running', 'saving'].includes(task.status);
  const unknown = task.phase === 'unknown_acceptance' || task.rawStatus === 'unknown_acceptance';
  const archive = task.phase === 'archive_review' || task.phase === 'archive_pending';
  const timestamp = task.createdAt || task.updatedAt;
  const date = new Date(timestamp);
  const validDate = Number.isFinite(date.getTime());
  const timeLabel = validDate ? date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '时间待确认';

  useEffect(() => {
    const element = promptRef.current;
    if (!element || expanded) return;
    const measure = () => setCanExpand(element.scrollHeight > element.clientHeight + 1);
    const frame = requestAnimationFrame(measure);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    return () => { cancelAnimationFrame(frame); observer?.disconnect(); };
  }, [prompt, expanded]);

  return <article className="task-item" aria-label={label + '任务'}>
    <div className="task-item-heading">
      <span className="task-kind"><span className="task-kind-icon"><Icon size={16} aria-hidden="true" /></span>{label}</span>
      <TaskStatus task={task} />
    </div>
    <div className="task-item-description">
      <p ref={promptRef} id={promptId} className={'task-prompt' + (expanded ? ' is-expanded' : '')}>{prompt}</p>
      {(canExpand || expanded) && <button type="button" className="task-expand" aria-expanded={expanded} aria-controls={promptId} onClick={() => setExpanded(value => !value)}>{expanded ? '收起描述' : '展开描述'}<ChevronDown size={13} aria-hidden="true" /></button>}
    </div>
    <div className="task-item-meta">
      {task.safeParams.model && <span className="task-model" title={task.safeParams.model}>{task.safeParams.model}</span>}
      <time dateTime={validDate ? date.toISOString() : undefined} title={validDate ? (task.createdAt ? '创建于 ' : '最近更新 ') + date.toLocaleString() : undefined}>{timeLabel}</time>
    </div>
    {(task.partial || task.attempt > 1) && <p className="task-item-note">{[task.partial ? '已保留部分结果' : '', task.attempt > 1 ? '第 ' + task.attempt + ' 次尝试' : ''].filter(Boolean).join(' · ')}</p>}
    {unknown && <p className="task-notice is-warning">供应商是否受理尚未确认，请等待核对；不会自动重发或取消。</p>}
    {archive && <p className="task-notice is-warning">生成状态不代表原片已保存。文件尚未归档，不能播放或下载；请回到原任务核对，不要重新生成。</p>}
    {task.errorCode && <div className="task-notice is-error">
      <p>{archive ? '原视频文件仍需核对，生成结果和额度未改写。' : '任务未完成，可返回原位置查看详情。'}</p>
      <details className="task-error-details"><summary>错误信息</summary><code>{task.errorCode}</code><span>任务编号：{task.id}</span></details>
    </div>}
    {task.childTaskIds.length > 0 && <p className="task-item-note task-linked"><Layers size={13} aria-hidden="true" />关联 {task.childTaskIds.length} 个子任务，图片状态单独更新。</p>}
    {(onOpen || onStop) && <div className="task-item-actions">
      {onOpen && <button type="button" className="task-open" onClick={onOpen}>回到原位置<ArrowUpRight size={14} aria-hidden="true" /></button>}
      {onStop && <button type="button" className="task-stop" onClick={onStop}><Square size={12} aria-hidden="true" />停止文本</button>}
    </div>}
    {(active || unknown || archive) && !task.cancel.allowed && task.cancel.reason && <p className="task-item-note">{task.cancel.reason}</p>}
  </article>;
}
