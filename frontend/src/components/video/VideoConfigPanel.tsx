import { useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Clapperboard,
  Film,
  Link2,
  LoaderCircle,
  Lock,
  Plus,
  Sparkles,
  Trash2,
  Unlink2,
  UploadCloud,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  providerModelLabel,
  uploadVideoImage,
  uploadVideoSource,
  type PublicProvider,
  type VideoGenerationMode,
} from '../../api';
import { requestVideoDirectorScript, type VideoDirectorScript } from './directorApi';
import { TeamSkillPicker } from '../agent/TeamSkillPicker';
import { ParamSelect } from '../workspace/ParamSelect';
import { CatalogStatusAlert } from '../common/CatalogStatusAlert';
import {
  MAX_VIDEO_IMAGE_BYTES,
  MAX_VIDEO_SOURCE_BYTES,
  VIDEO_CAMERA_CHIPS,
  VIDEO_DURATIONS,
  VIDEO_EDIT_CHIPS,
  VIDEO_EXTEND_CHIPS,
  VIDEO_QUICK_SCENES,
  VIDEO_RESOLUTION_TIERS,
  VIDEO_SIZE_PRESETS,
  isGeminiVideoProvider,
  isGrokEditModelName,
  isGrokProtocolProvider,
  isModernVideoProvider,
  isOpenAIVideoProvider,
  maxDurationForModel,
  maxReferencesForModel,
  maxResolutionForModel,
  minDurationForModel,
  resolutionTierForSize,
  supportsAudioToggleForModel,
  supportsCameraFixedForModel,
  supportsExtendedRatiosForModel,
  videoProtocolLabel,
  type VideoAspectRatio,
  type VideoFormState,
  type VideoModeMeta,
  type VideoResolutionTier,
} from './videoPresets';

