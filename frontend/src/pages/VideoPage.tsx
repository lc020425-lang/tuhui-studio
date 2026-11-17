import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { UNSAFE_LocationContext } from 'react-router-dom';
import { PageToolbar } from '../components/layout/PageToolbar';
import { VideoConfigPanel } from '../components/video/VideoConfigPanel';
import { VideoStageAndHistory, type VideoMediaMetadata } from '../components/video/VideoStageAndHistory';
import {
  VIDEO_SIZE_PRESETS,
  filterVideoProvidersByMode,
  initialVideoForm,
  resolutionTierForSize,
  retainVideoProgress,
  type VideoFormState,
  type VideoResolutionTier,
} from '../components/video/videoPresets';
import { nextPollDelay } from '../utils/pollDelay';
import {
  createVideoGeneration,
  getVideoGeneration,
  getVideoGenerations,
  getVideoModelProviders,
  uploadVideoImage,
  type PublicProvider,
  type VideoGeneration,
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

  const availableProviders = useMemo(
    () => filterVideoProvidersByMode(providers, form.mode),
    [providers, form.mode],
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
      const tier = params?.width && params.height ? resolutionTierForSize(params.width, params.height) : '720p';
      const candidateSizes = VIDEO_SIZE_PRESETS[tier];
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
        ...(size ? { width: size.width, height: size.height } : {}),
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

  const updateKeyframe = (index: number, value: string) => {
    setForm(previous => ({
      ...previous,
      keyframeUrls: previous.keyframeUrls.map((url, itemIndex) => (itemIndex === index ? value : url)),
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
      const matched = (prevPreset && nextSizes.find(size => size.ratio === prevPreset.ratio)) || nextSizes[0];
      return { ...previous, width: matched.width, height: matched.height };
    });
  };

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
        availableProviders={availableProviders}
        selectedProvider={selectedProvider}
        hasAssetSource={Boolean(inherited?.assetSource)}
        submitting={submitting}
        loading={loading}
        uploadingCount={uploadingImages.size}
        submitWarning={submitWarning}
        matchingUnknown={matchingUnknown}
        submitDisabled={submitDisabled}
        onUpdateForm={updateForm}
        onSelectProvider={value => {
          const provider = availableProviders.find(item => item.provider === value);
          setForm(previous => ({ ...previous, provider: value, model: provider?.models[0] || '' }));
        }}
        onUpdateKeyframe={updateKeyframe}
        onAddKeyframe={() => setForm(previous => ({ ...previous, keyframeUrls: [...previous.keyframeUrls, ''] }))}
        onRemoveKeyframe={index =>
          setForm(previous => ({
            ...previous,
            keyframeUrls: previous.keyframeUrls.filter((_, itemIndex) => itemIndex !== index),
          }))
        }
        onSelectResolutionTier={selectResolutionTier}
        onSelectSize={(width, height) => setForm(previous => ({ ...previous, width, height }))}
        onSetImageUploading={setImageUploading}
        onSubmit={() => void submit()}
      />

      <VideoStageAndHistory
        loading={loading}
        videos={videos}
        selectedVideo={selectedVideo}
        mediaInfo={mediaInfo}
        onSelectVideo={setSelectedId}
        onLoadedMetadata={setMediaInfo}
      />
    </div>
  );
}
