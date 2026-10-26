import { lazy, Suspense, useState } from 'react';
import { History, MessageSquare, Package, Plus } from 'lucide-react';
import { useGenerateStore } from '../store';
import { WorkspaceTaskHistory } from '../components/workspace/WorkspaceTaskHistory';
import { ConversationImagePage } from './ConversationImagePage';
import { PageToolbar } from '../components/layout/PageToolbar';

const ProductImagePage = lazy(() => import('./ProductImagePage').then(module => ({ default: module.ProductImagePage })));

/** Both creation views share the account-scoped prompt, model selection and task history. */
export function WorkspacePage() {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [view, setView] = useState<'conversation' | 'product'>('conversation');
  const createTask = useGenerateStore(state => state.createTask);

  return (
    <div className="workspace-module page-fill">
      <PageToolbar>
        <div className="workspace-toolbar">
          <button type="button" className="btn-quiet btn-sm" aria-label="最近任务" aria-expanded={historyOpen} aria-controls="workspace-tasks" onClick={() => setHistoryOpen(true)}>
            <History size={16} /><span className="workspace-toolbar-label">最近任务</span>
          </button>
          <div className="segmented" role="group" aria-label="商品出图方式">
            <button type="button" aria-pressed={view === 'conversation'} onClick={() => setView('conversation')}><MessageSquare size={15} />对话生图</button>
            <button type="button" aria-pressed={view === 'product'} onClick={() => setView('product')}><Package size={15} />商品创作</button>
          </div>
          <button type="button" className="icon-btn" aria-label="新建商品出图任务" title="新建任务" onClick={() => createTask()}><Plus size={17} /></button>
        </div>
      </PageToolbar>
      <WorkspaceTaskHistory open={historyOpen} onClose={() => setHistoryOpen(false)} />
      <Suspense fallback={<div className="workspace-view-loading" role="status"><span className="spinner" />正在加载创作工作台…</div>}>
        {view === 'conversation' ? <ConversationImagePage /> : <ProductImagePage />}
      </Suspense>
    </div>
  );
}
