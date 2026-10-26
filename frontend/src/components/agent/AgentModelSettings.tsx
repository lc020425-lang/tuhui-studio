import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { AgentImageModelOption, AgentLanguageModelOption } from '../../api/agent';
import { agentImageModelValue } from '../../services/agentModels';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { OverlayPortal } from '../common/OverlayPortal';
import { ParamSelect } from '../workspace/ParamSelect';

interface AgentModelSettingsProps {
  open: boolean;
  anchorRef: RefObject<HTMLButtonElement>;
  onClose: () => void;
  models: AgentLanguageModelOption[];
  model: string;
  defaultModel: string;
  imageModels: AgentImageModelOption[];
  imageModel: string;
  defaultImageModel: AgentImageModelOption | null;
  loading: boolean;
  streaming: boolean;
  modelsError: string;
  imageModelsError: string;
  onModelChange: (value: string) => void;
  onImageModelChange: (value: string) => void;
  onReloadModels: () => void;
}

export function AgentModelSettings({ open, anchorRef, onClose, models, model, defaultModel, imageModels, imageModel, defaultImageModel, loading, streaming, modelsError, imageModelsError, onModelChange, onImageModelChange, onReloadModels }: AgentModelSettingsProps) {
  const ref = useDialogFocus<HTMLDivElement>(open, onClose);
  const [position, setPosition] = useState({ top: 64, left: 12, width: 340, maxHeight: 480 });
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(340, window.innerWidth - 24);
      const top = Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - 180));
      setPosition({ width, top, left: Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12)), maxHeight: window.innerHeight - top - 12 });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => { window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); };
  }, [open, anchorRef]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target) && !anchorRef.current?.contains(event.target)) onClose();
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open, onClose, anchorRef, ref]);
  if (!open) return null;
  const languageRecommended = models.find(option => option.value === defaultModel);
  const alreadyRecommended = model === defaultModel && !imageModel;
  return <OverlayPortal>
    <div ref={ref} id="agent-model-settings" role="dialog" aria-label="模型设置" tabIndex={-1} className="agent-model-settings" style={position}>
      <header><h2>模型设置</h2><button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭模型设置"><X size={16} /></button></header>
      <p className="agent-model-settings-intro">默认使用管理员推荐模型，也可以按需切换。</p>
      <div className="agent-model-settings-fields">
        <label className="field"><span className="field-label">语言模型</span>
          <ParamSelect block ariaLabel="语言模型" value={model} disabled={loading || streaming || !models.length} onChange={onModelChange}>
            {!models.length && <option value="">{loading ? '正在加载…' : '未配置语言模型'}</option>}
            {models.map(option => <option key={option.value} value={option.value}>{option.value === defaultModel ? '管理员推荐 · ' : ''}{option.label}</option>)}
          </ParamSelect>
          <span className="field-hint">理解需求、组织提示词与文字回复</span>
        </label>
        <label className="field"><span className="field-label">生图模型</span>
          <ParamSelect block ariaLabel="生图模型" value={imageModel} disabled={loading || streaming} onChange={onImageModelChange}>
            <option value="">{loading ? '正在加载…' : defaultImageModel ? '管理员推荐 · ' + defaultImageModel.label : imageModelsError ? '推荐模型暂不可用' : '管理员推荐（未配置）'}</option>
            {imageModel && !imageModels.some(option => agentImageModelValue(option) === imageModel) && <option value={imageModel}>所选生图模型已不可用</option>}
            {imageModels.map(option => <option key={agentImageModelValue(option)} value={agentImageModelValue(option)}>{option.label}</option>)}
          </ParamSelect>
          <span className="field-hint">用于此对话后续的图片生成</span>
        </label>
        {(modelsError || imageModelsError) && <div className="field-error" role="alert"><p>{modelsError || imageModelsError}</p><button type="button" className="text-link" disabled={loading || streaming} onClick={onReloadModels}>重新加载模型</button></div>}
      </div>
      <footer><button type="button" className="btn-quiet btn-sm" disabled={loading || streaming || alreadyRecommended || !languageRecommended} onClick={() => { onModelChange(defaultModel); onImageModelChange(''); }}><RotateCcw size={14} />恢复管理员推荐</button>{alreadyRecommended && <span>正在使用推荐模型</span>}</footer>
    </div>
  </OverlayPortal>;
}
