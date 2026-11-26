import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { UNSAFE_LocationContext } from 'react-router-dom';
import { PageToolbar } from '../components/layout/PageToolbar';
import { VideoConfigPanel } from '../components/video/VideoConfigPanel';
import { VideoStageAndHistory, type VideoMediaMetadata } from '../components/video/VideoStageAndHistory';
import {
  VIDEO_SIZE_PRESETS,
  aspectRatioForSize,
  availableVideoModes,
  durationSecondsFromVideo,
  filterVideoProvidersByMode,
  initialVideoForm,
  isGrokProtocolProvider,
  maxDurationForModel,
  maxResolutionForModel,
  resolutionTierForSize,
  retainVideoProgress,
  type VideoFormState,
  type VideoResolutionTier,
} from '../components/video/videoPresets';
import { nextPollDelay } from '../utils/pollDelay';
import {
  createVideoGeneration,
  deleteVideoGeneration,
  getVideoGeneration,
  getVideoGenerations,
  getVideoModelProviders,
  uploadVideoImage,
  type PublicProvider,
  type VideoGeneration,
  type VideoGenerationMode,
} from '../api';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { useUserStore } from '../store';
import { takeAssetDraft } from '../services/assetHandoff';

export async function fetchVideoGenerationUpdates(
  ids: string[],
  fetchGeneration: (id: string) => Promise<VideoGeneration> = getVideoGeneration,
): Promise<VideoGeneration[]> {
  const results = await Promise.allSettled(ids.map(id => fetchGeneration(id)));
  return results.flatMap(result => (result.status === 'fulfilled' ? [result.value] : []));
}

export function VideoPage() {
  const owner = useUserStore(state => state.userId);
  return <VideoWorkspace key={owner || 'anonymous'} />;
}

function toAbsoluteMediaUrl(url: string): string {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (typeof window !== 'undefined' && url.startsWith('/')) {
    return `${window.location.origin}${url}`;
  }
  return url;
}

