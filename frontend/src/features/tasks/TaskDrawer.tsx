import { useEffect } from 'react';
import { CheckCheck, ClipboardList, LoaderCircle, RefreshCw } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { TaskKind, TaskStatus as TaskState, TaskView } from '../../api/tasks';
import { cancelAgentMessage } from '../../api/agent';
import { ModuleDrawer } from '../../components/common/ModuleDrawer';
import { OverlayPortal } from '../../components/common/OverlayPortal';
import { useUserStore } from '../../store';
import { nextPollDelay } from '../../utils/pollDelay';
import { TASK_STATUS_LABELS } from './TaskStatus';
import { TaskItem, TASK_KIND_LABELS } from './TaskItem';
import { useTaskStore } from './taskStore';

const PAGES = new Set(['/workspace', '/gemini-studio', '/video', '/agent', '/mask-edit', '/model-design']);
export function TaskDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const state = useTaskStore();
  const account = useUserStore(user => user.userId);
  const navigate = useNavigate();
  useEffect(() => {
    if (!open) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    let polling = false;
    const poll = async () => {
      if (closed || polling) return;
      clearTimeout(timer);
      polling = true;
      try {
        await useTaskStore.getState().load(false, true);
        failures = useTaskStore.getState().error ? failures + 1 : 0;
      } finally {
        polling = false;
        if (!closed) timer = setTimeout(() => void poll(), nextPollDelay({ failures, visibleMs: 2_000, hiddenMs: 15_000 }));
      }
    };
    const visible = () => { if (!document.hidden) void poll(); };
    document.addEventListener('visibilitychange', visible);
    void poll();
    return () => { closed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [open, account, state.status, state.kind]);
  const openTask = (task: TaskView) => {
    const page = task.sourceRef?.page;
    if (!page || !PAGES.has(page)) return;
    const search = task.sourceRef?.sessionId ? '?session=' + encodeURIComponent(task.sourceRef.sessionId) : '';
    const { prompt, model, mode, width, height } = task.safeParams;
    const sourceRef = { page, sessionId: task.sourceRef?.sessionId, messageId: task.sourceRef?.messageId };
    navigate(page + search, { state: { sourceTask: { id: task.id, kind: task.kind, sourceRef, safeParams: { prompt, model, mode, width, height } } } });
    onClose();
  };
  const stopText = async (task: TaskView) => {
    const ref = task.sourceRef;
    if (!task.cancel.allowed || task.kind !== 'agent_text' || !ref?.sessionId || !ref.messageId) return;
    const token = useUserStore.getState().token;
    try { await cancelAgentMessage(ref.sessionId, ref.messageId); if (useUserStore.getState().token === token) await state.load(); }
    catch (error) { if (useUserStore.getState().token === token) useTaskStore.setState({ error: error instanceof Error ? error.message : '停止未确认，请刷新核对' }); }
  };
  const filtered = Boolean(state.status || state.kind);
  return <OverlayPortal>{open && <div className="task-drawer-host"><ModuleDrawer open={open} onClose={onClose} title="我的任务" side="right" actions={<button type="button" className="icon-btn task-refresh" title="刷新任务" aria-label="刷新我的任务" onClick={() => void state.load()} disabled={state.loading}><RefreshCw size={17} aria-hidden="true" /></button>}>
    <div className="task-drawer-content">
      <div className="task-drawer-controls">
        <p className="task-drawer-intro">查看生成进度，接着上次的创作。</p>
        <div className="task-filter-fields">
          <label className="field"><span className="field-label">状态</span><select className="input-field" aria-label="任务状态" value={state.status} onChange={event => state.filter(event.target.value as TaskState | '')}><option value="">全部状态</option>{Object.entries(TASK_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="field"><span className="field-label">类型</span><select className="input-field" aria-label="任务类型" value={state.kind} onChange={event => state.filter(state.status, event.target.value as TaskKind | '')}><option value="">全部类型</option>{Object.entries(TASK_KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        </div>
        <div className="task-list-caption"><span>仅本人 · 已加载 {state.items.length} 条</span>{filtered && <button type="button" onClick={() => state.filter('', '')}>清除筛选</button>}</div>
      </div>
      <div className="task-drawer-results">
        {state.error && <div role="alert" className="task-load-error"><p>{state.error}</p><button type="button" className="btn-ghost btn-sm" onClick={() => void state.load()} disabled={state.loading}>重新加载</button></div>}
        {state.loading && !state.items.length && <div className="task-empty" role="status"><LoaderCircle size={23} className="task-status-spin" aria-hidden="true" /><p>正在读取任务…</p></div>}
        {!state.loading && !state.error && !state.items.length && <div className="task-empty"><ClipboardList size={28} strokeWidth={1.5} aria-hidden="true" /><h3>当前筛选下没有任务</h3><p>{filtered ? '换个筛选条件，看看其他创作。' : '开始一次创作后，可以在这里查看进度。'}</p>{filtered && <button type="button" className="btn-ghost btn-sm" onClick={() => state.filter('', '')}>查看全部任务</button>}</div>}
        <div className="task-list">{state.items.map(task => <TaskItem key={task.kind + ':' + task.id} task={task}
          onOpen={task.sourceRef && PAGES.has(task.sourceRef.page) ? () => openTask(task) : undefined}
          onStop={task.kind === 'agent_text' && task.cancel.allowed && task.sourceRef?.sessionId && task.sourceRef.messageId ? () => void stopText(task) : undefined}
        />)}</div>
        {state.hasMore && <button type="button" className="btn-ghost task-load-more" disabled={state.loading} onClick={() => void state.load(true)}>{state.loading ? '正在加载…' : '加载更多任务'}</button>}
      </div>
      <footer className="task-drawer-footer"><CheckCheck size={14} aria-hidden="true" /><div><p>{state.lastUpdated ? '最近核对 ' + new Date(state.lastUpdated).toLocaleTimeString('zh-CN', { hour12: false }) : '同步服务端任务状态'}</p><span>可见时约每 2 秒刷新，断线后不会自动重提。</span></div></footer>
    </div>
  </ModuleDrawer></div>}</OverlayPortal>;
}
