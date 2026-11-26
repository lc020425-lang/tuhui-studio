import { useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Film,
  LoaderCircle,
  Plus,
  Sparkles,
  Trash2,
  UploadCloud,
  Volume2,
  VolumeX,
  Wand2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  providerModelLabel,
  uploadVideoImage,
  uploadVideoSource,
  type PublicProvider,
  type VideoGenerationMode,
} from '../../api';
import { TeamSkillPicker } from '../agent/TeamSkillPicker';
import { ParamSelect } from '../workspace/ParamSelect';
import {
  MAX_VIDEO_IMAGE_BYTES,
  MAX_VIDEO_SOURCE_BYTES,
  VIDEO_CAMERA_CHIPS,
  VIDEO_DURATIONS,
  VIDEO_EDIT_CHIPS,
  VIDEO_RESOLUTION_TIERS,
  VIDEO_SIZE_PRESETS,
  isGrokEditModelName,
  isGrokProtocolProvider,
  isModernVideoProvider,
  maxDurationForModel,
  maxResolutionForModel,
  resolutionTierForSize,
  videoProtocolLabel,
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

function readVideoFile(file: File): Promise<{ dataUrl: string; duration: number | null }> {
  return new Promise((resolve, reject) => {
    if (!['video/mp4', 'video/quicktime', 'video/webm'].includes(file.type)) {
      reject(new Error('请选择 MP4、MOV 或 WebM 视频文件'));
      return;
    }
    if (file.size > MAX_VIDEO_SOURCE_BYTES) {
      reject(new Error('源视频不能超过 25MB（建议 8.7 秒以内 720p MP4）'));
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
  onChange,
  onUploadingChange,
}: {
  value: string;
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
      const { dataUrl, duration } = await readVideoFile(file);
      if (duration !== null && duration > 8.75) {
        toast.error(`当前视频时长 ${duration.toFixed(1)} 秒，Grok 视频编辑要求不超过 8.7 秒`);
        setDurationHint(`⚠️ 检测到时长 ${duration.toFixed(1)}s（超过 8.7s 上限，上游可能会拒绝）`);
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

  return (
    <div className="field">
      <span className="field-label">
        <span>待编辑源视频</span>
        <small className="tabular">{durationHint || 'MP4 / MOV / WebM · ≤8.7s · ≤25MB'}</small>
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
          <strong>{uploading ? '正在上传视频…' : '拖入或选择本地短视频'}</strong>
          <small>支持 MP4 / MOV / WebM（≤8.7 秒），或在右侧历史成片点「二次编辑」</small>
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
        aria-label="待编辑源视频 URL"
      />
    </div>
  );
}

export function VideoConfigPanel({
  form,
  modes,
  availableProviders,
  selectedProvider,
  hasAssetSource,
  submitting,
  loading,
  uploadingCount,
  submitWarning,
  matchingUnknown,
  submitDisabled,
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
  onSetImageUploading,
  onSubmit,
}: {
  form: VideoFormState;
  modes: VideoModeMeta[];
  availableProviders: PublicProvider[];
  selectedProvider: PublicProvider | undefined;
  hasAssetSource: boolean;
  submitting: boolean;
  loading: boolean;
  uploadingCount: number;
  submitWarning: string;
  matchingUnknown: boolean;
  submitDisabled: boolean;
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
  onSetImageUploading: (key: string, uploading: boolean) => void;
  onSubmit: () => void;
}) {
  const [showExtendedRatios, setShowExtendedRatios] = useState(false);

  const isModern = isModernVideoProvider(selectedProvider, form.model);
  const isGrok = isGrokProtocolProvider(selectedProvider, form.model);
  const maxRes = maxResolutionForModel(form.model, form.mode);
  const can720p = maxRes !== '480p';
  const can1080p = maxRes === '1080p';
  const maxDuration = maxDurationForModel(form.model);
  const protocolName = videoProtocolLabel(selectedProvider, form.model);

  const rawTier = resolutionTierForSize(form.width, form.height);
  const resolutionTier: VideoResolutionTier =
    !can720p ? '480p' : !can1080p && rawTier === '1080p' ? '720p' : rawTier;

  const allSizesForTier = VIDEO_SIZE_PRESETS[resolutionTier];
  const visibleSizes = useMemo(() => {
    if (showExtendedRatios && isGrok) return allSizesForTier;
    return allSizesForTier.filter(
      size => !size.extended || (size.width === form.width && size.height === form.height),
    );
  }, [allSizesForTier, form.height, form.width, isGrok, showExtendedRatios]);

  const activeSizePreset =
    allSizesForTier.find(size => size.width === form.width && size.height === form.height) || allSizesForTier[0];

  const activeModeMeta = modes.find(m => m.id === form.mode);
  const quickDurations = useMemo(() => {
    if (maxDuration >= 30) {
      return [5, 8, 10, 15, 30];
    }
    if (maxDuration <= 12) {
      return [4, 5, 8, 10, 12];
    }
    return [5, 8, 10, 15];
  }, [maxDuration]);

  const appendChip = (text: string) => {
    const current = form.prompt.trim();
    if (current.includes(text)) return;
    const sep = current ? (/[，。,.!！？?；;]$/.test(current) ? ' ' : '，') : '';
    onUpdateForm('prompt', `${current}${sep}${text}`.slice(0, 4000));
  };

  const chips = form.mode === 'edit' ? VIDEO_EDIT_CHIPS : VIDEO_CAMERA_CHIPS;
  const maxRefImages = form.mode === 'reference' ? 4 : 8;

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
              <ParamSelect block ariaLabel="供应商" value={form.provider} onChange={onSelectProvider}>
                {availableProviders.length === 0 && <option value="">暂无可用供应商</option>}
                {availableProviders.map(provider => (
                  <option key={provider.provider} value={provider.provider}>
                    {provider.label || provider.provider}
                  </option>
                ))}
              </ParamSelect>
            </label>
            <label className="field">
              <span className="field-label">模型</span>
              <ParamSelect block ariaLabel="模型" value={form.model} onChange={value => onUpdateForm('model', value)}>
                {!selectedProvider && <option value="">暂无可用模型</option>}
                {selectedProvider?.models.map(model => (
                  <option key={model} value={model}>
                    {providerModelLabel(selectedProvider, model)}
                  </option>
                ))}
              </ParamSelect>
            </label>
          </div>

          {form.model && (
            <div className="video-model-badges">
              <span className="video-capability-tag">{protocolName}</span>
              <span className="video-capability-tag">最高 {maxRes}</span>
              {form.mode !== 'edit' && <span className="video-capability-tag tabular">1–{maxDuration} 秒</span>}
              {isGrok && form.mode !== 'edit' && <span className="video-capability-tag">原生 9 比例</span>}
              {isGrok && isGrokEditModelName(form.model) && <span className="video-capability-tag is-accent">支持视频编辑</span>}
            </div>
          )}

          <label className="field">
            <span className="field-label">
              <span>{form.mode === 'edit' ? '视频编辑指令' : '视频提示词'}</span>
              <small className="tabular">{form.prompt.length}/4000</small>
            </span>
            <textarea
              value={form.prompt}
              onChange={event => onUpdateForm('prompt', event.target.value)}
              onKeyDown={event => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !submitDisabled && !loading) {
                  event.preventDefault();
                  onSubmit();
                }
              }}
              maxLength={4000}
              rows={4}
              className="input-field leading-6"
              placeholder={
                form.mode === 'edit'
                  ? '简洁描述要修改的内容（如：把天空改成金色晚霞，保持人物动作与其余画面不变）'
                  : form.mode === 'image'
                    ? '描述画面中主体的动作、镜头推进方式与光影变化（图生视频也可留空由模型自由延展）'
                    : '描述主体、动作、镜头运动、光影氛围和声音设计（Ctrl+Enter 快速生成）'
              }
            />
          </label>

          <div className="video-chip-bar" aria-label="快捷运镜与风格词条">
            <span className="video-chip-bar-label">
              <Sparkles size={11.5} />
              {form.mode === 'edit' ? '编辑灵感' : '运镜灵感'}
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
                : form.mode === 'edit'
                  ? Boolean(form.sourceVideoUrl.trim())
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
                用于锁定人物、商品外观或视觉风格（1–4 张）；上游参考生视频最高支持 720p。
              </p>
            )}
            <div className="video-ref-list">
              {form.keyframeUrls.map((url, index) => (
                <div key={index} className="keyframe-item">
                  <div className="keyframe-item-head">
                    <span className="badge badge-accent">
                      {form.mode === 'reference'
                        ? `参考图 ${index + 1}`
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

        {form.mode === 'edit' && (
          <div className="video-card">
            <VideoSourceInput
              value={form.sourceVideoUrl}
              onChange={url => onUpdateForm('sourceVideoUrl', url)}
              onUploadingChange={onSetImageUploading}
            />
            <p className="video-edit-notice">
              视频编辑会自动沿用原视频的时长与画幅比例（输出上限 720p），无需重复设置分辨率和时长。
            </p>
          </div>
        )}

        {form.mode !== 'edit' && (
          <div className="video-card">
            <div className="video-card-head">
              <p className="video-card-title">画面与时长</p>
              <span className="video-spec-pill tabular">
                {resolutionTier} · {activeSizePreset.label} · {form.duration} 秒
              </span>
            </div>

            <div className="field">
              <span className="field-label">
                <span>清晰度档位</span>
                <small className="tabular">
                  {resolutionTier === '1080p' ? '超清输出' : resolutionTier === '720p' ? '高清输出' : '标清输出'}
                </small>
              </span>
              <div className="video-tier-grid is-3col" role="group" aria-label="清晰度档位">
                {VIDEO_RESOLUTION_TIERS.map(tier => {
                  const disabled = (tier.id === '1080p' && !can1080p) || (tier.id === '720p' && !can720p);
                  const active = resolutionTier === tier.id;
                  return (
                    <button
                      key={tier.id}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      onClick={() => onSelectResolutionTier(tier.id)}
                      className="option-tile video-tier-tile"
                      title={disabled ? '当前模型或参考生视频模式最高支持 720p' : tier.hint}
                    >
                      <span className="video-tier-title">{tier.label}</span>
                      <small>{disabled ? '模型暂不支持' : tier.hint}</small>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="field">
              <span className="field-label">
                <span>画面比例</span>
                {isGrok && (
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

            <div className="field">
              <span className="field-label">
                <span>视频时长</span>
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
                    <span className="tabular text-[11px] text-[var(--fg-subtle)]">1s</span>
                    <input
                      type="range"
                      min={1}
                      max={maxDuration}
                      step={1}
                      value={Math.min(maxDuration, form.duration)}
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

            {isGrok && (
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
          </div>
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
              生成视频
            </>
          )}
        </button>
      </footer>
    </section>
  );
}
