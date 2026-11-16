import { useMemo } from 'react';
import { Plus, Trash2, Images } from 'lucide-react';
import { useGenerateStore } from '../../store';
import { ModuleDrawer } from '../common/ModuleDrawer';

export function WorkspaceTaskHistory({ open, onClose }: { open: boolean; onClose: () => void }) {
  const tasks = useGenerateStore(state => state.tasks);
  const activeTaskId = useGenerateStore(state => state.activeTaskId);
  const switchTask = useGenerateStore(state => state.switchTask);
  const createTask = useGenerateStore(state => state.createTask);
  const deleteTask = useGenerateStore(state => state.deleteTask);
  const clearTasks = useGenerateStore(state => state.clearTasks);
  const canClear = tasks.some(task => task.status !== 'generating' && task.status !== 'unconfirmed'
    && !task.results.some(result => result.status === 'pending'));
  const ordered = useMemo(() => [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [tasks]);
  const addTask = () => { createTask(); onClose(); };
  const clearConversations = () => {
    if (!window.confirm('确定清空最近任务中的对话和草稿吗？正在生成和提交待确认的任务会保留，已保存作品和图片文件不会删除。')) return;
    clearTasks();
    onClose();
  };
  return (
    <ModuleDrawer open={open} onClose={onClose} title="最近任务" id="workspace-tasks" actions={<>
      <button type="button" className="btn-quiet btn-sm text-[var(--status-danger)]" onClick={clearConversations} disabled={!canClear} aria-label="清空对话" title="清空已结束的对话，保留生成中的任务"><Trash2 size={14} />清空对话</button>
      <button type="button" className="icon-btn" onClick={addTask} aria-label="新建商品出图任务"><Plus size={17} /></button>
    </>}>
      <p className="module-list-note">商品出图的对话与创作记录</p>
      <div className="workspace-task-list">
        {!ordered.length && <div className="empty-state py-12"><Images size={24} /><p className="empty-state-title">暂无任务</p></div>}
        {ordered.map(task => {
          const busy = task.status === 'generating';
          const completed = task.results.filter(result => result.status === 'completed').length;
          const image = task.results.find(result => result.status === 'completed' && result.imageUrl);
          return <div key={task.id} className={'workspace-task-row' + (task.id === activeTaskId ? ' active' : '')}>
            <button type="button" className="workspace-task-open" aria-current={task.id === activeTaskId ? 'page' : undefined} onClick={() => { switchTask(task.id); onClose(); }} title={task.name}>
              <span className="workspace-task-thumb">{image ? <img src={image.thumbnailUrl || image.imageUrl} alt="" /> : <Images size={18} />}</span>
              <span className="workspace-task-copy"><strong>{task.name}</strong><small>{busy ? '生成中' : task.status === 'unconfirmed' ? '提交待确认' : task.results.length ? completed + '/' + task.results.length + ' 已完成' : '草稿'}</small></span>
            </button>
            <button type="button" className="icon-btn icon-btn-sm icon-btn-danger" disabled={busy} aria-label={'删除 ' + task.name} onClick={() => { if (window.confirm('确定删除“' + task.name + '”吗？此操作无法撤销。')) deleteTask(task.id); }}><Trash2 size={14} /></button>
          </div>;
        })}
      </div>
    </ModuleDrawer>
  );
}
