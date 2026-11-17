import { useRef, useState } from 'react';
import { LoaderCircle, Plus, Trash2, UploadCloud, Wand2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { providerModelLabel, uploadVideoImage, type PublicProvider } from '../../api';
import { TeamSkillPicker } from '../agent/TeamSkillPicker';
import { ParamSelect } from '../workspace/ParamSelect';
import {
  MAX_VIDEO_IMAGE_BYTES,
  VIDEO_DURATIONS,
  VIDEO_MODES,
  VIDEO_RESOLUTION_TIERS,
  VIDEO_SIZE_PRESETS,
  resolutionTierForSize,
  type VideoFormState,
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

function VideoImageInput({
  value,
  label,
  uploadKey,
  onChange,
  onUploadingChange,
}: {
  value: string;
  label: string;
  uploadKey: string;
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
        <div className="video-image-preview">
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
          className={'dropzone video-image-drop' + (dragging ? ' is-dragging' : '')}
        >
          <span className="dropzone-icon">
            {uploading ? <LoaderCircle size={18} className="animate-spin" /> : <UploadCloud size={18} />}
          </span>
          <strong>{uploading ? '正在上传' : '选择本地图片'}</strong>
          <small>拖入图片，或粘贴下方公开 URL</small>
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

export function VideoConfigPanel({
  form,
  availableProviders,
  selectedProvider,
  hasAssetSource,
  submitting,
  loading,
  uploadingCount,
  submitWarning,
  matchingUnknown,
  submitDisabled,
  onUpdateForm,
  onSelectProvider,
  onUpdateKeyframe,
  onAddKeyframe,
  onRemoveKeyframe,
  onSelectResolutionTier,
  onSelectSize,
  onSetImageUploading,
  onSubmit,
}: {
  form: VideoFormState;
  availableProviders: PublicProvider[];
  selectedProvider: PublicProvider | undefined;
  hasAssetSource: boolean;
  submitting: boolean;
  loading: boolean;
  uploadingCount: number;
  submitWarning: string;
  matchingUnknown: boolean;
  submitDisabled: boolean;
  onUpdateForm: <K extends keyof VideoFormState>(key: K, value: VideoFormState[K]) => void;
  onSelectProvider: (provider: string) => void;
  onUpdateKeyframe: (index: number, value: string) => void;
  onAddKeyframe: () => void;
  onRemoveKeyframe: (index: number) => void;
  onSelectResolutionTier: (tier: VideoResolutionTier) => void;
  onSelectSize: (width: number, height: number) => void;
  onSetImageUploading: (key: string, uploading: boolean) => void;
  onSubmit: () => void;
}) {
  const resolutionTier = resolutionTierForSize(form.width, form.height);
  const activeSizes = VIDEO_SIZE_PRESETS[resolutionTier];
  const activeSizePreset = activeSizes.find(size => size.width === form.width && size.height === form.height) || activeSizes[0];
  const activeDurationLabel = VIDEO_DURATIONS.find(duration => duration.frames === form.numFrames)?.label || `${form.numFrames} 帧`;

  return (
    <section className="video-config" aria-label="视频生成设置">
      <div className="video-config-header">
        <div className="segmented segmented-block video-mode-tabs" role="group" aria-label="视频生成方式">
          {VIDEO_MODES.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-pressed={form.mode === id} onClick={() => onUpdateForm('mode', id)}>
              <Icon size={14} />
              {label}
            </button>
          ))}
        </div>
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

          <label className="field">
            <span className="field-label">
              <span>视频提示词</span>
              <small className="tabular">{form.prompt.length}/4000</small>
            </span>
            <textarea
              value={form.prompt}
              onChange={event => onUpdateForm('prompt', event.target.value)}
              maxLength={4000}
              rows={4}
              className="input-field leading-6"
              placeholder="描述主体、动作、镜头运动和画面氛围"
            />
          </label>

          <TeamSkillPicker
            workspace="video"
            prompt={form.prompt}
            onChange={value => onUpdateForm('prompt', value)}
            disabled={submitting}
            hasReference={
              form.mode === 'image'
                ? Boolean(form.sourceImageUrl.trim())
                : form.mode === 'keyframes' && form.keyframeUrls.some(url => Boolean(url.trim()))
            }
          />

          <label className="field">
            <span className="field-label">反向提示词</span>
            <textarea
              value={form.negativePrompt}
              onChange={event => onUpdateForm('negativePrompt', event.target.value)}
              maxLength={2000}
              rows={2}
              className="input-field min-h-0 leading-6"
              placeholder="模糊、抖动、文字、水印"
            />
          </label>
        </div>

        {form.mode === 'image' && (
          <div className="video-card">
            <VideoImageInput
              value={form.sourceImageUrl}
              label="起始图片"
              uploadKey="source"
              onChange={url => onUpdateForm('sourceImageUrl', url)}
              onUploadingChange={onSetImageUploading}
            />
          </div>
        )}

        {form.mode === 'keyframes' && (
          <div className="video-card">
            <div className="video-card-head">
              <p className="video-card-title">
                关键帧图片 <span className="font-normal text-[var(--fg-subtle)] tabular">{form.keyframeUrls.length}/8</span>
              </p>
              <button
                type="button"
                onClick={onAddKeyframe}
                disabled={form.keyframeUrls.length >= 8 || uploadingCount > 0}
                className="btn-ghost btn-sm"
                aria-label="添加关键帧"
                title="添加关键帧"
              >
                <Plus size={14} />
                添加
              </button>
            </div>
            {form.keyframeUrls.map((url, index) => (
              <div key={index} className="keyframe-item">
                <div className="keyframe-item-head">
                  <span className="badge badge-accent">
                    关键帧 {index + 1}
                    {index === 0 ? ' · 起始' : index === form.keyframeUrls.length - 1 ? ' · 结束' : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveKeyframe(index)}
                    disabled={form.keyframeUrls.length <= 2 || uploadingCount > 0}
                    className="icon-btn icon-btn-sm icon-btn-danger"
                    aria-label={`删除关键帧 ${index + 1}`}
                    title="删除"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <VideoImageInput
                  value={url}
                  label={`关键帧 ${index + 1} 图片`}
                  uploadKey={`keyframe-${index}`}
                  onChange={value => onUpdateKeyframe(index, value)}
                  onUploadingChange={onSetImageUploading}
                />
              </div>
            ))}
          </div>
        )}

        <div className="video-card">
          <div className="video-card-head">
            <p className="video-card-title">画面与时长</p>
            <span className="video-spec-pill tabular">
              {resolutionTier} · {activeSizePreset.label} · {activeDurationLabel}
            </span>
          </div>

          <div className="field">
            <span className="field-label">
              <span>清晰度档位</span>
              <small className="tabular">{resolutionTier === '480p' ? '标清输出' : '高清输出'}</small>
            </span>
            <div className="video-tier-grid" role="group" aria-label="清晰度档位">
              {VIDEO_RESOLUTION_TIERS.map(tier => {
                const active = resolutionTier === tier.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectResolutionTier(tier.id)}
                    className="option-tile video-tier-tile"
                  >
                    <span className="video-tier-title">{tier.label}</span>
                    <small>{tier.hint}</small>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="field">
            <span className="field-label">画面尺寸</span>
            <div className="size-grid" role="group" aria-label="画面尺寸">
              {activeSizes.map(size => {
                const active = form.width === size.width && form.height === size.height;
                const maxDim = Math.max(size.width, size.height);
                const w = Math.max(8, Math.round((size.width / maxDim) * 16));
                const h = Math.max(8, Math.round((size.height / maxDim) * 16));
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
            <p className="field-hint">
              尺寸与时长为请求参数，实际输出以视频信息为准。
              {/grok/i.test(form.model) ? ' Grok 使用 480p / 720p 档位，部分比例会映射到 1:1、16:9 或 9:16。' : ''}
            </p>
          </div>

          <div className="field">
            <span className="field-label">视频时长</span>
            <div className="segmented segmented-block video-duration-tabs" role="group" aria-label="视频时长">
              {VIDEO_DURATIONS.map(duration => (
                <button
                  key={duration.frames}
                  type="button"
                  aria-pressed={form.numFrames === duration.frames}
                  onClick={() => onUpdateForm('numFrames', duration.frames)}
                >
                  {duration.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <details className="video-card advanced-section">
          <summary>高级参数</summary>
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
