import { useCallback, useState } from 'react';
import { AlertCircle, Bookmark, BookmarkCheck, CheckCircle2, Columns2, Download, Film, Gem, LoaderCircle, Maximize2, SlidersHorizontal } from 'lucide-react';
import type { GenerateResult } from '../../store';
import { formatGenerationTimings, GenerationFlow, generationPhaseLabel } from '../common/GenerationFlow';
import { ImageCompareModal } from '../common/ImageCompareModal';
import { MasterDownload } from '../common/MasterDownload';
import { ProgressiveImage } from '../common/ProgressiveImage';
import { AssetActions } from './AssetActions';
import { useGenerateStore } from '../../store';

function ResultStatus({ result }: { result: GenerateResult }) {
  if (result.status === 'pending') return <span className="badge badge-on-media"><LoaderCircle size={11} className="animate-spin" />{generationPhaseLabel(result.phase)}</span>;
  if (result.status === 'failed') return <span className="badge badge-danger"><AlertCircle size={11} />失败</span>;
  if (result.kept) return <span className="badge badge-on-media is-kept"><BookmarkCheck size={11} />已保存</span>;
  return <span className="badge badge-on-media"><CheckCircle2 size={11} />已完成</span>;
}

/** Actionable troubleshooting hint for structured upstream failure codes. */
export function failureHintForResult(result: Pick<GenerateResult, 'failureCode' | 'retryable'>): string | null {
  switch (result.failureCode) {
    case 'upstream_account_unavailable':
    case 'no_available_account':
    case 'upstream_rate_limit':
      return '通道账号池当前繁忙，建议将并发张数调至 1–2 张并稍后重试';
    case 'upstream_quota_exceeded':
    case 'insufficient_quota':
    case 'image_quota_exhausted':
      return '当前生图通道额度已用尽，请联系管理员补充账号池或切换其他模型通道';
    case 'content_policy_violation':
      return '触发内容审核拦截，请调整提示词或参考图（商业服饰人像可切换宽松审核）';
    case 'text_review_only':
    case 'upstream_text_reply':
      return '上游模型仅返回了文字而未出图，请明确补充画面主体与出图指令后重试';
    default:
      return null;
  }
}

/** CSS aspect-ratio for a "W:H" request, so placeholders hold their final size while generating. */
export function aspectRatioStyle(ratio?: string): string | undefined {
  const [width, height] = (ratio || '').split(':').map(Number);
  return width > 0 && height > 0 ? `${width} / ${height}` : undefined;
}

/** Side-by-side 2-column compare container doubles the single-image width so portraits never squeeze into vertical slits. */
export function compareAspectRatioStyle(ratio?: string, width?: number, height?: number): string {
  let single = 1;
  if (width && height && width > 0 && height > 0) {
    single = width / height;
  } else {
    const [rw, rh] = (ratio || '').split(':').map(Number);
    if (rw > 0 && rh > 0) single = rw / rh;
  }
  const doubled = Math.min(2.67, Math.max(1, single * 2));
  return String(Number(doubled.toFixed(4)));
}

