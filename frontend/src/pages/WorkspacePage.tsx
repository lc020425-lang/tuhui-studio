import { useState } from 'react';
import { Gem, History, PanelLeft, PanelRight, Plus } from 'lucide-react';
import { Link, useInRouterContext } from 'react-router-dom';
import { useGenerateStore } from '../store';
import { WorkspaceTaskHistory } from '../components/workspace/WorkspaceTaskHistory';
import { ProductImagePage } from './ProductImagePage';
import { useStudioPanels } from '../features/studio/useStudioPanels';
import { PageToolbar } from '../components/layout/PageToolbar';
import { OpticalBackdropSwitch, useOpticalBackdrop } from '../components/common/OpticalBackdropSwitch';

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

/** GPT 电商工坊：对话式创作台与异步多图批量并发出图。 */
export function WorkspacePage() {
  const [historyOpen, setHistoryOpen] = useState(false);
  const { leftOpen, rightOpen, toggle, onDismissDrawer } = useStudioPanels();
  const [backdrop, setBackdrop] = useOpticalBackdrop();
  const createTask = useGenerateStore(state => state.createTask);

  return (
    <div className="workspace-module page-fill">
      <PageToolbar>
        <div className="studio-topbar gpt-studio-topbar">
          <button
            type="button"
            className={`studio-topbar-icon-btn${leftOpen ? ' is-active' : ''}`}
            aria-label="切换批次列表"
            aria-expanded={leftOpen}
            title="切换左侧批次列表"
            onClick={() => toggle('left')}
          >
            <PanelLeft size={15} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={`studio-topbar-btn${historyOpen ? ' is-active' : ''}`}
            aria-label="最近任务"
            title="最近任务"
            aria-expanded={historyOpen}
            aria-controls="workspace-tasks"
            onClick={() => { onDismissDrawer?.(); setHistoryOpen(true); }}
          >
            <History size={15} aria-hidden="true" />
            <span className="studio-topbar-btn-label">最近任务</span>
          </button>

          <div className="studio-topbar-actions">
            <GeminiStudioShortcut />
            <span className="gpt-topbar-backdrop">
              <OpticalBackdropSwitch value={backdrop} onChange={setBackdrop} compact />
            </span>
            <button
              type="button"
              className="studio-primary-btn"
              aria-label="新建商品出图任务"
              title="新建批次任务"
              onClick={() => { onDismissDrawer?.(); createTask(); }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>新建批次</span>
            </button>
            <button
              type="button"
              className={`studio-topbar-icon-btn${rightOpen ? ' is-active' : ''}`}
              aria-label="切换参数面板"
              aria-expanded={rightOpen}
              title="切换右侧创作配置面板"
              onClick={() => toggle('right')}
            >
              <PanelRight size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </PageToolbar>
      <WorkspaceTaskHistory open={historyOpen} onClose={() => setHistoryOpen(false)} />
      <ProductImagePage
        onDismissDrawer={onDismissDrawer}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        backdrop={backdrop}
        onBackdropChange={setBackdrop}
      />
    </div>
  );
}
