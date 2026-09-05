import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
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
import { StudioPageHeader } from '../components/layout/StudioPageHeader';
import {
  createVideoGeneration,
  getVideoModelProviders,
  getVideoGeneration,
  getVideoGenerations,
  uploadVideoImage,
  type PublicProvider,
  type VideoGeneration,
  type VideoGenerationMode,
} from '../api';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';

const MAX_VIDEO_IMAGE_BYTES = 5 * 1024 * 1024;

const MODES: Array<{ id: VideoGenerationMode; label: string; icon: typeof Type }> = [
  { id: 'text', label: '文生视频', icon: Type },
  { id: 'image', label: '图生视频', icon: ImageIcon },
  { id: 'keyframes', label: '关键帧', icon: Images },
];

const VIDEO_SIZES = [
  { label: '推荐', detail: '1152 x 768', width: 1152, height: 768 },
  { label: '16:9', detail: '1152 x 648', width: 1152, height: 648 },
  { label: '9:16', detail: '648 x 1152', width: 648, height: 1152 },
  { label: '1:1', detail: '768 x 768', width: 768, height: 768 },
  { label: '4:3', detail: '1024 x 768', width: 1024, height: 768 },
  { label: '3:4', detail: '768 x 1024', width: 768, height: 1024 },
];

const DURATIONS = [
  { label: '3 秒', frames: 81 },
  { label: '5 秒', frames: 121 },
  { label: '10 秒', frames: 241 },
  { label: '18 秒', frames: 441 },
];

const STATUS_LABELS = {
  queued: '排队中',
  in_progress: '生成中',
  completed: '已完成',
  failed: '失败',
} as const;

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
  width: 1152,
  height: 768,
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
    <div className="space-y-2">
      <span className="block text-xs" style={{ color: 'var(--theme-text-muted)' }}>{label}</span>
      {value ? (
        <div className="relative overflow-hidden rounded-lg border border-surface-border/70 bg-black/20">
          <img src={value} alt={label} className="h-40 w-full object-contain" />
          <div className="absolute inset-x-0 bottom-0 flex justify-end gap-2 bg-gradient-to-t from-black/85 to-transparent p-3">
            <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading} className="btn-ghost bg-black/55 px-3 py-1.5 text-xs" title="重新选择">
              {uploading ? <LoaderCircle size={14} className="animate-spin" /> : <UploadCloud size={14} />}
            </button>
            <button type="button" onClick={() => onChange('')} disabled={uploading} className="btn-ghost bg-black/55 px-3 py-1.5 text-xs text-red-200" title="删除图片">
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
          className="flex h-32 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed transition-colors disabled:cursor-wait"
          style={{
            color: 'var(--theme-text-muted)',
            borderColor: dragging ? 'var(--theme-primary)' : 'var(--theme-border)',
            background: dragging ? 'color-mix(in srgb, var(--theme-primary) 10%, transparent)' : 'rgba(0,0,0,0.08)',
          }}
        >
          {uploading ? <LoaderCircle size={24} className="animate-spin" style={{ color: 'var(--theme-primary-soft)' }} /> : <UploadCloud size={24} style={{ color: 'var(--theme-primary-soft)' }} />}
          <span className="text-sm font-medium">{uploading ? '正在上传' : '选择本地图片'}</span>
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
        className="input-field h-9 w-full text-xs"
        placeholder="或粘贴公开图片 URL"
        disabled={uploading}
        aria-label={`${label} URL`}
      />
    </div>
  );
}

