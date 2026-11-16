import { AlertCircle, Bookmark, BookmarkCheck, CheckCircle2, Columns2, Download, LoaderCircle, Maximize2 } from 'lucide-react';
import type { GenerateResult } from '../../store';
import { formatGenerationTimings, GenerationFlow, generationPhaseLabel } from '../common/GenerationFlow';
import { ProgressiveImage } from '../common/ProgressiveImage';
import { AssetActions } from './AssetActions';
import { useGenerateStore } from '../../store';

function ResultStatus({ result }: { result: GenerateResult }) {
  if (result.status === 'unconfirmed') return <span className="badge badge-on-media"><AlertCircle size={11} />提交待确认</span>;
  if (result.status === 'pending' && result.id.startsWith('pending-')) return <span className="badge badge-on-media"><LoaderCircle size={11} className="animate-spin" />{result.confirmationStartedAt ? '确认提交中' : '正在提交'}</span>;
  if (result.status === 'pending') return <span className="badge badge-on-media"><LoaderCircle size={11} className="animate-spin" />{generationPhaseLabel(result.phase)}</span>;
  if (result.status === 'failed') return <span className="badge badge-danger"><AlertCircle size={11} />失败</span>;
  if (result.kept) return <span className="badge badge-on-media is-kept"><BookmarkCheck size={11} />已保存</span>;
  return <span className="badge badge-on-media"><CheckCircle2 size={11} />已完成</span>;
}

/** CSS aspect-ratio for a "W:H" request, so placeholders hold their final size while generating. */
export function aspectRatioStyle(ratio?: string): string | undefined {
  const [width, height] = (ratio || '').split(':').map(Number);
  return width > 0 && height > 0 ? `${width} / ${height}` : undefined;
}