function VideoWorkspace() {
  const location = useContext(UNSAFE_LocationContext)?.location;
  const requestKey = useRef<{ signature: string; key: string } | null>(null);
  const sending = useRef(false);
  const [unknownSignature, setUnknownSignature] = useState('');
  const [submitWarning, setSubmitWarning] = useState('');
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [videos, setVideos] = useState<VideoGeneration[]>([]);
  const [form, setForm] = useState<VideoFormState>(initialVideoForm);
  const [selectedId, setSelectedId] = useState('');
  const [mediaInfo, setMediaInfo] = useState<VideoMediaMetadata | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [deletingId, setDeletingId] = useState('');
  const [uploadingImages, setUploadingImages] = useState<Set<string>>(new Set());
  const requests = useRef({ mounted: true, list: 0, change: 0, polling: false });

  useEffect(() => {
    const state = requests.current;
    state.mounted = true;
    return () => {
      state.mounted = false;
      state.list += 1;
      state.change += 1;
    };
  }, []);

  const modes = useMemo(() => availableVideoModes(providers), [providers]);
  const availableProviders = useMemo(
    () => filterVideoProvidersByMode(providers, form.mode),
    [providers, form.mode],
  );
  const editProviders = useMemo(
    () => filterVideoProvidersByMode(providers, 'edit'),
    [providers],
  );
  const selectedProvider = availableProviders.find(provider => provider.provider === form.provider);
  const inherited = location?.state as {
    sourceTask?: { id: string; kind: string; safeParams?: { prompt?: string; width?: number; height?: number } };
    assetSource?: unknown;
  } | null;

  useEffect(() => {
    const task = inherited?.sourceTask;
    const owner = useUserStore.getState().userId;
    const draft = owner ? takeAssetDraft(owner, 'video') : null;
    if (task?.kind === 'video') {
      void getVideoGeneration(task.id)
        .then(video => {
          if (!requests.current.mounted) return;
          setVideos(current => [video, ...current.filter(item => item.id !== video.id)]);
          setSelectedId(video.id);
        })
        .catch(error => toast.error(error instanceof Error ? error.message : '任务定位失败'));
    } else if (draft || task) {
      const params = draft || task?.safeParams;
      const tier: VideoResolutionTier = params?.width && params.height ? resolutionTierForSize(params.width, params.height) : '720p';
      const safeTier: VideoResolutionTier = tier === '1080p' ? '720p' : tier;
      const candidateSizes = VIDEO_SIZE_PRESETS[safeTier];
      const size =
        params?.width && params.height
          ? candidateSizes.reduce((best, candidate) =>
              Math.abs(candidate.width / candidate.height - params.width! / params.height!) <
              Math.abs(best.width / best.height - params.width! / params.height!)
                ? candidate
                : best,
            )
          : null;
      setForm(previous => ({
        ...previous,
        prompt: params?.prompt || previous.prompt,
        ...(size ? { width: size.width, height: size.height, aspectRatio: size.ratio, resolution: safeTier } : {}),
        ...(draft ? { mode: 'image' } : {}),
      }));
      if (draft) {
        setUploadingImages(current => new Set([...current, 'handoff']));
        void uploadVideoImage({ image: draft.imageDataUrl, name: 'asset-reference' })
          .then(image => {
            if (requests.current.mounted) setForm(previous => ({ ...previous, sourceImageUrl: image.url }));
          })
          .catch(error => toast.error(error instanceof Error ? error.message : '参考图上传失败'))
          .finally(() => {
            if (requests.current.mounted) {
              setUploadingImages(current => {
                const next = new Set(current);
                next.delete('handoff');
                return next;
              });
            }
          });
      }
    }
  }, [location?.key, inherited?.sourceTask]);

  const selectedVideo = videos.find(video => video.id === selectedId) || videos[0] || null;
  const matchingUnknown = videos.some(
    video =>
      video.acceptanceState === 'unknown_acceptance' &&
      video.provider === form.provider &&
      video.model === form.model &&
      video.prompt.trim() === form.prompt.trim() &&
      video.mode === form.mode &&
      video.width === form.width &&
      video.height === form.height &&
      video.numFrames === form.numFrames &&
      video.frameRate === form.frameRate,
  );

  const loadVideos = useCallback(async () => {
    const state = requests.current;
    const request = ++state.list;
    const change = ++state.change;
    const result = await getVideoGenerations(30);
    if (!state.mounted || state.list !== request || state.change !== change) return;
    setVideos(current =>
      result.items.map(next => {
        const previous = current.find(video => video.id === next.id);
        return previous ? retainVideoProgress(previous, next) : next;
      }),
    );
    setSelectedId(current =>
      current && result.items.some(item => item.id === current) ? current : result.items[0]?.id || '',
    );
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
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(
    () =>
      subscribeProviderCatalogUpdates(() => {
        void getVideoModelProviders()
          .then(setProviders)
          .catch(() => undefined);
      }),
    [],
  );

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

  // Auto step-down resolution (1080p -> 720p / 480p) or clamp duration if user switches to a model/mode with lower caps
  useEffect(() => {
    if (!form.model) return;
    const maxTier = maxResolutionForModel(form.model, form.mode);
    const maxDur = maxDurationForModel(form.model);
    const currentTier = resolutionTierForSize(form.width, form.height);
    const rank = { '480p': 0, '720p': 1, '1080p': 2 } as const;
    const needsTierStepDown = rank[currentTier] > rank[maxTier];
    const needsDurClamp = form.duration > maxDur;
    if (!needsTierStepDown && !needsDurClamp) return;
    setForm(previous => {
      const next = { ...previous };
      if (needsTierStepDown) {
        const matched =
          VIDEO_SIZE_PRESETS[maxTier].find(s => s.ratio === previous.aspectRatio) || VIDEO_SIZE_PRESETS[maxTier][0];
        next.width = matched.width;
        next.height = matched.height;
        next.resolution = maxTier;
        next.aspectRatio = matched.ratio;
      }
      if (needsDurClamp) {
        next.duration = maxDur;
        next.numFrames = maxDur * 24 + 1;
      }
      return next;
    });
  }, [form.duration, form.height, form.mode, form.model, form.width]);

  useEffect(() => {
    if (requestKey.current && requestKey.current.signature !== JSON.stringify(form)) requestKey.current = null;
  }, [form]);

  const activeVideoIds = JSON.stringify(
    videos.filter(video => ['queued', 'in_progress'].includes(video.status)).map(video => video.id),
  );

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
          failures = updates.length ? 0 : failures + 1;
          if (!disposed && state.mounted && state.change === change) {
            const byId = new Map(updates.map(video => [video.id, video]));
            setVideos(current =>
              current.map(video => {
                const next = byId.get(video.id);
                return next ? retainVideoProgress(video, next) : video;
              }),
            );
          }
        } finally {
          state.polling = false;
        }
      }
      if (!disposed && requests.current.mounted) {
        timer = setTimeout(() => void poll(), nextPollDelay({ failures, visibleMs: 5_000, hiddenMs: 15_000 }));
      }
    };
    const pollWhenVisible = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', pollWhenVisible);
    timer = setTimeout(() => void poll(), 5_000);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', pollWhenVisible);
    };
  }, [activeVideoIds]);

  const updateForm = <K extends keyof VideoFormState>(key: K, value: VideoFormState[K]) => {
    setForm(previous => ({ ...previous, [key]: value }));
  };

  const selectMode = (mode: VideoGenerationMode) => {
    setForm(previous => {
      const next: VideoFormState = { ...previous, mode };
      if (mode === 'first_last') {
        const first = previous.keyframeUrls[0] || previous.sourceImageUrl || '';
        const second = previous.keyframeUrls[1] || '';
        next.keyframeUrls = [first, second];
      } else if (mode === 'reference') {
        const existing = previous.keyframeUrls.filter(Boolean);
        next.keyframeUrls = existing.length > 0 ? existing.slice(0, 4) : [previous.sourceImageUrl || ''];
      } else if (mode === 'keyframes' && previous.keyframeUrls.length < 2) {
        next.keyframeUrls = [previous.keyframeUrls[0] || '', ''];
      }
      return next;
    });
  };

  const updateKeyframe = (index: number, value: string) => {
    setForm(previous => {
      const copy = [...previous.keyframeUrls];
      while (copy.length <= index) copy.push('');
      copy[index] = value;
      return { ...previous, keyframeUrls: copy };
    });
  };

  const swapFirstLast = () => {
    setForm(previous => ({
      ...previous,
      keyframeUrls: [previous.keyframeUrls[1] || '', previous.keyframeUrls[0] || ''],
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

  const selectResolutionTier = (tier: VideoResolutionTier) => {
    setForm(previous => {
      const prevTier = resolutionTierForSize(previous.width, previous.height);
      const prevPreset = VIDEO_SIZE_PRESETS[prevTier].find(
        size => size.width === previous.width && size.height === previous.height,
      );
      const nextSizes = VIDEO_SIZE_PRESETS[tier];
      const matched =
        (prevPreset && nextSizes.find(size => size.ratio === prevPreset.ratio)) ||
        nextSizes.find(size => size.ratio === previous.aspectRatio) ||
        nextSizes[0];
      return {
        ...previous,
        width: matched.width,
        height: matched.height,
        resolution: tier,
        aspectRatio: matched.ratio,
      };
    });
  };

  const selectSize = (width: number, height: number) => {
    setForm(previous => ({
      ...previous,
      width,
      height,
      resolution: resolutionTierForSize(width, height),
      aspectRatio: aspectRatioForSize(width, height),
    }));
  };

  const selectDuration = (seconds: number) => {
    const safeSec = Math.max(1, Math.min(30, Math.round(seconds)));
    setForm(previous => ({
      ...previous,
      duration: safeSec,
      frameRate: 24,
      numFrames: safeSec * 24 + 1,
    }));
  };

  const reuseVideo = (video: VideoGeneration) => {
    const tier = resolutionTierForSize(video.width, video.height);
    const ratio = aspectRatioForSize(video.width, video.height);
    const dur = durationSecondsFromVideo(video);
    const preset =
      VIDEO_SIZE_PRESETS[tier].find(s => s.width === video.width && s.height === video.height) ||
      VIDEO_SIZE_PRESETS[tier].find(s => s.ratio === ratio) ||
      VIDEO_SIZE_PRESETS[tier][0];

    setForm(previous => ({
      ...previous,
      provider: video.provider || previous.provider,
      model: video.model || previous.model,
      mode: video.mode || 'text',
      prompt: video.prompt || '',
      negativePrompt: video.negativePrompt || '',
      sourceImageUrl: video.mode === 'image' ? video.sourceImageUrl || '' : previous.sourceImageUrl,
      sourceVideoUrl: video.mode === 'edit' ? video.sourceImageUrl || '' : previous.sourceVideoUrl,
      keyframeUrls:
        video.keyframeUrls && video.keyframeUrls.length > 0
          ? video.keyframeUrls
          : video.mode === 'first_last'
            ? ['', '']
            : video.mode === 'reference'
              ? ['']
              : previous.keyframeUrls,
      width: preset.width,
      height: preset.height,
      resolution: tier,
      aspectRatio: preset.ratio,
      duration: dur,
      frameRate: video.frameRate || 24,
      numFrames: video.numFrames || dur * 24 + 1,
      numInferenceSteps: video.numInferenceSteps ?? previous.numInferenceSteps,
      seed: video.seed !== null && video.seed !== undefined ? String(video.seed) : '',
    }));
    toast.success('已回填参数到左侧创作面板');
  };

  const editCompletedVideo = (video: VideoGeneration) => {
    const targetProvider = editProviders[0];
    if (!targetProvider) {
      toast.error('当前未配置支持视频编辑的 grok-imagine-video 渠道');
      return;
    }
    const absoluteUrl = toAbsoluteMediaUrl(video.videoUrl);
    setForm(previous => ({
      ...previous,
      mode: 'edit',
      provider: targetProvider.provider,
      model: targetProvider.models[0],
      sourceVideoUrl: absoluteUrl,
      prompt: '',
    }));
    toast.success('已载入源视频，请输入编辑指令');
  };

  const handleDeleteVideo = async (video: VideoGeneration) => {
    setDeletingId(video.id);
    try {
      await deleteVideoGeneration(video.id);
      setVideos(current => {
        const next = current.filter(item => item.id !== video.id);
        if (selectedId === video.id) {
          setSelectedId(next[0]?.id || '');
        }
        return next;
      });
      toast.success('已删除视频记录');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除失败');
    } finally {
      setDeletingId('');
    }
  };

  const submit = async () => {
    if (sending.current) return;
    if (matchingUnknown || unknownSignature === JSON.stringify(form)) {
      setSubmitWarning('这次提交的受理结果待核对，不会重新发送。请刷新任务记录或联系管理员。');
      return;
    }
    if (form.mode !== 'image' && !form.prompt.trim()) {
      toast.error(form.mode === 'edit' ? '请输入视频编辑指令' : '请输入视频提示词');
      return;
    }
    if (!form.provider || !form.model) {
      toast.error('管理员尚未启用可用的视频模型');
      return;
    }
    if (uploadingImages.size > 0) {
      toast.error('请等待素材上传完成');
      return;
    }
    if (form.mode === 'image' && !form.sourceImageUrl.trim()) {
      toast.error('请先上传首帧图片');
      return;
    }
    if (form.mode === 'edit' && !form.sourceVideoUrl.trim()) {
      toast.error('请先上传或粘贴待编辑的源视频');
      return;
    }
    const cleanedUrls = form.keyframeUrls.map(url => url.trim()).filter(Boolean);
    if (form.mode === 'first_last' && cleanedUrls.length !== 2) {
      toast.error('首尾帧模式需要上传首帧和尾帧两张图片');
      return;
    }
    if (form.mode === 'reference' && cleanedUrls.length < 1) {
      toast.error('多图参考模式请至少上传一张参考图片');
      return;
    }
    if (form.mode === 'keyframes' && cleanedUrls.length < 2) {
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
      const isGrok = isGrokProtocolProvider(selectedProvider, form.model);
      const video = await createVideoGeneration({
        requestKey: requestKey.current.key,
        provider: form.provider,
        model: form.model,
        prompt: form.prompt.trim(),
        negativePrompt: form.mode === 'edit' ? undefined : form.negativePrompt.trim() || undefined,
        mode: form.mode,
        sourceImageUrl: form.mode === 'image' ? form.sourceImageUrl.trim() : undefined,
        sourceVideoUrl: form.mode === 'edit' ? form.sourceVideoUrl.trim() : undefined,
        keyframeUrls: ['first_last', 'reference', 'keyframes'].includes(form.mode) ? cleanedUrls : undefined,
        width: form.width,
        height: form.height,
        duration: form.mode === 'edit' ? undefined : form.duration,
        aspectRatio: form.mode === 'edit' ? undefined : form.aspectRatio,
        resolution: form.mode === 'edit' ? undefined : form.resolution,
        generateAudio: isGrok && form.mode !== 'edit' ? form.generateAudio : undefined,
        numFrames: form.numFrames,
        frameRate: form.frameRate,
        numInferenceSteps: form.numInferenceSteps,
        seed: form.seed === '' ? undefined : Number(form.seed),
      });
      if (!requests.current.mounted) return;
      requests.current.change += 1;
      setVideos(current => [video, ...current.filter(item => item.id !== video.id)]);
      setSelectedId(video.id);
      if (video.acceptanceState === 'unknown_acceptance') {
        setUnknownSignature(signature);
        setSubmitWarning('供应商受理结果未知，任务已保留待核对，不会自动重发或退款。');
      } else {
        requestKey.current = null;
        toast.success(form.mode === 'edit' ? '视频编辑任务已提交' : '视频任务已提交');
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

  const submitDisabled =
    submitting ||
    uploadingImages.size > 0 ||
    availableProviders.length === 0 ||
    matchingUnknown ||
    unknownSignature === JSON.stringify(form);

  return (
    <div className="video-studio">
      <PageToolbar>
        <div className="toolbar-actions">
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="btn-ghost btn-sm"
            aria-label="刷新视频任务"
            title="刷新"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
            <span className="hidden sm:inline">刷新</span>
          </button>
        </div>
      </PageToolbar>

      <VideoConfigPanel
        form={form}
        modes={modes}
        availableProviders={availableProviders}
        selectedProvider={selectedProvider}
        hasAssetSource={Boolean(inherited?.assetSource)}
        submitting={submitting}
        loading={loading}
        uploadingCount={uploadingImages.size}
        submitWarning={submitWarning}
        matchingUnknown={matchingUnknown}
        submitDisabled={submitDisabled}
        onSelectMode={selectMode}
        onUpdateForm={updateForm}
        onSelectProvider={value => {
          const provider = availableProviders.find(item => item.provider === value);
          setForm(previous => ({ ...previous, provider: value, model: provider?.models[0] || '' }));
        }}
        onUpdateKeyframe={updateKeyframe}
        onSwapFirstLast={swapFirstLast}
        onAddKeyframe={() =>
          setForm(previous => ({ ...previous, keyframeUrls: [...previous.keyframeUrls, ''] }))
        }
        onRemoveKeyframe={index =>
          setForm(previous => ({
            ...previous,
            keyframeUrls: previous.keyframeUrls.filter((_, itemIndex) => itemIndex !== index),
          }))
        }
        onSelectResolutionTier={selectResolutionTier}
        onSelectSize={selectSize}
        onSelectDuration={selectDuration}
        onSetImageUploading={setImageUploading}
        onSubmit={() => void submit()}
      />

      <VideoStageAndHistory
        loading={loading}
        videos={videos}
        selectedVideo={selectedVideo}
        mediaInfo={mediaInfo}
        canEditVideo={editProviders.length > 0}
        deletingId={deletingId}
        onSelectVideo={setSelectedId}
        onLoadedMetadata={setMediaInfo}
        onReuseVideo={reuseVideo}
        onEditVideo={editCompletedVideo}
        onDeleteVideo={video => void handleDeleteVideo(video)}
      />
    </div>
  );
}
