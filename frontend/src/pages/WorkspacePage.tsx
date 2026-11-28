import { useState } from 'react';
import { Gem, History, Plus } from 'lucide-react';
import { Link, useInRouterContext } from 'react-router-dom';
import { useGenerateStore } from '../store';
import { WorkspaceTaskHistory } from '../components/workspace/WorkspaceTaskHistory';
import { ProductImagePage } from './ProductImagePage';
import { PageToolbar } from '../components/layout/PageToolbar';

function GeminiStudioShortcut() {
  const inRouter = useInRouterContext();
  if (!inRouter) return null;
  return (
    <Link to="/gemini-studio" className="studio-switch-link" title="原生 4K、14 种超宽比例、思考规划、联网搜索与多轮连续精修">
      <Gem size={14} aria-hidden="true" />
      <span>Gemini 创意工坊</span>
    </Link>
  );
}

/** GPT 电商工坊：聚焦高保真商品精修、透明底免抠与多图批量并发出图。 */
export function WorkspacePage() {
  const [historyOpen, setHistoryOpen] = useState(false);
  const createTask = useGenerateStore(state => state.createTask);

  return (
    <div className="workspace-module page-fill">
      <PageToolbar>
        <div className="studio-topbar">
          <button
            type="button"
            className={`studio-topbar-btn${historyOpen ? ' is-active' : ''}`}
            aria-label="最近任务"
            aria-expanded={historyOpen}
            aria-controls="workspace-tasks"
            onClick={() => setHistoryOpen(true)}
          >
            <History size={15} aria-hidden="true" />
            <span className="studio-topbar-btn-label">最近任务</span>
          </button>

          <div className="studio-topbar-actions">
            <GeminiStudioShortcut />
            <button
              type="button"
              className="studio-primary-btn"
              aria-label="新建商品出图任务"
              title="新建批次任务"
              onClick={() => createTask()}
            >
              <Plus size={14} aria-hidden="true" />
              <span>新建批次</span>
            </button>
          </div>
        </div>
      </PageToolbar>
      <WorkspaceTaskHistory open={historyOpen} onClose={() => setHistoryOpen(false)} />
      <ProductImagePage />
    </div>
  );
}