function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      reject(new Error('请选择 PNG、JPG 或 WebP 图片'));
      return;
    }
    if (file.size > MAX_VIDEO_IMAGE_BYTES) {
      reject(new Error('图片不能超过 5MB'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片读取失败')));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

function readVideoFile(file: File, isGemini: boolean): Promise<{ dataUrl: string; duration: number | null }> {
  return new Promise((resolve, reject) => {
    if (!['video/mp4', 'video/quicktime', 'video/webm'].includes(file.type)) {
      reject(new Error('请选择 MP4、MOV 或 WebM 视频文件'));
      return;
    }
    const maxBytes = isGemini ? MAX_VIDEO_SOURCE_BYTES : 25 * 1024 * 1024;
    if (file.size > maxBytes) {
      reject(new Error(isGemini ? '源视频不能超过 50MB' : '源视频不能超过 25MB（建议 8.7 秒以内 720p MP4）'));
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    const finishRead = (duration: number | null) => {
      URL.revokeObjectURL(objectUrl);
      const reader = new FileReader();
      reader.onload = () =>
        typeof reader.result === 'string'
          ? resolve({ dataUrl: reader.result, duration })
          : reject(new Error('视频读取失败'));
      reader.onerror = () => reject(new Error('视频读取失败'));
      reader.readAsDataURL(file);
    };
    probe.onloadedmetadata = () => finishRead(Number.isFinite(probe.duration) ? probe.duration : null);
    probe.onerror = () => finishRead(null);
    probe.src = objectUrl;
  });
}

function VideoImageInput({
  value,
  label,
  uploadKey,
  compact = false,
  onChange,
  onUploadingChange,
}: {
  value: string;
  label: string;
  uploadKey: string;
  compact?: boolean;
  onChange: (url: string) => void;
  onUploadingChange: (key: string, uploading: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);

  const selectFile = async (file: File) => {
    setUploading(true);
    onUploadingChange(uploadKey, true);
    try {
      const image = await readImageFile(file);
      const hosted = await uploadVideoImage({ image, name: file.name });
      onChange(hosted.url);
      toast.success('图片上传完成');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '图片上传失败');
    } finally {
      setUploading(false);
      onUploadingChange(uploadKey, false);
    }
  };

  return (
    <div className="field">
      <span className="field-label">{label}</span>
      {value ? (
        <div className={'video-image-preview' + (compact ? ' is-compact' : '')}>
          <img src={value} alt={label} />
          <div className="video-image-actions">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={uploading}
              className="result-action"
              title="重新选择"
              aria-label={`重新选择${label}`}
            >
              {uploading ? <LoaderCircle size={14} className="animate-spin" /> : <UploadCloud size={14} />}
            </button>
            <button
              type="button"
              onClick={() => onChange('')}
              disabled={uploading}
              className="result-action"
              title="删除图片"
              aria-label={`删除${label}`}
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={event => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={event => {
            event.preventDefault();
            setDragging(false);
            const file = event.dataTransfer.files?.[0];
            if (file) void selectFile(file);
          }}
          disabled={uploading}
          className={'dropzone video-image-drop' + (compact ? ' is-compact' : '') + (dragging ? ' is-dragging' : '')}
        >
          <span className="dropzone-icon">
            {uploading ? <LoaderCircle size={18} className="animate-spin" /> : <UploadCloud size={18} />}
          </span>
          <strong>{uploading ? '正在上传' : compact ? '上传图片' : '选择本地图片'}</strong>
          {!compact && <small>拖入图片，或粘贴下方公开 URL</small>}
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={event => {
          const file = event.target.files?.[0];
          if (file) void selectFile(file);
          event.target.value = '';
        }}
      />
      <input
        type="url"
        value={value}
        onChange={event => onChange(event.target.value)}
        className="input-field text-xs"
        placeholder="或粘贴公开图片 URL"
        disabled={uploading}
        aria-label={`${label} URL`}
      />
    </div>
  );
}

function VideoSourceInput({
  value,
  mode,
  isGemini,
  onChange,
  onUploadingChange,
}: {
  value: string;
  mode: 'edit' | 'extend';
  isGemini: boolean;
  onChange: (url: string) => void;
  onUploadingChange: (key: string, uploading: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [durationHint, setDurationHint] = useState<string>('');

  const selectFile = async (file: File) => {
    setUploading(true);
    onUploadingChange('source-video', true);
    try {
      const { dataUrl, duration } = await readVideoFile(file, isGemini);
      if (!isGemini && duration !== null && duration > 8.75) {
        toast.error(`当前视频时长 ${duration.toFixed(1)} 秒，Grok 视频编辑要求不超过 8.7 秒`);
        setDurationHint(`检测到时长 ${duration.toFixed(1)}s（超过 Grok 8.7s 上限，可切换 Gemini Omni）`);
      } else if (duration !== null) {
        setDurationHint(`已上传 · 时长 ${duration.toFixed(1)}s`);
      } else {
        setDurationHint('已上传');
      }
      const hosted = await uploadVideoSource({ video: dataUrl, name: file.name });
      onChange(hosted.url);
      toast.success('源视频上传完成');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '源视频上传失败');
    } finally {
      setUploading(false);
      onUploadingChange('source-video', false);
    }
  };

  const title = mode === 'extend' ? '待续写源视频' : '待编辑源视频';
  const defaultLimitHint = isGemini ? 'MP4 / MOV / WebM · ≤50MB' : 'MP4 / MOV / WebM · ≤8.7s · ≤25MB';

  return (
    <div className="field">
      <span className="field-label">
        <span>{title}</span>
        <small className="tabular">{durationHint || defaultLimitHint}</small>
      </span>
      {value ? (
        <div className="video-edit-preview">
          <video src={value} controls muted playsInline className="video-edit-player" />
          <div className="video-image-actions">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={uploading}
              className="result-action"
              title="重新上传视频"
              aria-label="重新上传视频"
            >
              {uploading ? <LoaderCircle size={14} className="animate-spin" /> : <UploadCloud size={14} />}
            </button>
            <button
              type="button"
              onClick={() => {
                onChange('');
                setDurationHint('');
              }}
              disabled={uploading}
              className="result-action"
              title="移除视频"
              aria-label="移除视频"
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={event => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={event => {
            event.preventDefault();
            setDragging(false);
            const file = event.dataTransfer.files?.[0];
            if (file) void selectFile(file);
          }}
          disabled={uploading}
          className={'dropzone video-image-drop' + (dragging ? ' is-dragging' : '')}
        >
          <span className="dropzone-icon">
            {uploading ? <LoaderCircle size={18} className="animate-spin" /> : <Film size={18} />}
          </span>
          <strong>{uploading ? '正在上传视频…' : '拖入或选择本地视频'}</strong>
          <small>
            {mode === 'extend'
              ? '支持 MP4 / MOV / WebM，或在右侧历史成片点「视频续写」'
              : '支持 MP4 / MOV / WebM，或在右侧历史成片点「二次编辑」'}
          </small>
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="video/mp4,video/quicktime,video/webm"
        className="hidden"
        onChange={event => {
          const file = event.target.files?.[0];
          if (file) void selectFile(file);
          event.target.value = '';
        }}
      />
      <input
        type="url"
        value={value}
        onChange={event => onChange(event.target.value)}
        className="input-field text-xs"
        placeholder="或粘贴公开 MP4 视频直链 URL"
        disabled={uploading}
        aria-label={`${title} URL`}
      />
    </div>
  );
}

export function VideoConfigPanel({
  form,
  modes,
  availableProviders,
  totalProviderCount = availableProviders.length,
  providersLoading = false,
  providersError = '',
  selectedProvider,
  hasAssetSource,
  submitting,
  loading,
  uploadingCount,
  submitWarning,
  matchingUnknown,
  submitDisabled,
  onRetryProviders,
  onSelectMode,
  onUpdateForm,
  onSelectProvider,
  onUpdateKeyframe,
  onSwapFirstLast,
  onAddKeyframe,
  onRemoveKeyframe,
  onSelectResolutionTier,
  onSelectSize,
  onSelectDuration,
  onApplyQuickScene,
  onSetImageUploading,
  onSubmit,
}: {
  form: VideoFormState;
  modes: VideoModeMeta[];
  availableProviders: PublicProvider[];
  totalProviderCount?: number;
  providersLoading?: boolean;
  providersError?: string;
  selectedProvider: PublicProvider | undefined;
  hasAssetSource: boolean;
  submitting: boolean;
  loading: boolean;
  uploadingCount: number;
  submitWarning: string;
  matchingUnknown: boolean;
  submitDisabled: boolean;
  onRetryProviders?: () => void;
  onSelectMode: (mode: VideoGenerationMode) => void;
  onUpdateForm: <K extends keyof VideoFormState>(key: K, value: VideoFormState[K]) => void;
  onSelectProvider: (provider: string) => void;
  onUpdateKeyframe: (index: number, value: string) => void;
  onSwapFirstLast: () => void;
  onAddKeyframe: () => void;
  onRemoveKeyframe: (index: number) => void;
  onSelectResolutionTier: (tier: VideoResolutionTier) => void;
  onSelectSize: (width: number, height: number) => void;
  onSelectDuration: (seconds: number) => void;
  onApplyQuickScene: (scene: { prompt: string; aspectRatio?: VideoAspectRatio; duration?: number }) => void;
  onSetImageUploading: (key: string, uploading: boolean) => void;
  onSubmit: () => void;
}) {
  const [showExtendedRatios, setShowExtendedRatios] = useState(false);
  const [directing, setDirecting] = useState(false);
  const [directorInsight, setDirectorInsight] = useState<Pick<VideoDirectorScript, 'cameraSummary' | 'soundDesign'> | null>(null);

  const isModern = isModernVideoProvider(selectedProvider, form.model);
  const isGrok = isGrokProtocolProvider(selectedProvider, form.model);
  const isGemini = isGeminiVideoProvider(selectedProvider, form.model);
  const isOpenAI = isOpenAIVideoProvider(selectedProvider, form.model);
  const supportsAudio = supportsAudioToggleForModel(selectedProvider, form.model);
  const supportsCameraFixed = supportsCameraFixedForModel(selectedProvider, form.model);
  const supportsExtendedRatios = supportsExtendedRatiosForModel(selectedProvider, form.model);
  const maxRes = maxResolutionForModel(form.model, form.mode, selectedProvider);
  const can720p = maxRes !== '480p';
  const can1080p = maxRes === '1080p' || maxRes === '4k';
  const can4k = maxRes === '4k';
  const minDuration = minDurationForModel(form.model, form.mode, selectedProvider);
  const maxDuration = maxDurationForModel(form.model, form.mode, selectedProvider);
  const protocolName = videoProtocolLabel(selectedProvider, form.model);

  const rawTier = resolutionTierForSize(form.width, form.height);
  const resolutionTier: VideoResolutionTier = !can720p
    ? '480p'
    : !can1080p && (rawTier === '1080p' || rawTier === '4k')
      ? '720p'
      : !can4k && rawTier === '4k'
        ? '1080p'
        : rawTier;

  const visibleTiers = useMemo(
    () => (can4k ? VIDEO_RESOLUTION_TIERS : VIDEO_RESOLUTION_TIERS.filter(t => t.id !== '4k')),
    [can4k],
  );

  const allSizesForTier = VIDEO_SIZE_PRESETS[resolutionTier];
  const visibleSizes = useMemo(() => {
    if (isGemini) {
      return allSizesForTier.filter(size => size.ratio === '16:9' || size.ratio === '9:16');
    }
    if (!supportsExtendedRatios) {
      return allSizesForTier.filter(size => !size.extended);
    }
    if (showExtendedRatios) return allSizesForTier;
    return allSizesForTier.filter(
      size => !size.extended || (size.width === form.width && size.height === form.height),
    );
  }, [allSizesForTier, form.height, form.width, isGemini, showExtendedRatios, supportsExtendedRatios]);

  const activeSizePreset =
    visibleSizes.find(size => size.width === form.width && size.height === form.height)
    || allSizesForTier.find(size => size.width === form.width && size.height === form.height)
    || visibleSizes[0]
    || allSizesForTier[0];

  const activeModeMeta = modes.find(m => m.id === form.mode);
  const quickDurations = useMemo(() => {
    if (isGemini) return [3, 5, 8, 10];
    if (form.mode === 'extend') return [3, 5, 8, 10];
    if (maxDuration >= 30) return [5, 8, 10, 15, 30];
    if (maxDuration <= 12) return [4, 5, 8, 10, 12];
    return [5, 8, 10, 15];
  }, [form.mode, isGemini, maxDuration]);

  const appendChip = (text: string) => {
    const current = form.prompt.trim();
    if (current.includes(text)) return;
    const sep = current ? (/[，。,.!！？?；;]$/.test(current) ? ' ' : '，') : '';
    onUpdateForm('prompt', `${current}${sep}${text}`.slice(0, 4000));
  };

  const chips = form.mode === 'edit'
    ? VIDEO_EDIT_CHIPS
    : form.mode === 'extend'
      ? VIDEO_EXTEND_CHIPS
      : VIDEO_CAMERA_CHIPS;
  const maxRefImages = form.mode === 'reference'
    ? maxReferencesForModel(selectedProvider, form.model)
    : 8;
  const showResolutionCard = form.mode !== 'edit' || isGemini;
  const showAspectRatios = form.mode !== 'edit' && form.mode !== 'extend';
  const showDurationControl = form.mode !== 'edit';
  const showBatchCount = form.mode !== 'edit' && form.mode !== 'extend';
  const primaryReferenceUrl = useMemo(() => {
    if (form.mode === 'image') return form.sourceImageUrl.trim();
    if (form.mode === 'first_last' || form.mode === 'reference' || form.mode === 'keyframes') {
      return (form.keyframeUrls.find(url => Boolean(url.trim())) || '').trim();
    }
    return '';
  }, [form.keyframeUrls, form.mode, form.sourceImageUrl]);

  const runDirector = async () => {
    if (directing || submitting) return;
    if (!form.prompt.trim() && !primaryReferenceUrl) {
      toast.error('请先输入简短画面想法，或先上传参考图后再点 AI 分镜导演');
      return;
    }
    setDirecting(true);
    try {
      const result = await requestVideoDirectorScript({
        idea: form.prompt.trim() || undefined,
        mode: form.mode,
        model: form.model || undefined,
        duration: form.duration,
        aspectRatio: form.aspectRatio,
        generateAudio: form.generateAudio,
        referenceImageUrl: primaryReferenceUrl || undefined,
      });
      onUpdateForm('prompt', result.prompt);
      if (form.mode !== 'edit' && !form.negativePrompt.trim() && result.negativePrompt) {
        onUpdateForm('negativePrompt', result.negativePrompt);
      }
      if (showDurationControl && result.suggestedDuration && result.suggestedDuration !== form.duration) {
        onSelectDuration(result.suggestedDuration);
      }
      if (result.cameraSummary || result.soundDesign) {
        setDirectorInsight({
          cameraSummary: result.cameraSummary,
          soundDesign: result.soundDesign,
        });
      }
      toast.success(primaryReferenceUrl ? 'AI 导演已结合参考图生成分镜脚本' : 'AI 导演已生成专业分镜与运镜脚本');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'AI 分镜导演生成失败，请稍后重试');
    } finally {
      setDirecting(false);
    }
  };

  return (
    <section className="video-config" aria-label="视频生成设置">
      <div className="video-config-header">
        <div className="video-mode-pills" role="group" aria-label="视频生成方式">
          {modes.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={'video-mode-pill' + (form.mode === id ? ' is-active' : '')}
              aria-pressed={form.mode === id}
              onClick={() => onSelectMode(id)}
            >
              <Icon size={13.5} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        {activeModeMeta && <p className="video-mode-hint">{activeModeMeta.hint}</p>}
      </div>

      <div className="video-config-scroll">
        {hasAssetSource && (
          <p className="video-handoff-banner">已从已有作品带入提示词、参考图和画面比例；生成前请核对当前视频模型参数。</p>
        )}

        <div className="video-card">
          <div className="param-grid">
            <label className="field">
              <span className="field-label">供应商</span>
              <ParamSelect block ariaLabel="供应商" value={form.provider} onChange={onSelectProvider} disabled={availableProviders.length === 0}>
                {availableProviders.length === 0 && (
                  <option value="">
                    {providersLoading ? '正在加载视频渠道…' : providersError ? '视频渠道加载失败' : '暂无可用供应商'}
                  </option>
                )}
                {availableProviders.map(provider => (
                  <option key={provider.provider} value={provider.provider}>
                    {provider.label || provider.provider}
                  </option>
                ))}
              </ParamSelect>
            </label>
            <label className="field">
              <span className="field-label">模型</span>
              <ParamSelect block ariaLabel="模型" value={form.model} onChange={value => onUpdateForm('model', value)} disabled={!selectedProvider}>
                {!selectedProvider && (
                  <option value="">
                    {providersLoading ? '正在加载视频模型…' : providersError ? '视频模型加载失败' : '暂无可用模型'}
                  </option>
                )}
                {selectedProvider?.models.map(model => (
                  <option key={model} value={model}>
                    {providerModelLabel(selectedProvider, model)}
                  </option>
                ))}
              </ParamSelect>
            </label>
          </div>

          {providersError ? (
            <CatalogStatusAlert
              kind="error"
              endpoint="GET /api/config/providers/video"
              capability="AI 视频生成"
              detail={providersError}
              retrying={providersLoading}
              onRetry={onRetryProviders}
            />
          ) : !providersLoading && availableProviders.length === 0 ? (
            <CatalogStatusAlert
              kind="empty"
              endpoint="GET /api/config/providers/video"
              capability="AI 视频生成"
              detail={
                totalProviderCount === 0
                  ? '视频渠道接口正常，但管理后台尚未启用任何视频供应商或模型。'
                  : '已检测到视频渠道，但当前所选生成模式下暂无匹配模型，请切换其他视频模式或调整后台模型能力。'
              }
              retrying={providersLoading}
              onRetry={onRetryProviders}
            />
          ) : null}

          {form.model && (
            <div className="video-model-badges">
              <span className="video-capability-tag">{protocolName}</span>
              <span className={'video-capability-tag' + (can4k ? ' is-accent' : '')}>
                最高 {maxRes === '4k' ? '4K 原生' : maxRes}
              </span>
              {showDurationControl && (
                <span className="video-capability-tag tabular">
                  {minDuration}–{maxDuration} 秒
                </span>
              )}
              {isGemini && <span className="video-capability-tag is-accent">40s 续写 · 多轮编辑</span>}
              {isGrok && form.mode !== 'edit' && <span className="video-capability-tag">原生 9 比例</span>}
              {isGrok && isGrokEditModelName(form.model) && <span className="video-capability-tag is-accent">支持编辑</span>}
              {isOpenAI && <span className="video-capability-tag">原生音效 · 锁机位</span>}
            </div>
          )}

          {form.mode !== 'edit' && form.mode !== 'extend' && (
            <div className="video-scene-strip" aria-label="快捷电商视频场景">
              {VIDEO_QUICK_SCENES.map(scene => (
                <button
                  key={scene.label}
                  type="button"
                  onClick={() => onApplyQuickScene(scene)}
                  className="video-scene-pill"
                  title={scene.prompt}
                >
                  <span>{scene.label}</span>
                  <small>{scene.tag}</small>
                </button>
              ))}
            </div>
          )}

          <div className="field">
            <div className="field-label">
              <label htmlFor="video-prompt-input">
                {form.mode === 'edit' ? '视频编辑指令' : form.mode === 'extend' ? '视频续写提示词' : '视频提示词'}
              </label>
              <span className="inline-flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void runDirector()}
                  disabled={directing || submitting}
                  className="video-inline-link inline-flex items-center gap-1"
                  title="结合当前视频引擎特性与参考图，自动编写分秒运镜、光影与原生音效脚本"
                >
                  {directing ? <LoaderCircle size={12} className="animate-spin" /> : <Clapperboard size={12.5} />}
                  <span>{directing ? '导演构思中…' : 'AI 分镜导演'}</span>
                </button>
                <small className="tabular">{form.prompt.length}/4000</small>
              </span>
            </div>
            <textarea
              id="video-prompt-input"
              value={form.prompt}
              onChange={event => onUpdateForm('prompt', event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter' && !event.shiftKey && !submitDisabled && !loading) {
                  event.preventDefault();
                  onSubmit();
                }
              }}
              maxLength={4000}
              rows={4}
              className="input-field leading-6"
              placeholder={
                form.mode === 'edit'
                  ? '简洁描述要修改的内容（如：把背景改为金色晚霞、更换商品配色；Enter 发送，Shift+Enter 换行）'
                  : form.mode === 'extend'
                    ? '描述下一段镜头如何衔接延续（如：镜头缓慢拉远呈现全景并柔和收尾；Enter 发送，Shift+Enter 换行）'
                    : form.mode === 'image'
                      ? '描述画面中主体的动作、镜头推进方式与光影变化（图生视频也可留空；Enter 发送）'
                      : '描述主体、动作、镜头运动、光影氛围和声音设计（Enter 发送，Shift+Enter 换行）'
              }
            />
            {directorInsight && (
              <div className="video-chain-badge mt-1.5" role="status" aria-label="AI 分镜导演解析">
                <div className="min-w-0 flex-1 text-[11.5px] leading-5">
                  {directorInsight.cameraSummary && (
                    <p className="truncate">
                      <strong className="text-[var(--fg)]">镜头调度：</strong>
                      <span className="text-[var(--fg-muted)]">{directorInsight.cameraSummary}</span>
                    </p>
                  )}
                  {directorInsight.soundDesign && (
                    <p className="truncate">
                      <strong className="text-[var(--fg)]">声音设计：</strong>
                      <span className="text-[var(--fg-muted)]">{directorInsight.soundDesign}</span>
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setDirectorInsight(null)}
                  className="icon-btn icon-btn-sm flex-none"
                  aria-label="收起导演解析"
                  title="收起"
                >
                  <X size={13} />
                </button>
              </div>
            )}
          </div>

          <div className="video-chip-bar" aria-label="快捷运镜与风格词条">
            <span className="video-chip-bar-label">
              <Sparkles size={11.5} />
              {form.mode === 'edit' ? '编辑灵感' : form.mode === 'extend' ? '续写运镜' : '运镜灵感'}
            </span>
            <div className="video-chip-list">
              {chips.map(chip => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => appendChip(chip.text)}
                  className="video-quick-chip"
                >
                  + {chip.label}
                </button>
              ))}
            </div>
          </div>

          <TeamSkillPicker
            workspace="video"
            prompt={form.prompt}
            onChange={value => onUpdateForm('prompt', value)}
            disabled={submitting}
            hasReference={
              form.mode === 'image'
                ? Boolean(form.sourceImageUrl.trim())
                : form.mode === 'edit' || form.mode === 'extend'
                  ? Boolean(form.sourceVideoUrl.trim() || form.previousInteractionId.trim())
                  : ['first_last', 'reference', 'keyframes'].includes(form.mode) &&
                    form.keyframeUrls.some(url => Boolean(url.trim()))
            }
          />

          {form.mode !== 'edit' && (
            <label className="field">
              <span className="field-label">
                <span>反向提示词</span>
                <small>可选</small>
              </span>
              <textarea
                value={form.negativePrompt}
                onChange={event => onUpdateForm('negativePrompt', event.target.value)}
                maxLength={2000}
                rows={2}
                className="input-field min-h-0 leading-6"
                placeholder="模糊、畸变、闪烁、多余文字、水印"
              />
            </label>
          )}
        </div>

        {form.mode === 'image' && (
          <div className="video-card">
            <VideoImageInput
              value={form.sourceImageUrl}
              label="首帧图片"
              uploadKey="source"
              onChange={url => onUpdateForm('sourceImageUrl', url)}
              onUploadingChange={onSetImageUploading}
            />
          </div>
        )}

        {form.mode === 'first_last' && (
          <div className="video-card">
            <div className="video-card-head">
              <p className="video-card-title">首尾帧画面</p>
              <button
                type="button"
                onClick={onSwapFirstLast}
                disabled={uploadingCount > 0}
                className="btn-ghost btn-sm"
                title="对调首帧与尾帧"
              >
                <ArrowLeftRight size={13} />
                对调
              </button>
            </div>
            <div className="video-dual-frames">
              <VideoImageInput
                value={form.keyframeUrls[0] || ''}
                label="首帧（开始）"
                uploadKey="first-frame"
                compact
                onChange={value => onUpdateKeyframe(0, value)}
                onUploadingChange={onSetImageUploading}
              />
              <VideoImageInput
                value={form.keyframeUrls[1] || ''}
                label="尾帧（结束）"
                uploadKey="last-frame"
                compact
                onChange={value => onUpdateKeyframe(1, value)}
                onUploadingChange={onSetImageUploading}
              />
            </div>
          </div>
        )}

        {(form.mode === 'reference' || form.mode === 'keyframes') && (
          <div className="video-card">
            <div className="video-card-head">
              <p className="video-card-title">
                {form.mode === 'reference' ? '参考图片' : '关键帧图片'}{' '}
                <span className="font-normal text-[var(--fg-subtle)] tabular">
                  {form.keyframeUrls.length}/{maxRefImages}
                </span>
              </p>
              <button
                type="button"
                onClick={onAddKeyframe}
                disabled={form.keyframeUrls.length >= maxRefImages || uploadingCount > 0}
                className="btn-ghost btn-sm"
                aria-label={form.mode === 'reference' ? '添加参考图' : '添加关键帧'}
              >
                <Plus size={14} />
                添加
              </button>
            </div>
            {form.mode === 'reference' && (
              <p className="field-hint -mt-1">
                {isGemini
                  ? `最多上传 ${maxRefImages} 张参考图（原生最高 4K）；提示词可用 <IMAGE_REF_0> 精确点名，留空自动全部关联。`
                  : `用于锁定人物、商品外观或视觉风格（当前模型最多 ${maxRefImages} 张）。`}
              </p>
            )}
            <div className="video-ref-list">
              {form.keyframeUrls.map((url, index) => (
                <div key={index} className="keyframe-item">
                  <div className="keyframe-item-head">
                    <span className="badge badge-accent">
                      {form.mode === 'reference'
                        ? isGemini
                          ? `参考图 ${index + 1} · <IMAGE_REF_${index}>`
                          : `参考图 ${index + 1}`
                        : `关键帧 ${index + 1}${index === 0 ? ' · 起始' : index === form.keyframeUrls.length - 1 ? ' · 结束' : ''}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveKeyframe(index)}
                      disabled={
                        (form.mode === 'reference' ? form.keyframeUrls.length <= 1 : form.keyframeUrls.length <= 2) ||
                        uploadingCount > 0
                      }
                      className="icon-btn icon-btn-sm icon-btn-danger"
                      aria-label={`删除第 ${index + 1} 张`}
                      title="删除"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <VideoImageInput
                    value={url}
                    label={form.mode === 'reference' ? `参考图 ${index + 1}` : `关键帧 ${index + 1} 图片`}
                    uploadKey={`ref-${index}`}
                    compact
                    onChange={value => onUpdateKeyframe(index, value)}
                    onUploadingChange={onSetImageUploading}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {(form.mode === 'edit' || form.mode === 'extend') && (
          <div className="video-card">
            {isGemini && form.previousInteractionId && (
              <div className="video-chain-badge">
                <span className="min-w-0 flex items-center gap-1.5 text-xs">
                  <Link2 size={13} className="flex-none text-[var(--theme-primary)]" />
                  <span className="truncate">已关联上一轮 Gemini 任务（免重传，直接无损衔接）</span>
                </span>
                <button
                  type="button"
                  onClick={() => onUpdateForm('previousInteractionId', '')}
                  className="btn-ghost btn-sm flex-none"
                  title="解除关联并手动上传视频"
                >
                  <Unlink2 size={12.5} />
                  取消关联
                </button>
              </div>
            )}
            <VideoSourceInput
              value={form.sourceVideoUrl}
              mode={form.mode}
              isGemini={isGemini}
              onChange={url => {
                onUpdateForm('sourceVideoUrl', url);
                if (url && form.previousInteractionId) onUpdateForm('previousInteractionId', '');
              }}
              onUploadingChange={onSetImageUploading}
            />
            {form.mode === 'edit' && isGemini && (
              <div className="video-audio-row">
                <div className="min-w-0">
                  <span className="video-audio-title">
                    <Volume2 size={14} />
                    按新画面重配音效与配乐
                  </span>
                  <small className="block text-[11px] text-[var(--fg-subtle)]">
                    开启后要求模型丢弃原音轨并根据编辑后画面重新生成配音与环境声
                  </small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={form.stripAudio}
                  onClick={() => onUpdateForm('stripAudio', !form.stripAudio)}
                  className={'video-switch' + (form.stripAudio ? ' is-on' : '')}
                  aria-label="按新画面重配音效与配乐"
                >
                  <span className="video-switch-thumb" />
                </button>
              </div>
            )}
            <p className="video-edit-notice">
              {form.mode === 'extend'
                ? isGemini
                  ? 'Gemini Omni 支持 3–10 秒无缝续写（累计最高 40 秒），自动延续原视频的画幅比例、主体与音画节奏。'
                  : '续写模式将自动沿用原视频的画幅比例与画面风格。'
                : isGemini
                  ? 'Gemini Omni 支持对成片做多轮迭代编辑与最高 4K 输出；若修改后效果不佳可直接点右侧「二次编辑」继续微调。'
                  : 'Grok 视频编辑会自动沿用原视频的时长与画幅比例（≤8.7 秒，输出上限 720p）。'}
            </p>
          </div>
        )}

        {showResolutionCard && (
          <div className="video-card">
            <div className="video-card-head">
              <p className="video-card-title">{showDurationControl ? '画面与时长' : '输出清晰度'}</p>
              <span className="video-spec-pill tabular">
                {resolutionTier === '4k' ? '4K' : resolutionTier}
                {showAspectRatios ? ` · ${activeSizePreset.label}` : ''}
                {showDurationControl ? ` · ${form.duration} 秒` : ''}
              </span>
            </div>

            <div className="field">
              <span className="field-label">
                <span>清晰度档位</span>
                <small className="tabular">
                  {resolutionTier === '4k'
                    ? '4K 原生超清'
                    : resolutionTier === '1080p'
                      ? '超清输出'
                      : resolutionTier === '720p'
                        ? '高清输出'
                        : isGemini
                          ? '360p 极速预览'
                          : '标清输出'}
                </small>
              </span>
              <div
                className={'video-tier-grid ' + (can4k ? 'is-4col' : 'is-3col')}
                role="group"
                aria-label="清晰度档位"
              >
                {visibleTiers.map(tier => {
                  const disabled =
                    (tier.id === '4k' && !can4k)
                    || (tier.id === '1080p' && !can1080p)
                    || (tier.id === '720p' && !can720p);
                  const active = resolutionTier === tier.id;
                  return (
                    <button
                      key={tier.id}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      onClick={() => onSelectResolutionTier(tier.id)}
                      className="option-tile video-tier-tile"
                      title={disabled ? '当前模型或模式暂不支持该清晰度' : tier.hint}
                    >
                      <span className="video-tier-title">{tier.label}</span>
                      <small>{disabled ? '模型暂不支持' : tier.hint}</small>
                    </button>
                  );
                })}
              </div>
            </div>

            {showAspectRatios && (
              <div className="field">
                <span className="field-label">
                  <span>画面比例</span>
                  {supportsExtendedRatios && (
                    <button
                      type="button"
                      onClick={() => setShowExtendedRatios(v => !v)}
                      className="video-inline-link"
                    >
                      {showExtendedRatios ? '收起电影比例' : '展开 21:9 / 5:2 / 2:3'}
                    </button>
                  )}
                </span>
                <div className="size-grid" role="group" aria-label="画面尺寸">
                  {visibleSizes.map(size => {
                    const active = form.width === size.width && form.height === size.height;
                    const maxDim = Math.max(size.width, size.height);
                    const w = Math.max(7, Math.round((size.width / maxDim) * 16));
                    const h = Math.max(7, Math.round((size.height / maxDim) * 16));
                    return (
                      <button
                        key={`${resolutionTier}-${size.ratio}`}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onSelectSize(size.width, size.height)}
                        className="option-tile size-tile"
                      >
                        <span className="size-tile-top">
                          <span className="size-ratio-box" style={{ width: `${w}px`, height: `${h}px` }} aria-hidden="true" />
                          <span>{size.label}</span>
                        </span>
                        <small className="tabular">{size.detail}</small>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {showDurationControl && (
              <div className="field">
                <span className="field-label">
                  <span>{form.mode === 'extend' ? '续写延长时长' : '视频时长'}</span>
                  <small className="tabular font-semibold text-[var(--fg)]">{form.duration} 秒</small>
                </span>
                {isModern ? (
                  <div className="video-duration-modern">
                    <div className="segmented segmented-block video-duration-tabs" role="group" aria-label="视频时长">
                      {quickDurations.map(sec => (
                        <button
                          key={sec}
                          type="button"
                          aria-pressed={form.duration === sec}
                          onClick={() => onSelectDuration(sec)}
                        >
                          {sec} 秒
                        </button>
                      ))}
                    </div>
                    <div className="video-duration-slider-row">
                      <span className="tabular text-[11px] text-[var(--fg-subtle)]">{minDuration}s</span>
                      <input
                        type="range"
                        min={minDuration}
                        max={maxDuration}
                        step={1}
                        value={Math.max(minDuration, Math.min(maxDuration, form.duration))}
                        onChange={event => onSelectDuration(Number(event.target.value))}
                        aria-label="自定义视频秒数"
                        className="video-duration-slider"
                      />
                      <span className="tabular text-[11px] text-[var(--fg-subtle)]">{maxDuration}s</span>
                    </div>
                  </div>
                ) : (
                  <div className="segmented segmented-block video-duration-tabs" role="group" aria-label="视频时长">
                    {VIDEO_DURATIONS.map(duration => (
                      <button
                        key={duration.frames}
                        type="button"
                        aria-pressed={form.numFrames === duration.frames}
                        onClick={() => onSelectDuration(duration.seconds)}
                      >
                        {duration.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {supportsAudio && form.mode !== 'edit' && form.mode !== 'extend' && (
              <div className="video-audio-row">
                <div className="min-w-0">
                  <span className="video-audio-title">
                    {form.generateAudio ? <Volume2 size={14} /> : <VolumeX size={14} />}
                    原生环境音与配乐
                  </span>
                  <small className="block text-[11px] text-[var(--fg-subtle)]">
                    开启后由模型同步生成匹配画面的音效与背景声
                  </small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={form.generateAudio}
                  onClick={() => onUpdateForm('generateAudio', !form.generateAudio)}
                  className={'video-switch' + (form.generateAudio ? ' is-on' : '')}
                  aria-label="原生环境音与配乐"
                >
                  <span className="video-switch-thumb" />
                </button>
              </div>
            )}

            {supportsCameraFixed && form.mode !== 'edit' && form.mode !== 'extend' && (
              <div className="video-audio-row">
                <div className="min-w-0">
                  <span className="video-audio-title">
                    <Lock size={13.5} />
                    锁定机位（固定镜头）
                  </span>
                  <small className="block text-[11px] text-[var(--fg-subtle)]">
                    适合电商棚拍与静物展示，保持构图稳定不乱飘
                  </small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={form.cameraFixed}
                  onClick={() => onUpdateForm('cameraFixed', !form.cameraFixed)}
                  className={'video-switch' + (form.cameraFixed ? ' is-on' : '')}
                  aria-label="锁定机位"
                >
                  <span className="video-switch-thumb" />
                </button>
              </div>
            )}
          </div>
        )}

        {isOpenAI && form.mode !== 'edit' && form.mode !== 'extend' && (
          <details className="video-card advanced-section">
            <summary>高级控制（随机种子）</summary>
            <div className="pt-1">
              <label className="field">
                <span className="field-label">
                  <span>随机种子（Seed）</span>
                  <small>留空随机，填固定整数便于微调复现</small>
                </span>
                <input
                  type="number"
                  min={0}
                  max={2147483647}
                  value={form.seed}
                  onChange={event => onUpdateForm('seed', event.target.value)}
                  className="input-field"
                  placeholder="随机"
                />
              </label>
            </div>
          </details>
        )}

        {!isModern && form.mode !== 'edit' && (
          <details className="video-card advanced-section">
            <summary>高级参数（Agnes / 开源模型）</summary>
            <div className="grid grid-cols-3 gap-3 pt-1">
              <label className="field">
                <span className="field-label">帧率</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={form.frameRate}
                  onChange={event => onUpdateForm('frameRate', Number(event.target.value))}
                  className="input-field"
                />
              </label>
              <label className="field">
                <span className="field-label">推理步数</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={form.numInferenceSteps}
                  onChange={event => onUpdateForm('numInferenceSteps', Number(event.target.value))}
                  className="input-field"
                />
              </label>
              <label className="field">
                <span className="field-label">随机种子</span>
                <input
                  type="number"
                  min={0}
                  max={2147483647}
                  value={form.seed}
                  onChange={event => onUpdateForm('seed', event.target.value)}
                  className="input-field"
                  placeholder="随机"
                />
              </label>
            </div>
          </details>
        )}
      </div>

      <footer className="video-config-footer">
        {(submitWarning || matchingUnknown) && (
          <p role="status" className="alert alert-warning mb-2 text-xs">
            {submitWarning || '已有相同参数的视频受理未知，先核对原任务，不能重新提交。'}
          </p>
        )}
        <div className="video-footer-row">
          {showBatchCount && (
            <div className="video-batch-picker" role="group" aria-label="并发条数">
              {[1, 2, 4].map(count => (
                <button
                  key={count}
                  type="button"
                  aria-pressed={form.batchCount === count}
                  onClick={() => onUpdateForm('batchCount', count)}
                  className={'video-batch-pill' + (form.batchCount === count ? ' is-active' : '')}
                  title={`一次并发生成 ${count} 条视频抽卡`}
                >
                  ×{count}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={onSubmit}
            disabled={submitDisabled || loading}
            className="btn-primary btn-lg btn-block video-submit-btn"
          >
            {submitting ? (
              <>
                <LoaderCircle size={16} className="animate-spin" />
                正在提交
              </>
            ) : (
              <>
                <Wand2 size={16} />
                {form.batchCount > 1 && showBatchCount ? `并发生成 ${form.batchCount} 条视频` : '生成视频'}
              </>
            )}
          </button>
        </div>
      </footer>
    </section>
  );
}