export function VideoPage() {
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [videos, setVideos] = useState<VideoGeneration[]>([]);
  const [form, setForm] = useState<FormState>(initialForm);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [uploadingImages, setUploadingImages] = useState<Set<string>>(new Set());

  const availableProviders = useMemo(
    () => videoModels(providers, form.mode),
    [providers, form.mode],
  );
  const selectedProvider = availableProviders.find(provider => provider.provider === form.provider);
  const selectedVideo = videos.find(video => video.id === selectedId) || videos[0] || null;

  const loadVideos = useCallback(async () => {
    const result = await getVideoGenerations(30);
    setVideos(result.items);
    setSelectedId(current => current && result.items.some(item => item.id === current)
      ? current
      : result.items[0]?.id || '');
  }, []);

  useEffect(() => {
    let disposed = false;
    Promise.all([getVideoModelProviders(), getVideoGenerations(30)])
      .then(([providerList, videoList]) => {
        if (disposed) return;
        setProviders(providerList);
        setVideos(videoList.items);
        setSelectedId(videoList.items[0]?.id || '');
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
    const active = videos.filter(video => ['queued', 'in_progress'].includes(video.status));
    if (active.length === 0) return undefined;

    const timer = window.setInterval(() => {
      void fetchVideoGenerationUpdates(active.map(video => video.id))
        .then(updates => {
          const byId = new Map(updates.map(video => [video.id, video]));
          setVideos(current => current.map(video => byId.get(video.id) || video));
        });
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [videos]);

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
    if (!form.prompt.trim()) {
      toast.error('请输入视频提示词');
      return;
    }
    if (!form.provider || !form.model) {
      toast.error('管理员尚未启用可用的视频模型');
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

    setSubmitting(true);
    try {
      const video = await createVideoGeneration({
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
      setVideos(current => [video, ...current.filter(item => item.id !== video.id)]);
      setSelectedId(video.id);
      toast.success('视频任务已提交');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '视频任务提交失败');
      await loadVideos().catch(() => {});
    } finally {
      setSubmitting(false);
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
    <div className="product-surface video-studio-surface">
      <StudioPageHeader
        eyebrow="Video Studio"
        title="AI 视频生成"
        description="文生视频、图生视频和关键帧，配置与结果共用一条水平轨道。"
        action={(
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="btn-ghost flex h-9 w-9 items-center justify-center"
            aria-label="刷新视频任务"
            title="刷新"
          >
            <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
          </button>
        )}
      />

      <div className="studio-split-grid">
        <section className="glass studio-panel min-w-0 overflow-hidden">
          <div className="studio-panel-head">
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-surface-border/70 bg-black/10 p-1">
              {MODES.map(({ id, label, icon: Icon }) => {
                const active = form.mode === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => updateForm('mode', id)}
                    className="flex min-h-10 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors sm:text-sm"
                    style={active ? {
                      color: 'var(--theme-text)',
                      background: 'color-mix(in srgb, var(--theme-primary) 20%, transparent)',
                    } : { color: 'var(--theme-text-muted)' }}
                  >
                    <Icon size={15} />{label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-5 p-4 sm:p-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                <span>供应商</span>
                <select
                  value={form.provider}
                  onChange={event => {
                    const provider = availableProviders.find(item => item.provider === event.target.value);
                    setForm(previous => ({ ...previous, provider: event.target.value, model: provider?.models[0] || '' }));
                  }}
                  className="input-field h-10 w-full"
                >
                  {availableProviders.length === 0 && <option value="">暂无可用供应商</option>}
                  {availableProviders.map(provider => <option key={provider.provider} value={provider.provider}>{provider.label || provider.provider}</option>)}
                </select>
              </label>
              <label className="space-y-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                <span>模型</span>
                <select value={form.model} onChange={event => updateForm('model', event.target.value)} className="input-field h-10 w-full">
                  {!selectedProvider && <option value="">暂无可用模型</option>}
                  {selectedProvider?.models.map(model => <option key={model} value={model}>{model}</option>)}
                </select>
              </label>
            </div>

            <label className="block space-y-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
              <span>视频提示词</span>
              <textarea
                value={form.prompt}
                onChange={event => updateForm('prompt', event.target.value)}
                maxLength={4000}
                rows={5}
                className="input-field w-full resize-y leading-6"
                placeholder="描述主体、动作、镜头运动和画面氛围"
              />
            </label>

            <label className="block space-y-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
              <span>反向提示词</span>
              <textarea
                value={form.negativePrompt}
                onChange={event => updateForm('negativePrompt', event.target.value)}
                maxLength={2000}
                rows={2}
                className="input-field w-full resize-y leading-6"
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
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>关键帧图片</span>
                  <button
                    type="button"
                    onClick={() => setForm(previous => ({ ...previous, keyframeUrls: [...previous.keyframeUrls, ''] }))}
                    disabled={form.keyframeUrls.length >= 8 || uploadingImages.size > 0}
                    className="btn-ghost flex h-8 w-8 items-center justify-center disabled:opacity-40"
                    aria-label="添加关键帧"
                    title="添加关键帧"
                  >
                    <Plus size={15} />
                  </button>
                </div>
                {form.keyframeUrls.map((url, index) => (
                  <div key={index} className="relative rounded-lg border border-surface-border/55 p-3 pt-8">
                    <span className="absolute left-3 top-3 text-xs font-medium" style={{ color: 'var(--theme-primary-soft)' }}>关键帧 {index + 1}</span>
                    <button
                      type="button"
                      onClick={() => setForm(previous => ({ ...previous, keyframeUrls: previous.keyframeUrls.filter((_, itemIndex) => itemIndex !== index) }))}
                      disabled={form.keyframeUrls.length <= 2 || uploadingImages.size > 0}
                      className="btn-ghost absolute right-2 top-2 flex h-7 w-7 items-center justify-center disabled:opacity-35"
                      aria-label={`删除关键帧 ${index + 1}`}
                      title="删除"
                    >
                      <Trash2 size={14} />
                    </button>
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

            <div className="space-y-2">
              <span className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>画面尺寸</span>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {VIDEO_SIZES.map(size => {
                  const active = form.width === size.width && form.height === size.height;
                  return (
                    <button
                      key={`${size.width}x${size.height}`}
                      type="button"
                      onClick={() => setForm(previous => ({ ...previous, width: size.width, height: size.height }))}
                      className="min-h-12 rounded-md border px-2 py-1.5 text-left transition-colors"
                      style={active ? {
                        color: 'var(--theme-text)',
                        borderColor: 'color-mix(in srgb, var(--theme-primary) 58%, transparent)',
                        background: 'color-mix(in srgb, var(--theme-primary) 12%, transparent)',
                      } : { color: 'var(--theme-text-muted)', borderColor: 'var(--theme-border)' }}
                    >
                      <span className="block text-xs font-medium">{size.label}</span>
                      <span className="block text-[10px]" style={{ color: 'var(--theme-text-subtle)' }}>{size.detail}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>视频时长</span>
              <div className="grid grid-cols-4 gap-2">
                {DURATIONS.map(duration => (
                  <button
                    key={duration.frames}
                    type="button"
                    onClick={() => updateForm('numFrames', duration.frames)}
                    className="min-h-10 rounded-md border text-xs font-medium transition-colors"
                    style={form.numFrames === duration.frames ? {
                      color: 'var(--theme-text)',
                      borderColor: 'color-mix(in srgb, var(--theme-primary) 58%, transparent)',
                      background: 'color-mix(in srgb, var(--theme-primary) 12%, transparent)',
                    } : { color: 'var(--theme-text-muted)', borderColor: 'var(--theme-border)' }}
                  >
                    {duration.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <label className="space-y-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                <span>帧率</span>
                <input type="number" min={1} max={60} value={form.frameRate} onChange={event => updateForm('frameRate', Number(event.target.value))} className="input-field h-10 w-full" />
              </label>
              <label className="space-y-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                <span>推理步数</span>
                <input type="number" min={1} max={100} value={form.numInferenceSteps} onChange={event => updateForm('numInferenceSteps', Number(event.target.value))} className="input-field h-10 w-full" />
              </label>
              <label className="space-y-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                <span>随机种子</span>
                <input type="number" min={0} max={2147483647} value={form.seed} onChange={event => updateForm('seed', event.target.value)} className="input-field h-10 w-full" placeholder="随机" />
              </label>
            </div>
          </div>

          <footer className="border-t border-surface-border/70 p-4 sm:p-5">
            <motion.button
              type="button"
              whileHover={{ scale: submitting ? 1 : 1.01 }}
              whileTap={{ scale: submitting ? 1 : 0.99 }}
              onClick={() => void submit()}
              disabled={submitting || loading || uploadingImages.size > 0 || availableProviders.length === 0}
              className="btn-primary flex min-h-12 w-full items-center justify-center gap-2 rounded-lg disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? <><LoaderCircle size={17} className="animate-spin" />正在提交</> : <><Wand2 size={17} />生成视频</>}
            </motion.button>
          </footer>
        </section>

        <section className="glass studio-panel flex min-h-[680px] min-w-0 flex-col overflow-hidden xl:min-h-0">
          <header className="studio-panel-head flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Film size={17} style={{ color: 'var(--theme-primary-soft)' }} />
              <h2 className="text-sm font-semibold" style={{ color: 'var(--theme-text-soft)' }}>视频结果</h2>
            </div>
            {selectedVideo && (
              <span className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                {statusIcon(selectedVideo)}{STATUS_LABELS[selectedVideo.status]}
              </span>
            )}
          </header>

          <div className="min-h-0 flex-1 p-4 sm:p-5">
            {!selectedVideo ? (
              <div className="flex h-full min-h-96 flex-col items-center justify-center text-center">
                <span className="flex h-16 w-16 items-center justify-center rounded-lg border border-surface-border/70 bg-black/10">
                  <Film size={28} style={{ color: 'var(--theme-primary-soft)' }} />
                </span>
                <h3 className="mt-4 text-base font-semibold" style={{ color: 'var(--theme-text-soft)' }}>暂无视频任务</h3>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="overflow-hidden rounded-lg border border-surface-border/70 bg-black/30">
                  {selectedVideo.status === 'completed' && selectedVideo.videoUrl ? (
                    <video
                      key={selectedVideo.videoUrl}
                      src={selectedVideo.videoUrl}
                      controls
                      playsInline
                      className="aspect-video max-h-[620px] w-full bg-black object-contain"
                    />
                  ) : selectedVideo.status === 'failed' ? (
                    <div className="flex aspect-video min-h-72 items-center justify-center p-8 text-center">
                      <div>
                        <AlertCircle size={30} className="mx-auto text-red-300" />
                        <p className="mt-3 text-sm font-medium text-red-200">视频生成失败</p>
                        <p className="mt-2 max-w-lg text-xs leading-5 text-red-300/70">{selectedVideo.error || '供应商未返回错误详情'}</p>
                      </div>
                    </div>
                  ) : (
                    <div className="flex aspect-video min-h-72 items-center justify-center p-8 text-center">
                      <div className="w-full max-w-sm">
                        <LoaderCircle size={32} className="mx-auto animate-spin text-cyan-300" />
                        <p className="mt-3 text-sm font-medium" style={{ color: 'var(--theme-text-soft)' }}>{STATUS_LABELS[selectedVideo.status]}</p>
                        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/10">
                          <motion.div className="h-full rounded-full bg-cyan-400" animate={{ width: `${Math.max(2, selectedVideo.progress)}%` }} />
                        </div>
                        <p className="mt-2 text-xs" style={{ color: 'var(--theme-text-subtle)' }}>{selectedVideo.progress}%</p>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-start gap-3 border-b border-surface-border/60 pb-4">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm leading-6" style={{ color: 'var(--theme-text-soft)' }}>{selectedVideo.prompt}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                      <span>{selectedVideo.model}</span>
                      <span>{selectedVideo.width} x {selectedVideo.height}</span>
                      <span>{selectedVideo.numFrames} 帧</span>
                    </div>
                  </div>
                  {selectedVideo.videoUrl && (
                    <div className="flex items-center gap-2">
                      <a href={selectedVideo.videoUrl} download className="btn-ghost flex h-9 w-9 items-center justify-center" aria-label="下载视频" title="下载"><Download size={15} /></a>
                      <a href={selectedVideo.videoUrl} target="_blank" rel="noreferrer" className="btn-ghost flex h-9 w-9 items-center justify-center" aria-label="打开视频" title="打开"><ExternalLink size={15} /></a>
                    </div>
                  )}
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold" style={{ color: 'var(--theme-text-muted)' }}>任务记录</h3>
                    <span className="text-[10px]" style={{ color: 'var(--theme-text-faint)' }}>{videos.length}</span>
                  </div>
                  <div className="max-h-72 overflow-y-auto rounded-lg border border-surface-border/65">
                    {videos.map(video => (
                      <button
                        key={video.id}
                        type="button"
                        onClick={() => setSelectedId(video.id)}
                        className="flex min-h-14 w-full items-center gap-3 border-b border-surface-border/55 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-white/5"
                        style={video.id === selectedVideo.id ? { background: 'color-mix(in srgb, var(--theme-primary) 10%, transparent)' } : undefined}
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-surface-border/70 bg-black/10">{statusIcon(video)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium" style={{ color: 'var(--theme-text-soft)' }}>{video.prompt}</span>
                          <span className="mt-0.5 flex items-center gap-1 text-[10px]" style={{ color: 'var(--theme-text-subtle)' }}><Clock3 size={10} />{formatDate(video.createdAt)}</span>
                        </span>
                        <span className="shrink-0 text-[10px]" style={{ color: video.status === 'failed' ? 'var(--status-danger)' : 'var(--theme-text-subtle)' }}>{STATUS_LABELS[video.status]}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
