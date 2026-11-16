import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Images,
  LoaderCircle,
  Plus,
  RefreshCw,
  Trash2,
  Type,
  UploadCloud,
  Wand2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { TeamSkillPicker } from '../components/agent/TeamSkillPicker';
import { PageToolbar } from '../components/layout/PageToolbar';
import { ParamSelect } from '../components/workspace/ParamSelect';
import { VideoSizePicker } from '../components/workspace/VideoSizePicker';
import { nextPollDelay } from '../utils/pollDelay';
import { canPlayVideo, shouldRefreshVideo, videoNeedsReview, videoStatusLabel } from '../lib/videoMedia';
import {
  createVideoGeneration,
  getVideoModelProviders,
  providerModelLabel,
  getVideoGeneration,
  getVideoGenerations,
  uploadVideoImage,
  type PublicProvider,
  type VideoGeneration,
  type VideoGenerationMode,
} from '../api';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { UNSAFE_LocationContext } from 'react-router-dom';
import { useUserStore } from '../store';
import { takeAssetDraft } from '../services/assetHandoff';

const MAX_VIDEO_IMAGE_BYTES = 5 * 1024 * 1024;

const MODES: Array<{ id: VideoGenerationMode; label: string; icon: typeof Type }> = [
  { id: 'text', label: '文生视频', icon: Type },
  { id: 'image', label: '图生视频', icon: ImageIcon },
  { id: 'keyframes', label: '关键帧', icon: Images },
];

const DURATIONS = [
  { label: '3 秒', frames: 81 },
  { label: '5 秒', frames: 121 },
  { label: '10 秒', frames: 241 },
  { label: '18 秒', frames: 441 },
];

interface FormState {
  provider: string;
  model: string;
  prompt: string;
  negativePrompt: string;
  mode: VideoGenerationMode;
  sourceImageUrl: string;
  keyframeUrls: string[];
  width: number;
  height: number;
  numFrames: number;
  frameRate: number;
  numInferenceSteps: number;
  seed: string;
}

const initialForm: FormState = {
  provider: '',
  model: '',
  prompt: '',
  negativePrompt: '',
  mode: 'text',
  sourceImageUrl: '',
  keyframeUrls: ['', ''],
  width: 0,
  height: 0,
  numFrames: 121,
  frameRate: 24,
  numInferenceSteps: 30,
  seed: '',
};

function videoModels(providers: PublicProvider[], mode: VideoGenerationMode): PublicProvider[] {
  return providers
    .map(provider => ({
      ...provider,
      models: provider.models.filter(model => {
        const capabilities = provider.capabilities?.[model];
        if (mode === 'text') return capabilities?.textToVideo === true;
        if (mode === 'image') return capabilities?.imageToVideo === true;
        return capabilities?.keyframes === true;
      }),
    }))
    .filter(provider => provider.models.length > 0);
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function statusIcon(video: VideoGeneration) {
  if (videoNeedsReview(video)) return <AlertCircle size={14} />;
  if (video.status === 'completed' && !canPlayVideo(video)) return <Clock3 size={14} />;
  if (video.status === 'completed') return <CheckCircle2 size={14} style={{ color: 'var(--status-success)' }} />;
  if (video.status === 'failed') return <AlertCircle size={14} style={{ color: 'var(--status-danger)' }} />;
  return <LoaderCircle size={14} className="animate-spin" style={{ color: 'var(--theme-primary)' }} />;
}

export async function fetchVideoGenerationUpdates(
  ids: string[],
  fetchGeneration: (id: string) => Promise<VideoGeneration> = getVideoGeneration,
): Promise<VideoGeneration[]> {
  const results = await Promise.allSettled(ids.map(id => fetchGeneration(id)));
  return results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
}

function retainVideoProgress(previous: VideoGeneration, next: VideoGeneration): VideoGeneration {
  // A completed/failed task is immutable. Slow upstream reads must not reopen it.
  if ((previous.status === 'completed' || previous.status === 'failed') && previous.status !== next.status) return previous;
  if (previous.status === 'in_progress' && next.status === 'queued') return previous;
  return { ...next, progress: Math.max(previous.progress, next.progress) };
}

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
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result)
      : reject(new Error('图片读取失败'));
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
            <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading} className="result-action" title="重新选择" aria-label={`重新选择${label}`}>
              {uploading ? <LoaderCircle size={14} className="animate-spin" /> : <UploadCloud size={14} />}
            </button>
            <button type="button" onClick={() => onChange('')} disabled={uploading} className="result-action" title="删除图片" aria-label={`删除${label}`}>
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={event => { event.preventDefault(); setDragging(true); }}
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
          <span className="dropzone-icon">{uploading ? <LoaderCircle size={18} className="animate-spin" /> : <UploadCloud size={18} />}</span>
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