export function ResultCard({
  result, index, selected, onToggleSelect, sourceImage, comparing, onToggleCompare,
  keeping, onKeep, onDownload, onPreview, onVisible, placeholderRatio, fallbackPrompt,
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
}) {
  const params = useGenerateStore(state => state.params);
  const completed = result.status === 'completed' && Boolean(result.imageUrl);
  const prompt = result.scenePrompt || fallbackPrompt;
  // Results of one task share its prompt; repeating it on every card is noise. Scene results carry their own.
  const showPrompt = Boolean(prompt && (result.scene || result.sceneGoal));
  const timings = completed ? formatGenerationTimings(result.timings) : '';
  const label = result.scene || `#${index + 1}`;
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [loadedSrc, setLoadedSrc] = useState('');
  const [naturalDims, setNaturalDims] = useState<{ src: string; width: number; height: number } | null>(null);

  const effectiveRatio = result.requestedRatio || placeholderRatio;
  const displayWidth = result.width || (naturalDims?.src === result.imageUrl ? naturalDims.width : undefined);
  const displayHeight = result.height || (naturalDims?.src === result.imageUrl ? naturalDims.height : undefined);
  const mediaLoaded = Boolean(completed && loadedSrc === result.imageUrl);

  const handleImageVisible = useCallback(() => {
    if (result.imageUrl) setLoadedSrc(result.imageUrl);
    onVisible();
  }, [onVisible, result.imageUrl]);

  const handleImageDimensions = useCallback((width: number, height: number) => {
    if (!result.imageUrl || width <= 0 || height <= 0) return;
    setNaturalDims(prev => (
      prev?.src === result.imageUrl && prev.width === width && prev.height === height
        ? prev
        : { src: result.imageUrl, width, height }
    ));
  }, [result.imageUrl]);

  const knownRatioStyle = displayWidth && displayHeight
    ? `${displayWidth} / ${displayHeight}`
    : aspectRatioStyle(effectiveRatio);
  const mediaStyle = completed && comparing && sourceImage
    ? { aspectRatio: compareAspectRatioStyle(effectiveRatio, displayWidth, displayHeight) }
    : completed && mediaLoaded
      ? undefined
      : { aspectRatio: knownRatioStyle || '4 / 3' };

  const dimsTooltipParts: string[] = [];
  if (displayWidth && displayHeight) dimsTooltipParts.push(`输出像素 ${displayWidth}×${displayHeight}`);
  if (result.requestedWidth && result.requestedHeight && (result.requestedWidth !== displayWidth || result.requestedHeight !== displayHeight)) {
    dimsTooltipParts.push(`目标 ${result.requestedWidth}×${result.requestedHeight}`);
  }
  if (result.upscaled) dimsTooltipParts.push('已超清放大');
  if (result.cropped) dimsTooltipParts.push('已无边裁剪适配比例');
  const dimsTooltip = dimsTooltipParts.join(' · ');
  const failureHint = result.status === 'failed' ? failureHintForResult(result) : null;

  return (
    <article id={'generation-result-' + result.id} className={'result-card is-' + result.status + (selected ? ' is-selected' : '')} aria-label={`第 ${index + 1} 张结果`}>
      <div className="result-media" style={mediaStyle}>
        {result.status === 'pending' && (
          <div className="result-placeholder">
            {result.scene ? <span>正在生成「{result.scene}」</span> : null}
            <GenerationFlow phase={result.phase} attempt={result.attempt} timings={result.timings} phaseStartedAt={result.phaseStartedAt} startedAt={result.submittedAt} expectedMs={result.expectedMs} />
            {result.error ? <span className="result-placeholder-note">{result.error}</span> : null}
          </div>
        )}
        {result.status === 'failed' && (
          <div className="result-placeholder is-failed">
            <AlertCircle size={20} />
            <span>{result.error || '生成失败'}</span>
            {failureHint ? <small className="result-failure-hint text-xs opacity-80">{failureHint}</small> : null}
            {result.attempt || result.timings ? <GenerationFlow phase={result.phase} attempt={result.attempt} timings={result.timings} /> : null}
          </div>
        )}
        {completed && (comparing && sourceImage ? (
          <div className="result-compare">
            <div><span className="badge badge-on-media">原图</span><img src={sourceImage} alt="原图" /></div>
            <button type="button" onClick={onPreview} aria-label={'查看第 ' + (index + 1) + ' 张图片'}>
              <span className="badge badge-on-media">结果</span>
              <ProgressiveImage src={result.imageUrl} placeholder={result.thumbnailUrl} onVisible={handleImageVisible} onDimensions={handleImageDimensions} alt={prompt || label} />
            </button>
          </div>
        ) : (
          <button type="button" className="result-open" onClick={onPreview} aria-label={'查看第 ' + (index + 1) + ' 张图片'}>
            <ProgressiveImage src={result.imageUrl} placeholder={result.thumbnailUrl} onVisible={handleImageVisible} onDimensions={handleImageDimensions} alt={prompt || label} />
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
              <>
                <button type="button" onClick={onToggleCompare} className="result-action" aria-pressed={comparing} title={comparing ? '只看结果' : '与原图对比'}>
                  <Columns2 size={14} /><span>{comparing ? '结果' : '对比'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCompareModalOpen(true)}
                  className="result-action"
                  title="滑杆对比原图与生成图"
                  aria-label={'滑杆对比第 ' + (index + 1) + ' 张图片'}
                >
                  <SlidersHorizontal size={14} />
                </button>
              </>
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
          {completed && displayWidth && displayHeight ? (
            <span className="result-dims tabular" title={dimsTooltip}>
              {displayWidth}×{displayHeight}
            </span>
          ) : null}
          {completed && result.upscaled ? <span className="result-dim-flag">超清</span> : null}
          {completed && result.cropped ? <span className="result-dim-flag">比例裁剪</span> : null}
          {timings && <span className="result-timings" title={timings}>{timings}</span>}
          {result.status === 'pending' && <span className="result-timings">{generationPhaseLabel(result.phase)}…</span>}
        </div>
        {completed && result.masterAvailable && (
          <MasterDownload id={result.id} width={result.originalWidth} height={result.originalHeight} />
        )}
        {result.sceneGoal && <p className="result-goal">{result.sceneGoal}</p>}
        {showPrompt && <p className="result-prompt">{prompt}</p>}
        {completed && (
          <AssetActions
            imageUrl={result.imageUrl}
            prompt={prompt || params.prompt}
            model={params.model}
            width={displayWidth}
            height={displayHeight}
            sourceRef={{ page: '/workspace', messageId: result.id }}
          />
        )}
      </div>
      {completed && sourceImage && (
        <ImageCompareModal
          open={compareModalOpen}
          beforeUrl={sourceImage}
          afterUrl={result.imageUrl}
          beforeLabel="参考原图"
          afterLabel={label}
          title={`${label} · 原图与生成结果对比`}
          subtitle={prompt}
          onClose={() => setCompareModalOpen(false)}
          onDownloadAfter={onDownload}
        />
      )}
    </article>
  );
}

export function BatchSelectionBar({
  allSelected,
  selectedCount,
  selectableCount,
  handoffBusy = false,
  onToggleAll,
  onKeep,
  onDownload,
  onSendToGemini,
  onSendToVideo,
}: {
  allSelected: boolean;
  selectedCount: number;
  selectableCount: number;
  handoffBusy?: boolean;
  onToggleAll: () => void;
  onKeep: () => void;
  onDownload: () => void;
  onSendToGemini?: () => void;
  onSendToVideo?: () => void;
}) {
  const videoLabel = selectedCount === 2 ? '首尾帧生视频' : selectedCount > 2 ? '多图参考视频' : '转视频';
  return (
    <div className="batch-bar">
      <label className="batch-bar-check">
        <input type="checkbox" checked={allSelected} onChange={onToggleAll} disabled={!selectableCount} /> 全选
      </label>
      <span className="batch-bar-count tabular">已选 {selectedCount}/{selectableCount}</span>
      <div className="batch-bar-actions">
        {onSendToGemini && (
          <button type="button" onClick={onSendToGemini} disabled={!selectedCount || handoffBusy} className="btn-ghost btn-sm" title="将所选结果作为多图参考送入 Gemini 创意工坊融合精修">
            <Gem size={13} />{selectedCount > 1 ? '送 Gemini 融合' : '送 Gemini'}
          </button>
        )}
        {onSendToVideo && (
          <button type="button" onClick={onSendToVideo} disabled={!selectedCount || handoffBusy} className="btn-ghost btn-sm" title={selectedCount === 2 ? '将所选 2 张图作为首尾帧送入视频工坊生成过渡视频' : '将所选图片送入视频工坊生成动态视频'}>
            <Film size={13} />{videoLabel}
          </button>
        )}
        <button type="button" onClick={onKeep} disabled={!selectedCount} className="btn-ghost btn-sm"><Bookmark size={13} />保存所选</button>
        <button type="button" onClick={onDownload} disabled={!selectedCount} className="btn-ghost btn-sm"><Download size={13} />批量下载</button>
      </div>
    </div>
  );
}