export function ResultCard({
  result, index, selected, onToggleSelect, sourceImage, comparing, onToggleCompare,
  keeping, onKeep, onDownload, onPreview, onVisible, placeholderRatio, fallbackPrompt, onRetrySubmission,
}: {
  result: GenerateResult;
  index: number;
  selected: boolean;
  onToggleSelect: () => void;
  /** First reference image of the task; enables before/after comparison. */
  sourceImage?: string;
  comparing: boolean;
  onToggleCompare: () => void;
  keeping: boolean;
  onKeep: () => void;
  onDownload: () => void;
  onPreview: () => void;
  onVisible: () => void;
  placeholderRatio?: string;
  fallbackPrompt?: string;
  onRetrySubmission?: () => void;
}) {
  const params = useGenerateStore(state => state.params);
  const completed = result.status === 'completed' && Boolean(result.imageUrl);
  const prompt = result.scenePrompt || fallbackPrompt;
  // Results of one task share its prompt; repeating it on every card is noise. Scene results carry their own.
  const showPrompt = Boolean(prompt && (result.scene || result.sceneGoal));
  const timings = completed ? formatGenerationTimings(result.timings) : '';
  const label = result.scene || `#${index + 1}`;

  return (
    <article id={'generation-result-' + result.id} className={'result-card is-' + result.status + (selected ? ' is-selected' : '')} aria-label={`第 ${index + 1} 张结果`}>
      <div className="result-media" style={completed && !comparing ? undefined : { aspectRatio: aspectRatioStyle(placeholderRatio) || '4 / 3' }}>
        {result.status === 'pending' && (
          <div className="result-placeholder">
            {result.scene ? <span>正在生成「{result.scene}」</span> : null}
            {result.id.startsWith('pending-')
              ? <span>{result.confirmationStartedAt ? '正在确认服务器是否已接单…' : '正在提交图片请求…'}</span>
              : <GenerationFlow phase={result.phase} attempt={result.attempt} timings={result.timings} phaseStartedAt={result.phaseStartedAt} startedAt={result.submittedAt} expectedMs={result.expectedMs} />}
            {result.error ? <span className="result-placeholder-note">{result.error}</span> : null}
          </div>
        )}
        {result.status === 'unconfirmed' && (
          <div className="result-placeholder">
            <AlertCircle size={20} />
            <span>{result.error || '提交结果尚未确认，请检查网络后重试。'}</span>
            {result.idempotencyKey && onRetrySubmission && <button type="button" className="btn-ghost btn-sm" onClick={onRetrySubmission} aria-label={`重试第 ${index + 1} 张提交`}>重试提交</button>}
          </div>
        )}
        {result.status === 'failed' && (
          <div className="result-placeholder is-failed">
            <AlertCircle size={20} />
            <span>{result.error || '生成失败'}</span>
            {result.attempt || result.timings ? <GenerationFlow phase={result.phase} attempt={result.attempt} timings={result.timings} /> : null}
          </div>
        )}
        {completed && (comparing && sourceImage ? (
          <div className="result-compare">
            <div><span className="badge badge-on-media">原图</span><img src={sourceImage} alt="原图" /></div>
            <button type="button" onClick={onPreview} aria-label={'查看第 ' + (index + 1) + ' 张图片'}>
              <span className="badge badge-on-media">结果</span>
              <ProgressiveImage src={result.imageUrl} placeholder={result.thumbnailUrl} onVisible={onVisible} alt={prompt || label} />
            </button>
          </div>
        ) : (
          <button type="button" className="result-open" onClick={onPreview} aria-label={'查看第 ' + (index + 1) + ' 张图片'}>
            <ProgressiveImage src={result.imageUrl} placeholder={result.thumbnailUrl} onVisible={onVisible} alt={prompt || label} />
          </button>
        ))}

        <div className="result-overlay-top">
          <label className="result-check" title={completed ? '选择' : '完成后可选择'}>
            <input type="checkbox" checked={selected} onChange={onToggleSelect} disabled={result.status !== 'completed'} aria-label={`选择第 ${index + 1} 张`} />
          </label>
          <ResultStatus result={result} />
        </div>

        {completed && (
          <div className="result-actions">
            {sourceImage && (
              <button type="button" onClick={onToggleCompare} className="result-action" aria-pressed={comparing} title={comparing ? '只看结果' : '与原图对比'}>
                <Columns2 size={14} /><span>{comparing ? '结果' : '对比'}</span>
              </button>
            )}
            <button type="button" onClick={onKeep} disabled={keeping} className="result-action" title={result.kept ? '取消保存' : '保存作品'} aria-label={result.kept ? '取消保存' : '保存作品'}>
              {result.kept ? <BookmarkCheck size={14} /> : <Bookmark size={14} />}
            </button>
            <button type="button" onClick={onDownload} className="result-action" title="下载" aria-label={'下载第 ' + (index + 1) + ' 张图片'}>
              <Download size={14} />
            </button>
            <button type="button" onClick={onPreview} className="result-action" title="查看大图" aria-label={'放大查看第 ' + (index + 1) + ' 张图片'}>
              <Maximize2 size={14} />
            </button>
          </div>
        )}
      </div>

      <div className="result-meta" title={prompt}>
        <div className="result-meta-row">
          <span className="result-index">{label}</span>
          {timings && <span className="result-timings" title={timings}>{timings}</span>}
          {result.status === 'pending' && <span className="result-timings">{result.id.startsWith('pending-') ? '等待服务器接单' : generationPhaseLabel(result.phase)}…</span>}
          {result.status === 'unconfirmed' && <span className="result-timings">提交待确认</span>}
        </div>
        {result.sceneGoal && <p className="result-goal">{result.sceneGoal}</p>}
        {showPrompt && <p className="result-prompt">{prompt}</p>}
        {completed && <AssetActions imageUrl={result.imageUrl} prompt={prompt || params.prompt} model={params.model} sourceRef={{ page: '/workspace', messageId: result.id }} />}
      </div>
    </article>
  );
}

export function BatchSelectionBar({ allSelected, selectedCount, selectableCount, onToggleAll, onKeep, onDownload }: {
  allSelected: boolean;
  selectedCount: number;
  selectableCount: number;
  onToggleAll: () => void;
  onKeep: () => void;
  onDownload: () => void;
}) {
  return (
    <div className="batch-bar">
      <label className="batch-bar-check">
        <input type="checkbox" checked={allSelected} onChange={onToggleAll} disabled={!selectableCount} /> 全选
      </label>
      <span className="batch-bar-count tabular">已选 {selectedCount}/{selectableCount}</span>
      <div className="batch-bar-actions">
        <button type="button" onClick={onKeep} disabled={!selectedCount} className="btn-ghost btn-sm"><Bookmark size={13} />保存所选</button>
        <button type="button" onClick={onDownload} disabled={!selectedCount} className="btn-ghost btn-sm"><Download size={13} />批量下载</button>
      </div>
    </div>
  );
}