export function VideoPage() {
  const owner = useUserStore(state => state.userId);
  return <VideoWorkspace key={owner || 'anonymous'} />;
}
function VideoWorkspace() {
  const location = useContext(UNSAFE_LocationContext)?.location;
  const requestKey = useRef<{ signature: string; key: string } | null>(null);
  const sending = useRef(false);
  const [unknownSignature, setUnknownSignature] = useState('');
  const [submitWarning, setSubmitWarning] = useState('');
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [videos, setVideos] = useState<VideoGeneration[]>([]);
  const [form, setForm] = useState<FormState>(initialForm);
  const [selectedId, setSelectedId] = useState('');
  const [mediaInfo, setMediaInfo] = useState<{ url: string; width: number; height: number; duration: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [uploadingImages, setUploadingImages] = useState<Set<string>>(new Set());
  const requests = useRef({ mounted: true, list: 0, change: 0, polling: false });
  useEffect(() => {
    const state = requests.current;
    state.mounted = true;
    return () => { state.mounted = false; state.list += 1; state.change += 1; };
  }, []);

  const availableProviders = useMemo(
    () => videoModels(providers, form.mode),
    [providers, form.mode],
  );
  const selectedProvider = availableProviders.find(provider => provider.provider === form.provider);
  const outputOptions = selectedProvider?.videoOptions?.[form.model];
  const videoSizes = outputOptions?.sizes || [];
  const selectedSize = videoSizes.find(size => size.width === form.width && size.height === form.height);
  useEffect(() => {
    const first = outputOptions?.sizes[0];
    if (first) setForm(previous => previous.width === 0 && previous.height === 0
      ? { ...previous, width: first.width, height: first.height } : previous);
  }, [outputOptions]);
  const inherited = (location?.state as { sourceTask?: { id: string; kind: string; safeParams?: { prompt?: string; width?: number; height?: number } } } | null);
  useEffect(() => {
    const task = inherited?.sourceTask;
    const owner = useUserStore.getState().userId;
    const draft = owner ? takeAssetDraft(owner, 'video') : null;
    if (task?.kind === 'video') {
      void getVideoGeneration(task.id).then(video => {
        if (!requests.current.mounted) return;
        setVideos(current => [video, ...current.filter(item => item.id !== video.id)]);
        setSelectedId(video.id);
      }).catch(error => toast.error(error instanceof Error ? error.message : '任务定位失败'));
    } else if (draft || task) {
      const params = draft || task?.safeParams;
      const size = params?.width && params.height ? { width: params.width, height: params.height } : null;
      setForm(previous => ({ ...previous, prompt: params?.prompt || previous.prompt, ...(size ? { width: size.width, height: size.height } : {}), ...(draft ? { mode: 'image' } : {}) }));
      if (draft) {
        setUploadingImages(current => new Set([...current, 'handoff']));
        void uploadVideoImage({ image: draft.imageDataUrl, name: 'asset-reference' }).then(image => {
          if (requests.current.mounted) setForm(previous => ({ ...previous, sourceImageUrl: image.url }));
        }).catch(error => toast.error(error instanceof Error ? error.message : '参考图上传失败')).finally(() => {
          if (requests.current.mounted) setUploadingImages(current => { const next = new Set(current); next.delete('handoff'); return next; });
        });
      }
    }
  }, [location?.key, inherited?.sourceTask]);
  const selectedVideo = videos.find(video => video.id === selectedId) || videos[0] || null;
  const matchingUnknown = videos.some(video => video.acceptanceState === 'unknown_acceptance'
    && video.provider === form.provider && video.model === form.model && video.prompt.trim() === form.prompt.trim()
    && video.mode === form.mode && video.width === form.width && video.height === form.height
    && video.numFrames === form.numFrames && video.frameRate === form.frameRate);

  const loadVideos = useCallback(async () => {
    const state = requests.current;
    const request = ++state.list;
    const change = ++state.change;
    const result = await getVideoGenerations(30);
    if (!state.mounted || state.list !== request || state.change !== change) return;
    setVideos(current => result.items.map(next => {
      const previous = current.find(video => video.id === next.id);
      return previous ? retainVideoProgress(previous, next) : next;
    }));
    setSelectedId(current => current && result.items.some(item => item.id === current)
      ? current
      : result.items[0]?.id || '');
  }, []);

  useEffect(() => {
    let disposed = false;
    const state = requests.current;
    const request = ++state.list;
    const change = ++state.change;
    Promise.all([getVideoModelProviders(), getVideoGenerations(30)])
      .then(([providerList, videoList]) => {
        if (disposed) return;
        setProviders(providerList);
        if (state.list === request && state.change === change) {
          setVideos(videoList.items);
          setSelectedId(videoList.items[0]?.id || '');
        }
      })
      .catch(error => {
        if (!disposed) toast.error(error instanceof Error ? error.message : '视频模块加载失败');
      })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, []);

  useEffect(() => subscribeProviderCatalogUpdates(() => {
    void getVideoModelProviders()
      .then(setProviders)
      .catch(() => undefined);
  }), []);

  useEffect(() => {
    const provider = availableProviders.find(item => item.provider === form.provider);
    if (provider?.models.includes(form.model)) return;
    const fallback = availableProviders[0];
    setForm(previous => ({
      ...previous,
      provider: fallback?.provider || '',
      model: fallback?.models[0] || '',
    }));
  }, [availableProviders, form.model, form.provider]);

  useEffect(() => {
    if (requestKey.current && requestKey.current.signature !== JSON.stringify(form)) requestKey.current = null;
  }, [form]);
  const activeVideoIds = JSON.stringify(videos.filter(shouldRefreshVideo).map(video => video.id));
  useEffect(() => {
    const ids = JSON.parse(activeVideoIds) as string[];
    if (ids.length === 0) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const poll = async () => {
      clearTimeout(timer);
      const state = requests.current;
      if (!state.polling) {
        state.polling = true;
        const change = state.change;
        try {
          const updates = await fetchVideoGenerationUpdates(ids);
          // fetchVideoGenerationUpdates drops failed requests, so an empty answer means every request failed.
          failures = updates.length ? 0 : failures + 1;
          if (!disposed && state.mounted && state.change === change) {
            const byId = new Map(updates.map(video => [video.id, video]));
            setVideos(current => current.map(video => {
              const next = byId.get(video.id);
              return next ? retainVideoProgress(video, next) : video;
            }));
          }
        } finally { state.polling = false; }
      }
      if (!disposed && requests.current.mounted) timer = setTimeout(() => void poll(), nextPollDelay({ failures, visibleMs: 5_000, hiddenMs: 15_000 }));
    };
    const pollWhenVisible = () => { if (!document.hidden) void poll(); };
    document.addEventListener('visibilitychange', pollWhenVisible);
    timer = setTimeout(() => void poll(), 5_000);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', pollWhenVisible);
    };
  }, [activeVideoIds]);

  const updateForm = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm(previous => ({ ...previous, [key]: value }));
  };

  const updateKeyframe = (index: number, value: string) => {
    setForm(previous => ({
      ...previous,
      keyframeUrls: previous.keyframeUrls.map((url, itemIndex) => itemIndex === index ? value : url),
    }));
  };

  const setImageUploading = useCallback((key: string, uploading: boolean) => {
    setUploadingImages(current => {
      const next = new Set(current);
      if (uploading) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const submit = async () => {
    if (sending.current) return;
    if (matchingUnknown || unknownSignature === JSON.stringify(form)) {
      setSubmitWarning('这次提交的受理结果待核对，不会重新发送。请刷新任务记录或联系管理员。');
      return;
    }
    if (!form.prompt.trim()) {
      toast.error('请输入视频提示词');
      return;
    }
    if (!form.provider || !form.model) {
      toast.error('管理员尚未启用可用的视频模型');
      return;
    }
    if (!selectedSize) {
      toast.error('请选择当前视频模型支持的比例和清晰度；旧尺寸不会自动转换');
      return;
    }
    if (uploadingImages.size > 0) {
      toast.error('请等待图片上传完成');
      return;
    }
    if (form.mode === 'image' && !form.sourceImageUrl.trim()) {
      toast.error('请先上传起始图片');
      return;
    }
    const keyframeUrls = form.keyframeUrls.map(url => url.trim()).filter(Boolean);
    if (form.mode === 'keyframes' && keyframeUrls.length < 2) {
      toast.error('关键帧模式至少需要两张图片');
      return;
    }

    const signature = JSON.stringify(form);
    if (requestKey.current?.signature !== signature) requestKey.current = { signature, key: crypto.randomUUID() };
    sending.current = true;
    setSubmitting(true);
    setSubmitWarning('');
    requests.current.change += 1;
    try {
      const video = await createVideoGeneration({
        requestKey: requestKey.current.key,
        provider: form.provider,
        model: form.model,
        prompt: form.prompt.trim(),
        negativePrompt: form.negativePrompt.trim() || undefined,
        mode: form.mode,
        sourceImageUrl: form.mode === 'image' ? form.sourceImageUrl.trim() : undefined,
        keyframeUrls: form.mode === 'keyframes' ? keyframeUrls : undefined,
        width: form.width,
        height: form.height,
        numFrames: form.numFrames,
        frameRate: form.frameRate,
        numInferenceSteps: form.numInferenceSteps,
        seed: form.seed === '' ? undefined : Number(form.seed),
      });
      if (!requests.current.mounted) return;
      // A list requested before the submission completed cannot hide this new task.
      requests.current.change += 1;
      setVideos(current => [video, ...current.filter(item => item.id !== video.id)]);
      setSelectedId(video.id);
      if (video.acceptanceState === 'unknown_acceptance') {
        setUnknownSignature(signature);
        setSubmitWarning('供应商受理结果未知，任务已保留待核对，不会自动重发或退款。');
      } else {
        requestKey.current = null;
        toast.success('视频任务已提交');
      }
    } catch (error) {
      if (!requests.current.mounted) return;
      const response = (error as { response?: { data?: { acceptanceState?: string } } }).response;
      if (!response || response.data?.acceptanceState === 'unknown_acceptance') {
        setSubmitWarning('提交结果尚未确认，请先刷新核对。若手动重试同一表单，将复用原请求编号，不会自动重发。');
        if (response?.data?.acceptanceState === 'unknown_acceptance') setUnknownSignature(signature);
      }
      toast.error(error instanceof Error ? error.message : '视频任务提交失败');
      await loadVideos().catch(() => {});
    } finally {
      sending.current = false;
      if (requests.current.mounted) setSubmitting(false);
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      await loadVideos();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '刷新失败');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="video-studio">
      <PageToolbar>
        <div className="toolbar-actions">
          <button type="button" onClick={() => void refresh()} disabled={refreshing} className="btn-ghost btn-sm" aria-label="刷新视频任务" title="刷新">
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} /><span className="hidden sm:inline">刷新</span>
          </button>
        </div>
      </PageToolbar>

      <section className="video-config" aria-label="视频生成设置">
        <div className="video-config-scroll">
          {Boolean((location?.state as { assetSource?: unknown } | null)?.assetSource) && <p className="mb-3 text-xs text-[var(--fg-muted)]">已从已有作品带入提示词、参考图和画面比例；生成前请核对当前视频模型参数。</p>}
          <div className="segmented segmented-block" role="group" aria-label="视频生成方式">
            {MODES.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" aria-pressed={form.mode === id} onClick={() => updateForm('mode', id)}>
                <Icon size={14} />{label}
              </button>
            ))}
          </div>

          <div className="param-grid">
            <label className="field">
              <span className="field-label">供应商</span>
              <ParamSelect block ariaLabel="供应商" value={form.provider} onChange={value => {
                const provider = availableProviders.find(item => item.provider === value);
                setForm(previous => ({ ...previous, provider: value, model: provider?.models[0] || '' }));
              }}>
                {availableProviders.length === 0 && <option value="">暂无可用供应商</option>}
                {availableProviders.map(provider => <option key={provider.provider} value={provider.provider}>{provider.label || provider.provider}</option>)}
              </ParamSelect>
            </label>
            <label className="field">
              <span className="field-label">模型</span>
              <ParamSelect block ariaLabel="模型" value={form.model} onChange={value => updateForm('model', value)}>
                {!selectedProvider && <option value="">暂无可用模型</option>}
                {selectedProvider?.models.map(model => <option key={model} value={model}>{providerModelLabel(selectedProvider, model)}</option>)}
              </ParamSelect>
            </label>
          </div>

          <label className="field">
            <span className="field-label"><span>视频提示词</span><small className="tabular">{form.prompt.length}/4000</small></span>
            <textarea
              value={form.prompt}
              onChange={event => updateForm('prompt', event.target.value)}
              maxLength={4000}
              rows={5}
              className="input-field leading-6"
              placeholder="描述主体、动作、镜头运动和画面氛围"
            />
          </label>

          <TeamSkillPicker workspace="video" prompt={form.prompt} onChange={value => updateForm('prompt', value)} disabled={submitting}
            hasReference={form.mode === 'image' ? Boolean(form.sourceImageUrl.trim()) : form.mode === 'keyframes' && form.keyframeUrls.some(url => Boolean(url.trim()))} />

          <label className="field">
            <span className="field-label">反向提示词</span>
            <textarea
              value={form.negativePrompt}
              onChange={event => updateForm('negativePrompt', event.target.value)}
              maxLength={2000}
              rows={2}
              className="input-field min-h-0 leading-6"
              placeholder="模糊、抖动、文字、水印"
            />
          </label>

          {form.mode === 'image' && (
            <VideoImageInput
              value={form.sourceImageUrl}
              label="起始图片"
              uploadKey="source"
              onChange={url => updateForm('sourceImageUrl', url)}
              onUploadingChange={setImageUploading}
            />
          )}

          {form.mode === 'keyframes' && (
            <div className="form-section">
              <div className="flex items-center justify-between gap-2">
                <p className="form-section-title">关键帧图片 <span className="font-normal text-[var(--fg-subtle)]">{form.keyframeUrls.length}/8</span></p>
                <button
                  type="button"
                  onClick={() => setForm(previous => ({ ...previous, keyframeUrls: [...previous.keyframeUrls, ''] }))}
                  disabled={form.keyframeUrls.length >= 8 || uploadingImages.size > 0}
                  className="btn-ghost btn-sm"
                  aria-label="添加关键帧"
                  title="添加关键帧"
                >
                  <Plus size={14} />添加
                </button>
              </div>
              {form.keyframeUrls.map((url, index) => (
                <div key={index} className="keyframe-item">
                  <div className="keyframe-item-head">
                    <span className="badge badge-accent">关键帧 {index + 1}{index === 0 ? ' · 起始' : index === form.keyframeUrls.length - 1 ? ' · 结束' : ''}</span>
                    <button
                      type="button"
                      onClick={() => setForm(previous => ({ ...previous, keyframeUrls: previous.keyframeUrls.filter((_, itemIndex) => itemIndex !== index) }))}
                      disabled={form.keyframeUrls.length <= 2 || uploadingImages.size > 0}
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
                    onChange={value => updateKeyframe(index, value)}
                    onUploadingChange={setImageUploading}
                  />
                </div>
              ))}
            </div>
          )}

          <div className="form-section">
            <p className="form-section-title">画面与时长</p>
            <VideoSizePicker
              options={outputOptions}
              width={form.width}
              height={form.height}
              onChange={size => setForm(previous => ({ ...previous, width: size.width, height: size.height }))}
            />
            <div className="field">
              <span className="field-label">视频时长</span>
              <div className="segmented segmented-block" role="group" aria-label="视频时长">
                {DURATIONS.map(duration => (
                  <button key={duration.frames} type="button" aria-pressed={form.numFrames === duration.frames} onClick={() => updateForm('numFrames', duration.frames)}>
                    {duration.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <details className="form-section advanced-section">
            <summary>高级参数</summary>
            <div className="grid grid-cols-3 gap-3">
              <label className="field">
                <span className="field-label">帧率</span>
                <input type="number" min={1} max={60} value={form.frameRate} onChange={event => updateForm('frameRate', Number(event.target.value))} className="input-field" />
              </label>
              <label className="field">
                <span className="field-label">推理步数</span>
                <input type="number" min={1} max={100} value={form.numInferenceSteps} onChange={event => updateForm('numInferenceSteps', Number(event.target.value))} className="input-field" />
              </label>
              <label className="field">
                <span className="field-label">随机种子</span>
                <input type="number" min={0} max={2147483647} value={form.seed} onChange={event => updateForm('seed', event.target.value)} className="input-field" placeholder="随机" />
              </label>
            </div>
          </details>
        </div>

        <footer className="video-config-footer">
          {(submitWarning || matchingUnknown) && <p role="status" className="alert alert-warning mb-2 text-xs">{submitWarning || '已有相同参数的视频受理未知，先核对原任务，不能重新提交。'}</p>}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={submitting || loading || uploadingImages.size > 0 || availableProviders.length === 0 || matchingUnknown || unknownSignature === JSON.stringify(form)}
            className="btn-primary btn-lg btn-block"
          >
            {submitting ? <><LoaderCircle size={16} className="animate-spin" />正在提交</> : <><Wand2 size={16} />生成视频</>}
          </button>
        </footer>
      </section>

      <section className="video-preview" aria-label="视频结果">
        <div className="video-stage">
          {!selectedVideo ? (
            <div className="empty-state">
              <span className="empty-state-icon"><Film size={20} /></span>
              <p className="empty-state-title">{loading ? '正在加载视频任务…' : '暂无视频任务'}</p>
              <p className="empty-state-text">在左侧选择生成方式并描述画面，提交后结果会显示在这里。</p>
            </div>
          ) : canPlayVideo(selectedVideo) ? (
            <video key={selectedVideo.videoUrl} src={selectedVideo.videoUrl} controls playsInline className="video-player"
              onLoadedMetadata={event => {
                const player = event.currentTarget;
                if (player.videoWidth > 0 && player.videoHeight > 0) setMediaInfo({ url: selectedVideo.videoUrl!, width: player.videoWidth, height: player.videoHeight, duration: player.duration });
              }} />
          ) : selectedVideo.status === 'completed' ? (
            <div className="video-stage-message" role="status">
              <Film size={28} /><p className="font-medium">{videoStatusLabel(selectedVideo)}</p>
              <p className="max-w-lg text-xs leading-5">{videoNeedsReview(selectedVideo)
                ? '历史记录显示生成完成，但原视频未归档，暂不能播放或下载。已停止自动下载，请联系管理员核对原文件。'
                : '视频文件尚未归档，暂不能播放或下载。请稍后刷新原任务，无需重新生成。'}</p>
            </div>
          ) : selectedVideo.acceptanceState === 'unknown_acceptance' ? (
            <div className="video-stage-message"><AlertCircle size={28} /><p className="font-medium">受理未知 · 待核对</p><p className="max-w-lg text-xs leading-5">供应商可能已经受理。任务已保留，不会自动重新创建或假称取消；暂不能查询时请联系管理员核对。</p></div>
          ) : videoNeedsReview(selectedVideo) ? (
            <div className="video-stage-message"><AlertCircle size={28} /><p className="font-medium">待核对</p></div>
          ) : selectedVideo.status === 'failed' ? (
            <div className="video-stage-message is-failed">
              <AlertCircle size={28} />
              <p className="font-medium">视频生成失败</p>
              <p className="max-w-lg text-xs leading-5 opacity-80">{selectedVideo.error || '供应商未返回错误详情'}</p>
            </div>
          ) : (
            <div className="video-stage-message">
              <span className="spinner h-8 w-8" />
              <p className="font-medium">{videoStatusLabel(selectedVideo)}</p>
              {selectedVideo.progress > 0 ? <><div className="progress w-full max-w-xs"><span style={{ width: `${selectedVideo.progress}%` }} /></div><p className="tabular text-xs opacity-75">{selectedVideo.progress}%</p></> : <p className="text-xs opacity-75">等待供应商返回真实进度，不预估完成百分比。</p>}
              {selectedVideo.pollWarning && <p role="status" className="text-xs">{selectedVideo.pollWarning}</p>}
            </div>
          )}
          {selectedVideo?.error && !['failed', 'completed'].includes(selectedVideo.status) && <p role="status" className="alert alert-warning">{selectedVideo.error}</p>}
          {selectedVideo && <span className={'badge video-stage-status ' + (canPlayVideo(selectedVideo) ? 'badge-success' : selectedVideo.status === 'failed' ? 'badge-danger' : 'badge-accent')}>{statusIcon(selectedVideo)}{videoStatusLabel(selectedVideo)}</span>}
        </div>

        {selectedVideo && (
          <div className="video-meta">
            <div className="min-w-0 flex-1">
              <p className="video-meta-prompt" title={selectedVideo.prompt}>{selectedVideo.prompt}</p>
              <div className="video-meta-specs">
                <span title={selectedVideo.model}>{selectedVideo.model}</span>
                <span>请求尺寸 {selectedVideo.width} × {selectedVideo.height}</span>
                {mediaInfo?.url === selectedVideo.videoUrl && <span>实际输出 {mediaInfo.width} × {mediaInfo.height}</span>}
                <span>请求 {selectedVideo.numFrames} 帧</span>
                {mediaInfo?.url === selectedVideo.videoUrl && Number.isFinite(mediaInfo.duration) && <span>实际时长 {mediaInfo.duration.toFixed(2)} 秒</span>}
                <span>{formatDate(selectedVideo.createdAt)}</span>
              </div>
              {mediaInfo?.url === selectedVideo.videoUrl && (mediaInfo.width !== selectedVideo.width || mediaInfo.height !== selectedVideo.height) &&
                <p role="status" className="field-hint">供应商返回的尺寸与请求不同，下载文件保留实际输出。</p>}
            </div>
            {canPlayVideo(selectedVideo) && (
              <div className="flex flex-none items-center gap-1">
                <a href={selectedVideo.videoUrl} download className="icon-btn icon-btn-outline" aria-label="下载视频" title="下载"><Download size={15} /></a>
                <a href={selectedVideo.videoUrl} target="_blank" rel="noreferrer" className="icon-btn icon-btn-outline" aria-label="打开视频" title="新窗口打开"><ExternalLink size={15} /></a>
              </div>
            )}
          </div>
        )}

        <div className="video-history">
          <div className="section-heading">
            <h2 className="page-section-title">任务记录</h2>
            <span className="badge tabular">{videos.length}</span>
          </div>
          {videos.length === 0 ? (
            <p className="text-xs text-[var(--fg-subtle)]">提交的视频任务会保存在这里。</p>
          ) : (
            <div className="video-history-list">
              {videos.map(video => (
                <button
                  key={video.id}
                  type="button"
                  onClick={() => setSelectedId(video.id)}
                  className={'video-history-row' + (video.id === selectedVideo?.id ? ' active' : '')}
                  aria-current={video.id === selectedVideo?.id ? 'true' : undefined}
                >
                  <span className="video-history-icon">{statusIcon(video)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-[var(--fg)]">{video.prompt}</span>
                    <span className="mt-0.5 flex items-center gap-1 text-[11.5px] text-[var(--fg-subtle)]"><Clock3 size={11} />{formatDate(video.createdAt)} · {video.model}</span>
                  </span>
                  <span className={'flex-none text-[11.5px] ' + (video.status === 'failed' ? 'text-[var(--status-danger)]' : 'text-[var(--fg-subtle)]')}>{video.acceptanceState === 'unknown_acceptance' ? '受理未知 · 待核对' : videoStatusLabel(video)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
