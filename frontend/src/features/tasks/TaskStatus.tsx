import { Check, CircleAlert, Clock3, LoaderCircle, Square } from 'lucide-react';
import type { TaskView, TaskStatus as TaskState } from '../../api/tasks';

export const TASK_STATUS_LABELS: Record<TaskState, string> = {
  queued: '排队中', running: '处理中', saving: '保存中', completed: '已完成', failed: '失败', cancelled: '已停止',
};
export function TaskStatus({ task }: { task: TaskView }) {
  const unknown = task.rawStatus === 'unknown_acceptance' || task.phase === 'unknown_acceptance';
  const busy = !unknown && ['running', 'saving'].includes(task.status);
  const Icon = unknown || task.status === 'failed' ? CircleAlert : busy ? LoaderCircle : task.status === 'completed' ? Check : task.status === 'cancelled' ? Square : Clock3;
  return <span className="task-status" data-status={unknown ? 'unknown' : task.status}>
    <Icon size={12} aria-hidden="true" className={busy ? 'task-status-spin' : undefined} />
    {unknown ? '受理未知 · 待核对' : TASK_STATUS_LABELS[task.status] || '状态待核对'}
  </span>;
}
