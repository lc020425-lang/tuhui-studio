import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { UNSAFE_LocationContext, UNSAFE_NavigationContext } from 'react-router-dom';
import { PageToolbar } from '../components/layout/PageToolbar';
import { formatCatalogError } from '../components/common/CatalogStatusAlert';
import { VideoConfigPanel } from '../components/video/VideoConfigPanel';
import { VideoStageAndHistory, type VideoMediaMetadata } from '../components/video/VideoStageAndHistory';
import {
  VIDEO_SIZE_PRESETS,
  aspectRatioForSize,
  availableVideoModes,
  durationSecondsFromVideo,
  filterVideoProvidersByMode,
  initialVideoForm,
  isGeminiVideoProvider,
  maxDurationForModel,
  maxReferencesForModel,
  maxResolutionForModel,
  minDurationForModel,
  resolutionTierForSize,
  retainVideoProgress,
  supportsAudioToggleForModel,
  supportsCameraFixedForModel,
  supportsExtendedRatiosForModel,
  type VideoAspectRatio,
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
import { handOffAsset, takeAssetDraft } from '../services/assetHandoff';
import { subscribeTrayInject } from '../services/assetTray';
import { toReferenceDataUrl } from '../services/referenceImages';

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

const RESOLUTION_RANK: Record<VideoResolutionTier, number> = {
  '480p': 0,
  '720p': 1,
  '1080p': 2,
  '4k': 3,
};

function VideoWorkspace() {
  const location = useContext(UNSAFE_LocationContext)?.location;
  const navigation = useContext(UNSAFE_NavigationContext);
  const requestKey = useRef<{ signature: string; key: string } | null>(null);
  const sending = useRef(false);
  const [unknownSignature, setUnknownSignature] = useState('');
  const [submitWarning, setSubmitWarning] = useState('');
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [providersError, setProvidersError] = useState('');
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
  const extendProviders = useMemo(
    () => filterVideoProvidersByMode(providers, 'extend'),
    [providers],
  );
  const effectiveForm = useMemo<VideoFormState>(() => {
    const matchedProvider = availableProviders.find(item => item.provider === form.provider);
    const activeProvider = matchedProvider?.models.includes(form.model) ? matchedProvider : availableProviders[0];
    const resolvedProvider = activeProvider?.provider || '';
    const resolvedModel = matchedProvider?.models.includes(form.model)
      ? form.model
      : activeProvider?.models[0] || '';
    const next: VideoFormState =
      resolvedProvider === form.provider && resolvedModel === form.model
        ? form
        : { ...form, provider: resolvedProvider, model: resolvedModel };
    if (!next.model) return next;
    const maxTier = maxResolutionForModel(next.model, next.mode, activeProvider);
    const minDur = minDurationForModel(next.model, next.mode, activeProvider);
    const maxDur = maxDurationForModel(next.model, next.mode, activeProvider);
    const isGemini = isGeminiVideoProvider(activeProvider, next.model);
    const supportsExtended = supportsExtendedRatiosForModel(activeProvider, next.model);
    const currentTier = resolutionTierForSize(next.width, next.height);
    const needsTierStepDown = RESOLUTION_RANK[currentTier] > RESOLUTION_RANK[maxTier];
    const isExtendedRatio = VIDEO_SIZE_PRESETS[currentTier].some(
      size => size.ratio === next.aspectRatio && size.extended,
    );
    const needsRatioClamp =
      (isGemini && !['16:9', '9:16'].includes(next.aspectRatio))
      || (!isGemini && !supportsExtended && isExtendedRatio);
    const needsDurClamp = next.duration > maxDur || next.duration < minDur;
    if (!needsTierStepDown && !needsRatioClamp && !needsDurClamp) return next;
    const clamped: VideoFormState = { ...next };
    const targetTier = needsTierStepDown ? maxTier : currentTier;
    if (needsTierStepDown || needsRatioClamp) {
      const targetRatio: VideoAspectRatio = needsRatioClamp
        ? (isGemini
          ? (clamped.height > clamped.width ? '9:16' : '16:9')
          : clamped.aspectRatio === '2:3'
            ? '3:4'
            : (clamped.height > clamped.width ? '9:16' : '16:9'))
        : clamped.aspectRatio;
      const matchedSize =
        VIDEO_SIZE_PRESETS[targetTier].find(s => s.ratio === targetRatio) || VIDEO_SIZE_PRESETS[targetTier][0];
      clamped.width = matchedSize.width;
      clamped.height = matchedSize.height;
      clamped.resolution = targetTier;
      clamped.aspectRatio = matchedSize.ratio;
    }
    if (needsDurClamp) {
      const safeDur = Math.max(minDur, Math.min(maxDur, clamped.duration));
      clamped.duration = safeDur;
      clamped.numFrames = safeDur * 24 + 1;
    }
    return clamped;
  }, [availableProviders, form]);
  const selectedProvider = availableProviders.find(provider => provider.provider === effectiveForm.provider);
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
      const safeTier: VideoResolutionTier = tier === '1080p' || tier === '4k' ? '720p' : tier;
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
      queueMicrotask(() => {
        if (!requests.current.mounted) return;
        setForm(previous => {
          const nextPrompt = draft?.videoUrl && draft.videoMode === 'edit' ? '' : params?.prompt || previous.prompt;
          return {
            ...previous,
            prompt: nextPrompt,
            ...(size ? { width: size.width, height: size.height, aspectRatio: size.ratio, resolution: safeTier } : {}),
            ...(draft
              ? draft.videoUrl
                ? {
                    mode: draft.videoMode === 'edit' ? 'edit' : 'extend',
                    sourceVideoUrl: toAbsoluteMediaUrl(draft.videoUrl),
                    previousInteractionId: '',
                  }
                : draft.imageDataUrls && draft.imageDataUrls.length >= 2
                  ? {
                      mode: draft.videoMode === 'first_last' || draft.imageDataUrls.length === 2 ? 'first_last' : 'reference',
                      keyframeUrls: draft.imageDataUrls.slice(0, 14).map(() => ''),
                    }
                  : { mode: 'image' }
              : {}),
          };
        });
        if (draft && !draft.videoUrl) {
          const multiUrls = draft.imageDataUrls && draft.imageDataUrls.length >= 2 ? draft.imageDataUrls.slice(0, 14) : null;
          if (multiUrls) {
            setUploadingImages(current => new Set([...current, 'handoff']));
            void Promise.all(
              multiUrls.map((image, index) => uploadVideoImage({ image, name: `asset-reference-${index + 1}` })),
            )
              .then(hostedList => {
                if (requests.current.mounted) {
                  setForm(previous => ({
                    ...previous,
                    keyframeUrls: hostedList.map(item => item.url),
                  }));
                  toast.success(
                    multiUrls.length === 2
                      ? '已载入首尾帧图片，可直接生成平滑过渡视频'
                      : `已载入 ${multiUrls.length} 张参考图，可直接生成多图一致性视频`,
                  );
                }
              })
              .catch(error => toast.error(error instanceof Error ? error.message : '多图参考上传失败'))
              .finally(() => {
                if (requests.current.mounted) {
                  setUploadingImages(current => {
                    const next = new Set(current);
                    next.delete('handoff');
                    return next;
                  });
                }
              });
          } else if (draft.imageDataUrl) {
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
      });
    }
  }, [location?.key, inherited?.sourceTask]);

  const selectedVideo = videos.find(video => video.id === selectedId) || videos[0] || null;
  const matchingUnknown = videos.some(
    video =>
      video.acceptanceState === 'unknown_acceptance' &&
      video.provider === effectiveForm.provider &&
      video.model === effectiveForm.model &&
      video.prompt.trim() === effectiveForm.prompt.trim() &&
      video.mode === effectiveForm.mode &&
      video.width === effectiveForm.width &&
      video.height === effectiveForm.height &&
      video.numFrames === effectiveForm.numFrames &&
      video.frameRate === effectiveForm.frameRate,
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

  const reloadProviders = useCallback(async () => {
    setProvidersLoading(true);
    setProvidersError('');
    try {
      const list = await getVideoModelProviders();
      if (!requests.current.mounted) return;
      setProviders(list);
      setProvidersError('');
    } catch (error) {
      if (!requests.current.mounted) return;
      setProvidersError(formatCatalogError(error, '视频模型目录读取失败'));
    } finally {
      if (requests.current.mounted) setProvidersLoading(false);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    const state = requests.current;
    const request = ++state.list;
    const change = ++state.change;
    void Promise.allSettled([getVideoModelProviders(), getVideoGenerations(30)])
      .then(([providersRes, videosRes]) => {
        if (disposed) return;
        if (providersRes.status === 'fulfilled') {
          setProviders(providersRes.value);
          setProvidersError('');
        } else {
          setProvidersError(formatCatalogError(providersRes.reason, '视频模型目录读取失败'));
        }
        if (videosRes.status === 'fulfilled') {
          if (state.list === request && state.change === change) {
            setVideos(videosRes.value.items);
            setSelectedId(videosRes.value.items[0]?.id || '');
          }
        } else {
          toast.error(formatCatalogError(videosRes.reason, '视频任务列表加载失败'));
        }
      })
      .finally(() => {
        if (!disposed) {
          setProvidersLoading(false);
          setLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(
    () =>
      subscribeProviderCatalogUpdates(() => {
        void reloadProviders();
      }),
    [reloadProviders],
  );

  useEffect(
    () =>
      subscribeTrayInject(injected => {
        const videoItem = injected.find(item => item.kind === 'video');
        const imageItems = injected.filter(item => item.kind === 'image');
        if (!imageItems.length && videoItem) {
          setForm(previous => ({
            ...previous,
            mode: 'extend',
            sourceVideoUrl: toAbsoluteMediaUrl(videoItem.url),
            previousInteractionId: '',
            prompt: videoItem.prompt || previous.prompt,
          }));
          return;
        }
        if (!imageItems.length) return;
        setUploadingImages(current => new Set([...current, 'tray-inject']));
        void Promise.all(
          imageItems.slice(0, 14).map(async (entry, idx) => {
            const dataUrl = await toReferenceDataUrl(entry.url);
            return uploadVideoImage({ image: dataUrl, name: `tray-ref-${idx + 1}.png` });
          }),
        )
          .then(hosted => {
            if (!requests.current.mounted) return;
            const urls = hosted.map(item => item.url);
            setForm(previous => ({
              ...previous,
              mode: urls.length === 1 ? 'image' : urls.length === 2 ? 'first_last' : 'reference',
              ...(urls.length === 1 ? { sourceImageUrl: urls[0] } : { keyframeUrls: urls }),
              prompt: previous.prompt || imageItems[0].prompt || '',
            }));
          })
          .catch(error => toast.error(error instanceof Error ? error.message : '托盘素材上传失败'))
          .finally(() => {
            if (requests.current.mounted) {
              setUploadingImages(current => {
                const next = new Set(current);
                next.delete('tray-inject');
                return next;
              });
            }
          });
      }),
    [],
  );

  useEffect(() => {
    if (requestKey.current && requestKey.current.signature !== JSON.stringify(effectiveForm)) requestKey.current = null;
  }, [effectiveForm]);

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
      if (mode !== 'edit' && mode !== 'extend') {
        next.previousInteractionId = '';
      }
      if (mode === 'first_last') {
        const first = previous.keyframeUrls[0] || previous.sourceImageUrl || '';
        const second = previous.keyframeUrls[1] || '';
        next.keyframeUrls = [first, second];
      } else if (mode === 'reference') {
        const maxRefs = maxReferencesForModel(selectedProvider, previous.model);
        const existing = previous.keyframeUrls.filter(Boolean);
        next.keyframeUrls = existing.length > 0 ? existing.slice(0, maxRefs) : [previous.sourceImageUrl || ''];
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

  const applyQuickScene = (scene: { prompt: string; aspectRatio?: VideoAspectRatio; duration?: number }) => {
    setForm(previous => {
      const next = { ...previous, prompt: scene.prompt };
      if (scene.aspectRatio) {
        const tier = resolutionTierForSize(previous.width, previous.height);
        const matched = VIDEO_SIZE_PRESETS[tier].find(s => s.ratio === scene.aspectRatio);
        if (matched) {
          next.width = matched.width;
          next.height = matched.height;
          next.aspectRatio = matched.ratio;
          next.resolution = tier;
        }
      }
      if (scene.duration) {
        const minDur = minDurationForModel(previous.model, previous.mode, selectedProvider);
        const maxDur = maxDurationForModel(previous.model, previous.mode, selectedProvider);
        const clamped = Math.max(minDur, Math.min(maxDur, scene.duration));
        next.duration = clamped;
        next.numFrames = clamped * 24 + 1;
      }
      return next;
    });
    toast.success('已填入电商视频场景模板');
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
      sourceVideoUrl: video.mode === 'edit' || video.mode === 'extend' ? video.sourceImageUrl || '' : previous.sourceVideoUrl,
      previousInteractionId: '',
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
    const geminiMatch = editProviders.find(
      p => p.provider === video.provider && isGeminiVideoProvider(p, video.model),
    );
    const preferredGemini = editProviders.find(p => isGeminiVideoProvider(p, p.models[0] || ''));
    const targetProvider = geminiMatch || preferredGemini || editProviders[0];
    if (!targetProvider) {
      toast.error('当前未配置支持视频编辑的 Gemini Omni 或 Grok 渠道');
      return;
    }
    const targetModel = geminiMatch && targetProvider.models.includes(video.model)
      ? video.model
      : targetProvider.models[0];
    const canReuseInteraction = Boolean(
      geminiMatch && video.remoteTaskId && !video.remoteTaskId.startsWith('gemini-omni-'),
    );
    const absoluteUrl = toAbsoluteMediaUrl(video.videoUrl);
    setForm(previous => ({
      ...previous,
      mode: 'edit',
      provider: targetProvider.provider,
      model: targetModel,
      sourceVideoUrl: absoluteUrl,
      previousInteractionId: canReuseInteraction ? video.remoteTaskId : '',
      prompt: '',
    }));
    toast.success(canReuseInteraction ? '已无损关联上一轮 Gemini 视频，请输入编辑指令' : '已载入源视频，请输入编辑指令');
  };

  const extendCompletedVideo = (video: VideoGeneration) => {
    const geminiMatch = extendProviders.find(
      p => p.provider === video.provider && isGeminiVideoProvider(p, video.model),
    );
    const preferredGemini = extendProviders.find(p => isGeminiVideoProvider(p, p.models[0] || ''));
    const targetProvider = geminiMatch || preferredGemini || extendProviders[0];
    if (!targetProvider) {
      toast.error('当前未配置支持视频续写的渠道，可直接使用「尾帧续拍」');
      return;
    }
    const targetModel = geminiMatch && targetProvider.models.includes(video.model)
      ? video.model
      : targetProvider.models[0];
    const absoluteUrl = toAbsoluteMediaUrl(video.videoUrl);
    setForm(previous => ({
      ...previous,
      mode: 'extend',
      provider: targetProvider.provider,
      model: targetModel,
      sourceVideoUrl: absoluteUrl,
      previousInteractionId: '',
      duration: Math.max(3, Math.min(10, previous.duration || 5)),
      prompt: '',
    }));
    toast.success('已载入源视频进入续写模式，请输入下一镜衔接描述');
  };

  const continueFromLastFrame = async (video: VideoGeneration, frameDataUrl: string) => {
    setImageUploading('last-frame-continue', true);
    try {
      const hosted = await uploadVideoImage({ image: frameDataUrl, name: `last-frame-${video.id.slice(0, 8)}.jpg` });
      if (!requests.current.mounted) return;
      const tier = resolutionTierForSize(video.width, video.height);
      const ratio = aspectRatioForSize(video.width, video.height);
      const preset =
        VIDEO_SIZE_PRESETS[tier].find(s => s.ratio === ratio) || VIDEO_SIZE_PRESETS[tier][0];
      setForm(previous => ({
        ...previous,
        mode: 'image',
        sourceImageUrl: hosted.url,
        previousInteractionId: '',
        width: preset.width,
        height: preset.height,
        resolution: tier,
        aspectRatio: preset.ratio,
        prompt: previous.prompt || video.prompt || '',
      }));
      toast.success('已截取尾帧并填入图生视频首帧，可无缝续拍下一镜');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '尾帧上传失败');
    } finally {
      setImageUploading('last-frame-continue', false);
    }
  };

  const sendFrameToStudio = (
    video: VideoGeneration,
    frameDataUrl: string,
    target: 'workspace' | 'gemini-studio',
  ) => {
    const owner = useUserStore.getState().userId;
    if (!owner) {
      toast.error('请先登录后再跨工坊发送素材');
      return;
    }
    handOffAsset(owner, target, {
      imageDataUrl: frameDataUrl,
      prompt: video.prompt || '',
      width: mediaInfo?.width || video.width,
      height: mediaInfo?.height || video.height,
    });
    const path = target === 'workspace' ? '/workspace' : '/gemini-studio';
    if (navigation?.navigator) {
      navigation.navigator.push(path);
    } else if (typeof window !== 'undefined') {
      window.location.assign(path);
    }
    toast.success(target === 'workspace' ? '已将截帧送入 GPT 电商工坊' : '已将截帧送入 Gemini 创意工坊');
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
    const activeForm = effectiveForm;
    if (matchingUnknown || unknownSignature === JSON.stringify(activeForm)) {
      setSubmitWarning('这次提交的受理结果待核对，不会重新发送。请刷新任务记录或联系管理员。');
      return;
    }
    if (activeForm.mode !== 'image' && !activeForm.prompt.trim()) {
      toast.error(
        activeForm.mode === 'edit' ? '请输入视频编辑指令' : activeForm.mode === 'extend' ? '请输入视频续写提示词' : '请输入视频提示词',
      );
      return;
    }
    if (!activeForm.provider || !activeForm.model) {
      toast.error('管理员尚未启用可用的视频模型');
      return;
    }
    if (uploadingImages.size > 0) {
      toast.error('请等待素材上传完成');
      return;
    }
    if (activeForm.mode === 'image' && !activeForm.sourceImageUrl.trim()) {
      toast.error('请先上传首帧图片');
      return;
    }
    if ((activeForm.mode === 'edit' || activeForm.mode === 'extend') && !activeForm.sourceVideoUrl.trim() && !activeForm.previousInteractionId.trim()) {
      toast.error(activeForm.mode === 'extend' ? '请先上传或粘贴待续写的源视频' : '请先上传或粘贴待编辑的源视频');
      return;
    }
    const cleanedUrls = activeForm.keyframeUrls.map(url => url.trim()).filter(Boolean);
    if (activeForm.mode === 'first_last' && cleanedUrls.length !== 2) {
      toast.error('首尾帧模式需要上传首帧和尾帧两张图片');
      return;
    }
    if (activeForm.mode === 'reference' && cleanedUrls.length < 1) {
      toast.error('多图参考模式请至少上传一张参考图片');
      return;
    }
    if (activeForm.mode === 'keyframes' && cleanedUrls.length < 2) {
      toast.error('关键帧模式至少需要两张图片');
      return;
    }

    const signature = JSON.stringify(activeForm);
    if (requestKey.current?.signature !== signature) requestKey.current = { signature, key: crypto.randomUUID() };
    const effectiveBatch = activeForm.mode === 'edit' || activeForm.mode === 'extend' ? 1 : Math.max(1, Math.min(4, activeForm.batchCount));
    sending.current = true;
    setSubmitting(true);
    setSubmitWarning('');
    requests.current.change += 1;

    const supportsAudio = supportsAudioToggleForModel(selectedProvider, activeForm.model);
    const supportsCameraFixed = supportsCameraFixedForModel(selectedProvider, activeForm.model);
    const isGemini = isGeminiVideoProvider(selectedProvider, activeForm.model);
    const basePayload = {
      provider: activeForm.provider,
      model: activeForm.model,
      prompt: activeForm.prompt.trim(),
      negativePrompt: activeForm.mode === 'edit' ? undefined : activeForm.negativePrompt.trim() || undefined,
      mode: activeForm.mode,
      sourceImageUrl: activeForm.mode === 'image' ? activeForm.sourceImageUrl.trim() : undefined,
      sourceVideoUrl: activeForm.mode === 'edit' || activeForm.mode === 'extend' ? activeForm.sourceVideoUrl.trim() || undefined : undefined,
      previousInteractionId:
        isGemini && (activeForm.mode === 'edit' || activeForm.mode === 'extend') && activeForm.previousInteractionId.trim()
          ? activeForm.previousInteractionId.trim()
          : undefined,
      stripAudio: isGemini && activeForm.mode === 'edit' && activeForm.stripAudio ? true : undefined,
      keyframeUrls: ['first_last', 'reference', 'keyframes'].includes(activeForm.mode) ? cleanedUrls : undefined,
      width: activeForm.width,
      height: activeForm.height,
      duration: activeForm.mode === 'edit' ? undefined : activeForm.duration,
      aspectRatio: activeForm.mode === 'edit' || activeForm.mode === 'extend' ? undefined : activeForm.aspectRatio,
      resolution: activeForm.mode === 'edit' && !isGemini ? undefined : activeForm.resolution,
      generateAudio: supportsAudio && activeForm.mode !== 'edit' && activeForm.mode !== 'extend' ? activeForm.generateAudio : undefined,
      cameraFixed: supportsCameraFixed && activeForm.cameraFixed && activeForm.mode !== 'edit' && activeForm.mode !== 'extend' ? true : undefined,
      numFrames: activeForm.numFrames,
      frameRate: activeForm.frameRate,
      numInferenceSteps: activeForm.numInferenceSteps,
      seed: activeForm.seed === '' ? undefined : Number(activeForm.seed),
    };

    try {
      if (effectiveBatch === 1) {
        const video = await createVideoGeneration({
          requestKey: requestKey.current.key,
          ...basePayload,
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
          toast.success(
            form.mode === 'edit' ? '视频编辑任务已提交' : form.mode === 'extend' ? '视频续写任务已提交' : '视频任务已提交',
          );
        }
      } else {
        const baseKey = requestKey.current.key;
        const results = await Promise.allSettled(
          Array.from({ length: effectiveBatch }, (_item, idx) =>
            createVideoGeneration({
              ...basePayload,
              requestKey: `${baseKey}-${idx + 1}`,
              seed: basePayload.seed !== undefined ? basePayload.seed + idx : undefined,
            }),
          ),
        );
        if (!requests.current.mounted) return;
        const created = results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []));
        const failed = results.filter(r => r.status === 'rejected').length;
        if (created.length > 0) {
          requests.current.change += 1;
          const createdIds = new Set(created.map(v => v.id));
          setVideos(current => [...created, ...current.filter(item => !createdIds.has(item.id))]);
          setSelectedId(created[0].id);
          requestKey.current = null;
          toast.success(
            failed > 0
              ? `已并发提交 ${created.length} 条视频任务（${failed} 条提交失败）`
              : `已并发提交 ${created.length} 条视频任务`,
          );
        } else {
          const firstRejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
          throw firstRejected?.reason || new Error('批量视频任务提交失败');
        }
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
    Boolean(providersError) ||
    matchingUnknown ||
    unknownSignature === JSON.stringify(effectiveForm);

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
        form={effectiveForm}
        modes={modes}
        availableProviders={availableProviders}
        totalProviderCount={providers.length}
        providersLoading={providersLoading}
        providersError={providersError}
        selectedProvider={selectedProvider}
        hasAssetSource={Boolean(inherited?.assetSource)}
        submitting={submitting}
        loading={loading}
        uploadingCount={uploadingImages.size}
        submitWarning={submitWarning}
        matchingUnknown={matchingUnknown}
        submitDisabled={submitDisabled}
        onRetryProviders={() => void reloadProviders()}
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
        onApplyQuickScene={applyQuickScene}
        onSetImageUploading={setImageUploading}
        onSubmit={() => void submit()}
      />

      <VideoStageAndHistory
        loading={loading}
        videos={videos}
        selectedVideo={selectedVideo}
        mediaInfo={mediaInfo}
        canEditVideo={editProviders.length > 0}
        canExtendVideo={extendProviders.length > 0}
        deletingId={deletingId}
        onSelectVideo={setSelectedId}
        onLoadedMetadata={setMediaInfo}
        onReuseVideo={reuseVideo}
        onEditVideo={editCompletedVideo}
        onExtendVideo={extendCompletedVideo}
        onContinueFromLastFrame={continueFromLastFrame}
        onSendFrameToStudio={sendFrameToStudio}
        onDeleteVideo={video => void handleDeleteVideo(video)}
      />
    </div>
  );
}
