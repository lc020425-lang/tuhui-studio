import { ImageOutputControls } from '../components/workspace/ImageOutputControls';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, UNSAFE_NavigationContext, useInRouterContext } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import {
  ArrowUp,
  BookOpen,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  CloudUpload,
  Columns2,
  Download,
  Gem,
  ImagePlus,
  Layers,
  LoaderCircle,
  Package,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  WandSparkles,
  X,
} from 'lucide-react';
import { BatchSelectionBar, ResultCard } from '../components/workspace/ResultCard';
import { ParamSelect } from '../components/workspace/ParamSelect';
import { ImageLightbox } from '../components/common/ImageLightbox';
import { RestoreReferences } from '../features/studio/RestoreReferences';
import { useWorkspaceResults } from '../features/studio/useWorkspaceResults';
import toast from 'react-hot-toast';
import { useGenerateStore, useUserStore, type GenerateResult } from '../store';
import { requestCompletionNotices } from '../services/completionNotice';
import {
  imageOutputChoices,
  imageQualityOptions,
  isOpenAIImageModel,
  getGenerateStatus,
  keepGeneratedImage,
  keepGeneratedImages,
  getImageModelProviders,
  getAgentSkills,
  providerModelLabel,
  getPublicSiteConfig,
  getCurrentUser,
  IMAGE_ASPECT_RATIOS,
  isCustomImageAspectRatio,
  getPromptOptions,
  generateTextPrompt,
  understandProductRequest,
  type AgentSkillSummary,
  type ImageAspectRatio,
  type GeneratePayload,
  type ProductUnderstandingResult,
  type PublicProvider,
} from '../api';
import { stageWorkspaceReferences, submitWorkspaceBatch } from '../features/studio/workspaceBatch';
import { PromptLibraryDialog } from '../components/workspace/PromptLibraryDialog';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { Dialog } from '../components/common/Dialog';
import { AppleHelloOverlay } from '../components/auth/AppleHelloOverlay';
import { useTaskLocation } from '../hooks/useTaskLocation';
import { downloadWorkspaceSelection } from '../hooks/useWorkspaceBatchActions';
import {
  GPT_ECOMMERCE_PRESETS,
  formatGptPresetBadge,
  partitionWorkspaceProviders,
  resolveGptPresetAspectRatio,
  resolveGptPresetQuality,
  type GptEcommercePreset,
} from '../components/workspace/gptPresets';
import { handOffAsset, takeAssetDraft } from '../services/assetHandoff';
import { subscribeTrayInject } from '../services/assetTray';
import {
  OpticalBackdropSwitch,
  useOpticalBackdrop,
  type OpticalBackdropMode,
} from '../components/common/OpticalBackdropSwitch';
import { CatalogStatusAlert, formatCatalogError } from '../components/common/CatalogStatusAlert';
import { toReferenceDataUrl } from '../services/referenceImages';
import '../styles/gemini-studio.css';
import '../styles/gpt-studio.css';

const MAX_IMG2IMG_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REFERENCE_IMAGES = 16;
const GPT_MAX_REFERENCE_IMAGES = 10;
const ACCEPTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
const QUALITY_LABELS: Record<string, string> = {
  auto: '自动画质',
  low: '低画质',
  medium: '中画质',
  high: '高画质',
  xhigh: '超高画质',
  max: '最高画质',
  standard: '标准画质',
  hd: '高清画质',
};

type Provider = PublicProvider;

function supportsImg2Img(provider: Provider, model: string): boolean {
  return provider.capabilities?.[model]?.imageToImage === true;
}

function isAcceptedImageFile(file: File): boolean {
  return ACCEPTED_IMAGE_TYPES.has(file.type);
}

function getClipboardImageFile(data: DataTransfer | null): File | null {
  if (!data) return null;
  const files = data.files ? Array.from(data.files) : [];
  const fromFiles = files.find(isAcceptedImageFile);
  if (fromFiles) return fromFiles;
  const items = data.items ? Array.from(data.items) : [];
  for (const item of items) {
    if (item.kind !== 'file' && !item.type.startsWith('image/')) continue;
    const file = item.getAsFile();
    if (file && isAcceptedImageFile(file)) return file;
  }
  return null;
}

function getClipboardText(data: DataTransfer | null): string {
  try {
    return data?.getData('text/plain')?.trim() || '';
  } catch {
    return '';
  }
}

async function readImageFile(file: File): Promise<string> {
  if (!isAcceptedImageFile(file)) {
    throw new Error('请选择 PNG、JPG、WebP 或 GIF 图片');
  }
  if (file.size > MAX_IMG2IMG_IMAGE_BYTES) {
    if (file.type === 'image/gif') {
      throw new Error('GIF 图片不能超过 10 MiB');
    }
    return toReferenceDataUrl(file);
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = event => {
      const result = event.target?.result;
      if (typeof result === 'string') resolve(result);
      else reject(new Error('图片读取失败'));
    };
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

function formatBatchTime(iso: string): string {
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    return date.toDateString() === now.toDateString()
      ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
  } catch {
    return '';
  }
}

/** Same rule as the server's applySkillsToPrompt: the skill's compact constraint goes last, within 32000 chars. */
function applySkillToPrompt(prompt: string, skill: Pick<AgentSkillSummary, 'promptSuffix'>): string {
  const suffix = skill.promptSuffix.trim();
  if (!suffix) return prompt;
  const tail = `

${suffix}`;
  return `${prompt.slice(0, Math.max(0, 32000 - tail.length)).trimEnd()}${tail}`;
}

export interface ProductImagePageProps {
  onDismissDrawer?: () => void;
  leftOpen?: boolean;
  rightOpen?: boolean;
  backdrop?: OpticalBackdropMode;
  onBackdropChange?: (next: OpticalBackdropMode) => void;
}

export function ProductImagePage({
  onDismissDrawer,
  leftOpen = true,
  rightOpen = true,
  backdrop: externalBackdrop,
  onBackdropChange,
}: ProductImagePageProps = {}) {
  useTaskLocation();
  const userId = useUserStore(state => state.userId);
  const {
    tasks,
    activeTaskId,
    params,
    mode,
    isGenerating,
    results,
    setParams,
    setMode,
    updateTaskResult,
    deleteTask,
    switchTask,
  } = useGenerateStore();

  const [providers, setProviders] = useState<Provider[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState('');
  const [welcomeDismissedKey, setWelcomeDismissedKey] = useState('');
  const [keepingIds, setKeepingIds] = useState<Set<string>>(new Set());
  const [selectedResultIds, setSelectedResultIds] = useState<Set<string>>(new Set());
  const [compareResultIds, setCompareResultIds] = useState<Set<string>>(new Set());
  const [pairCompareOpen, setPairCompareOpen] = useState(false);
  const [previewResult, setPreviewResult] = useState<GenerateResult | null>(null);
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
  const [pendingReads, setPendingReads] = useState(0);
  const [staging, setStaging] = useState<'save' | 'submit' | null>(null);
  const [foldedTaskId, setFoldedTaskId] = useState<string | null>(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [workspaceSkills, setWorkspaceSkills] = useState<AgentSkillSummary[]>([]);
  const [skillId, setSkillId] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  // AI 需求识别：管理员全局开启且多模态通道可用时才展示
  const [understandingAvailable, setUnderstandingAvailable] = useState(false);
  const [understandingOn, setUnderstandingOn] = useState(false);

  const quota = useUserStore(state => state.quota);
  const username = useUserStore(state => state.username);
  const welcomeStorageKey = userId ? `ai-draw-hello-seen:${username || userId}` : '';
  const welcomeVisible = useMemo(() => {
    if (!welcomeStorageKey || welcomeDismissedKey === welcomeStorageKey) return false;
    try {
      return sessionStorage.getItem(welcomeStorageKey) !== '1';
    } catch {
      return false;
    }
  }, [welcomeDismissedKey, welcomeStorageKey]);
  const dismissWelcome = useCallback(() => {
    if (welcomeStorageKey) {
      try {
        sessionStorage.setItem(welcomeStorageKey, '1');
      } catch {
        /* ignore storage errors */
      }
      setWelcomeDismissedKey(welcomeStorageKey);
    }
  }, [welcomeStorageKey]);

  const references = params.sourceImages?.length ? params.sourceImages : params.sourceImage ? [params.sourceImage] : [];
  const understandingKey = useMemo(
    () => ({ userId, activeTaskId, prompt: params.prompt, image: params.sourceImage, images: params.sourceImages }),
    [activeTaskId, params.prompt, params.sourceImage, params.sourceImages, userId],
  );
  const [understandingState, setUnderstandingState] = useState<{ key: typeof understandingKey; data?: ProductUnderstandingResult } | null>(null);
  const understandingLoading = understandingState?.key === understandingKey && !understandingState.data;
  const understanding = understandingState?.key === understandingKey ? understandingState.data : null;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);
  const dragCounterRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    void getPromptOptions()
      .then(options => {
        if (cancelled) return;
        const state = options.productUnderstanding;
        setUnderstandingAvailable(Boolean(state?.enabled && state?.available));
      })
      .catch(() => {
        if (!cancelled) setUnderstandingAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const resizePromptField = useCallback(() => {
    const field = promptTextareaRef.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${Math.max(96, Math.min(field.scrollHeight, 240))}px`;
  }, []);

  useEffect(() => {
    resizePromptField();
  }, [params.prompt, resizePromptField]);

  const inRouter = useInRouterContext();
  const navigation = useContext(UNSAFE_NavigationContext);
  const [polishingPrompt, setPolishingPrompt] = useState(false);
  const [batchHandoffBusy, setBatchHandoffBusy] = useState(false);
  const [internalBackdrop, setInternalBackdrop] = useOpticalBackdrop();
  const backdrop = externalBackdrop ?? internalBackdrop;
  const setBackdrop = onBackdropChange ?? setInternalBackdrop;
  const activeTask = tasks.find(t => t.id === activeTaskId) || tasks[0];
  const needsReferences = Boolean(activeTask?.missingReferenceCount && !references.length);
  const recoverableIds = needsReferences && params.stagedReferenceIds?.length === activeTask?.missingReferenceCount
    ? params.stagedReferenceIds : undefined;
  const orderedTasks = useMemo(() => [...tasks].reverse(), [tasks]);

  useEffect(() => {
    if (!userId) return;
    const draft = takeAssetDraft(userId, 'workspace');
    if (!draft) return;
    queueMicrotask(() => {
      const store = useGenerateStore.getState();
      if (store.results.length > 0 || store.isGenerating) store.createTask('接力精修');
      const incomingImages = (draft.imageDataUrls?.length ? draft.imageDataUrls : [draft.imageDataUrl])
        .filter(Boolean)
        .slice(0, MAX_REFERENCE_IMAGES);
      store.setParams({
        sourceImages: incomingImages,
        sourceImage: incomingImages.length === 1 ? incomingImages[0] : undefined,
        ...(draft.prompt?.trim() ? { prompt: draft.prompt.trim() } : {}),
      });
      if (incomingImages.length) store.setMode('img2img');
      toast.success(
        incomingImages.length > 1
          ? `已接收 ${incomingImages.length} 张参考图，可直接多图融合精修`
          : '已接收参考图，可直接套用 GPT 透明底或高保真精修',
      );
    });
  }, [userId]);

  const polishPrompt = async () => {
    const raw = params.prompt.trim();
    if (!raw) {
      toast.error('请先输入简短的商品或画面想法，再点 AI 润色');
      return;
    }
    if (polishingPrompt || isGenerating) return;
    setPolishingPrompt(true);
    try {
      const generated = await generateTextPrompt({ product: raw });
      if (generated.prompt?.trim()) {
        setParams({ prompt: generated.prompt.trim() });
        requestAnimationFrame(resizePromptField);
        toast.success('AI 已扩写商业级生图提示词');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'AI 提示词润色失败，请稍后重试');
    } finally {
      setPolishingPrompt(false);
    }
  };

  const fetchModels = useCallback(async (isInitial = false) => {
    setModelsLoading(true);
    setModelsError('');
    try {
      const [data, siteConfig] = await Promise.all([
        getImageModelProviders(),
        isInitial ? getPublicSiteConfig().catch(() => ({} as Record<string, string>)) : Promise.resolve({} as Record<string, string>),
      ]);
      setProviders(data);
      const currentProvider = useGenerateStore.getState().params.provider;
      if (!currentProvider) {
        const { workspaceProviders } = partitionWorkspaceProviders(data);
        const configured = workspaceProviders.find(p => p.provider === siteConfig.default_provider && p.models.includes(siteConfig.default_model));
        const fb = configured || workspaceProviders[0];
        if (fb) {
          useGenerateStore.getState().setParams({
            provider: fb.provider,
            model: configured ? siteConfig.default_model : fb.models[0] || '',
          });
        }
      }
    } catch (error) {
      setModelsError(formatCatalogError(error, '图片模型目录加载失败'));
    } finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    Promise.all([getImageModelProviders(), getPublicSiteConfig().catch(() => ({} as Record<string, string>))])
      .then(([data, siteConfig]) => {
        if (disposed) return;
        setProviders(data);
        setModelsError('');
        if (useGenerateStore.getState().params.provider) return;
        const { workspaceProviders } = partitionWorkspaceProviders(data);
        const configured = workspaceProviders.find(p => p.provider === siteConfig.default_provider && p.models.includes(siteConfig.default_model));
        const fb = configured || workspaceProviders[0];
        if (fb) {
          useGenerateStore.getState().setParams({
            provider: fb.provider,
            model: configured ? siteConfig.default_model : fb.models[0] || '',
          });
        }
      })
      .catch(error => {
        if (!disposed) setModelsError(formatCatalogError(error, '图片模型目录加载失败'));
      })
      .finally(() => {
        if (!disposed) setModelsLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    const onCatalog = () => {
      void fetchModels(false);
    };
    return subscribeProviderCatalogUpdates(onCatalog);
  }, [fetchModels]);

  // Skills enabled for GPT 电商工坊 append their compact constraint to every prompt of the task.
  useEffect(() => {
    let disposed = false;
    getAgentSkills('workspace')
      .then(items => {
        if (!disposed) setWorkspaceSkills(items);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, []);

  const { workspaceProviders, hasGeminiProviders } = useMemo(
    () => partitionWorkspaceProviders(providers),
    [providers],
  );

  const visibleProviders = useMemo(
    () =>
      workspaceProviders
        .map(p => ({
          ...p,
          models: p.models.filter(m => (mode === 'img2img' ? supportsImg2Img(p, m) : p.capabilities?.[m]?.textToImage !== false)),
        }))
        .filter(p => p.models.length > 0),
    [mode, workspaceProviders],
  );

  const selectedProvider = visibleProviders.find(p => p.provider === params.provider);
  const aspectRatios = useMemo(
    () => selectedProvider?.aspectRatios?.[params.model] || IMAGE_ASPECT_RATIOS,
    [params.model, selectedProvider],
  );
  const supportsCustomRatio = aspectRatios.length > 1;
  const requestedRatio = params.aspectRatio || (params.width > params.height ? '16:9' : params.height > params.width ? '9:16' : '1:1');
  const aspectRatio = aspectRatios.includes(requestedRatio) ? requestedRatio : aspectRatios[0];
  const isCustomRatio = supportsCustomRatio && params.customAspectRatio !== undefined;
  const [customRatioWidth, customRatioHeight] = (params.customAspectRatio ?? '1:1').split(':');
  const customRatioError =
    isCustomRatio && !isCustomImageAspectRatio(params.customAspectRatio)
      ? '请输入 1–1000 的正整数，比例范围为 1:3 至 3:1'
      : '';
  const modelAvailable = Boolean(selectedProvider?.models.includes(params.model) && aspectRatio && !modelsError);
  const img2imgAvailable = useMemo(
    () => workspaceProviders.some(p => p.models.some(m => supportsImg2Img(p, m))),
    [workspaceProviders],
  );
  const selectedIsGpt = isOpenAIImageModel(params.model);
  const maxBatchCount = selectedProvider?.maxBatchCount ?? (selectedIsGpt ? 4 : 8);
  const maxReferenceImages = selectedProvider?.maxReferenceImages ?? (selectedIsGpt ? GPT_MAX_REFERENCE_IMAGES : MAX_REFERENCE_IMAGES);
  const tooManyReferences = references.length > maxReferenceImages;
  const batchCountOptions = useMemo(
    () => Array.from({ length: maxBatchCount }, (_, idx) => idx + 1),
    [maxBatchCount],
  );
  const availableQualities = useMemo(
    () => imageQualityOptions(selectedProvider, params.model),
    [params.model, selectedProvider],
  );

  useEffect(() => {
    if (!selectedProvider?.models.includes(params.model)) return;
    if (params.count > maxBatchCount) {
      setParams({ count: maxBatchCount });
    }
  }, [maxBatchCount, params.count, params.model, selectedProvider, setParams]);

  const applyGptPreset = useCallback(
    (preset: GptEcommercePreset, replacePrompt = false) => {
      const resolvedQuality = resolveGptPresetQuality(preset, availableQualities);
      const resolvedRatio = resolveGptPresetAspectRatio(preset, aspectRatios);
      const formatPatch = preset.outputFormat
        ? { outputFormat: preset.outputFormat, ...(preset.outputFormat === 'png' ? { outputCompression: undefined } : {}) }
        : preset.outputBackground === 'transparent' && params.outputFormat === 'jpeg'
          ? { outputFormat: 'png' as const, outputCompression: undefined }
          : {};
      setParams({
        ...(replacePrompt || !params.prompt.trim() ? { prompt: preset.starterPrompt } : {}),
        ...(resolvedRatio ? { aspectRatio: resolvedRatio, customAspectRatio: undefined } : {}),
        ...(resolvedQuality ? { outputQuality: resolvedQuality } : {}),
        ...formatPatch,
        outputBackground: preset.outputBackground,
        outputInputFidelity: preset.outputInputFidelity,
        outputModeration: preset.outputModeration,
      });
      requestAnimationFrame(resizePromptField);
      toast.success(`已套用「${preset.title}」场景参数`);
    },
    [aspectRatios, availableQualities, params.outputFormat, params.prompt, resizePromptField, setParams],
  );

  useEffect(() => {
    const prov = visibleProviders.find(p => p.provider === params.provider);
    const ok = !!prov?.models.includes(params.model);
    if ((!prov || !ok) && visibleProviders.length > 0) {
      const f = visibleProviders[0];
      const nextModel = f.models[0] || '';
      const nextRatios = f.aspectRatios?.[nextModel] || IMAGE_ASPECT_RATIOS;
      const nextRatio = nextRatios.includes(requestedRatio) ? requestedRatio : nextRatios[0];
      setParams({ provider: f.provider, model: nextModel, customAspectRatio: undefined, aspectRatio: nextRatio });
    }
  }, [params.provider, params.model, requestedRatio, visibleProviders, setParams]);

  useEffect(() => {
    if (!selectedProvider?.models.includes(params.model)) return;
    if (params.customAspectRatio !== undefined && aspectRatios.length <= 1) {
      setParams({ customAspectRatio: undefined, aspectRatio: aspectRatios[0] });
      return;
    }
    if (params.customAspectRatio === undefined && params.aspectRatio && !aspectRatios.includes(params.aspectRatio)) {
      setParams({ aspectRatio: aspectRatios[0] });
    }
  }, [aspectRatios, params.aspectRatio, params.customAspectRatio, params.model, selectedProvider, setParams]);

  const applySourceImages = useCallback(
    (images: string[], stagedReferenceIds?: string[]) => {
      const next = images.filter(Boolean);
      setFoldedTaskId(null);
      setParams({
        sourceImages: next.length ? next : undefined,
        stagedReferenceIds,
        sourceImage: next.length === 1 ? next[0] : undefined,
      });
      setMode(next.length ? 'img2img' : 'txt2img');
      if (next.length && !img2imgAvailable) toast.error('当前没有支持图生图的模型');
    },
    [img2imgAvailable, setMode, setParams],
  );

  const appendSourceImages = useCallback((images: string[]) => {
    const current = useGenerateStore.getState();
    if (useUserStore.getState().userId !== userId || current.activeTaskId !== activeTaskId) return;
    const { sourceImages, sourceImage } = current.params;
    const existing = sourceImages?.length ? sourceImages : sourceImage ? [sourceImage] : [];
    const room = Math.max(0, maxReferenceImages - existing.length);
    if (images.length > room) toast.error('当前模型最多支持 ' + maxReferenceImages + ' 张参考图，已跳过超出部分');
    if (room && images.length) applySourceImages([...existing, ...images.slice(0, room)]);
  }, [userId, activeTaskId, maxReferenceImages, applySourceImages]);

  const applyImageFile = useCallback(async (file: File) => {
    try {
      return await readImageFile(file);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '图片读取失败');
      return null;
    }
  }, []);

  const addImageFiles = useCallback(
    async (files: File[]) => {
      const cur = params.sourceImages?.length ? params.sourceImages : params.sourceImage ? [params.sourceImage] : [];
      const room = maxReferenceImages - cur.length;
      if (room <= 0) {
        toast.error(`最多添加 ${maxReferenceImages} 张`);
        return;
      }
      if (files.length > room) toast.error('最多再添加 ' + room + ' 张，已跳过超出部分');
      setPendingReads(count => count + 1);
      try {
        const loaded = await Promise.all(files.slice(0, room).map(applyImageFile));
        const ok = loaded.filter((x): x is string => !!x);
        if (ok.length) appendSourceImages(ok);
      } finally {
        setPendingReads(count => count - 1);
      }
    },
    [applyImageFile, appendSourceImages, maxReferenceImages, params.sourceImage, params.sourceImages],
  );

  useEffect(
    () =>
      subscribeTrayInject(injected => {
        const imgs = injected.filter(item => item.kind === 'image');
        if (!imgs.length) return;
        setPendingReads(count => count + 1);
        void Promise.all(imgs.map(item => toReferenceDataUrl(item.url)))
          .then(appendSourceImages)
          .catch(() => toast.error('托盘参考图读取失败'))
          .finally(() => setPendingReads(count => count - 1));
      }),
    [appendSourceImages],
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLElement>) => {
      const f = getClipboardImageFile(e.clipboardData);
      if (!f) return;
      const t = getClipboardText(e.clipboardData);
      const looksUrl = /^https?:\/\//i.test(t) || t.startsWith('data:image/');
      if (!t || looksUrl) e.preventDefault();
      void addImageFiles([f]);
    },
    [addImageFiles],
  );

  const pasteImageFromClipboard = useCallback(async () => {
    if (!navigator.clipboard?.read) {
      toast.error('当前浏览器不支持读取剪贴板');
      return;
    }
    setPendingReads(count => count + 1);
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const ty = it.types.find(x => x.startsWith('image/'));
        if (!ty) continue;
        const blob = await it.getType(ty);
        const ext = ty.split('/')[1] || 'png';
        await addImageFiles([new File([blob], `clip.${ext}`, { type: ty })]);
        return;
      }
      toast.error('剪贴板中没有图片');
    } catch {
      toast.error('无法读取剪贴板');
    } finally {
      setPendingReads(count => count - 1);
    }
  }, [addImageFiles]);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current += 1;
    if (Array.from(e.dataTransfer.types || []).includes('Files')) setDraggingFile(true);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) setDraggingFile(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setDraggingFile(false);
    const files = Array.from(e.dataTransfer.files || []).filter(isAcceptedImageFile);
    if (files.length) void addImageFiles(files);
  };

  // Results seen pending in this page session; only these report a submit-to-visible time,
  // so reopening the page later never records hours of waiting that nobody did.
  const reportView = useWorkspaceResults(userId);

  const submittingRef = useRef(false);
  // Invalidate only recognition on edits. A new draft must not inherit a spinner or
  // unlock an unrelated paid submission still in progress.
  const recognitionToken = useRef<symbol | null>(null);
  useEffect(() => () => { recognitionToken.current = null; }, [understandingKey]);

  const recognize = async () => {
    if (pendingReads || tooManyReferences || submittingRef.current || recognitionToken.current || !understandingOn || !understandingAvailable) return;
    if (!references[0]) {
      toast.error('AI 需求识别需要先上传商品图');
      return;
    }
    if (!params.prompt.trim()) {
      toast.error('请先填写商品卖点与画面要求');
      return;
    }
    const version = Symbol();
    recognitionToken.current = version;
    setUnderstandingState({ key: understandingKey });
    try {
      // Recognition accepts a still image up to 5 MiB. Only downsample its preview.
      const first = references[0];
      const productImage = first.length > 5 * 1024 * 1024 * 4 / 3 || first.startsWith('data:image/gif;')
        ? await toReferenceDataUrl(first, { maxEdge: 1024, normalizeOrientation: true })
        : first;
      if (version !== recognitionToken.current || useUserStore.getState().userId !== userId) return;
      const result = await understandProductRequest({ productImage, requirement: params.prompt.trim() });
      if (version === recognitionToken.current) setUnderstandingState({ key: understandingKey, data: result });
    } catch {
      if (version === recognitionToken.current) {
        setUnderstandingState(null);
        toast.error('需求识别失败，可重试或关闭识别后生成');
      }
    } finally {
      if (version === recognitionToken.current) recognitionToken.current = null;
    }
  };

  const stageCurrentReferences = async (action: 'save' | 'submit') => {
    const isCurrent = () => {
      const current = useGenerateStore.getState();
      if (useUserStore.getState().userId !== userId || current.activeTaskId !== activeTaskId) return false;
      // A draft save can finish while its owner keeps typing. A paid request must
      // also match the exact settings and prompt that were submitted.
      return action === 'save'
        ? current.params.sourceImage === params.sourceImage && current.params.sourceImages === params.sourceImages
        : current.params === params && current.mode === mode;
    };
    setStaging(action);
    try {
      const ids = await stageWorkspaceReferences(references, isCurrent);
      if (!isCurrent()) return;
      if (action === 'save') {
        setParams({ stagedReferenceIds: ids });
        toast.success('参考图已暂存 24 小时，可在本机刷新后恢复');
      }
      return ids;
    } catch (error) {
      if (useUserStore.getState().userId === userId && useGenerateStore.getState().activeTaskId === activeTaskId) {
        toast.error(error instanceof Error ? error.message : '参考图上传失败');
      }
    } finally {
      setStaging(null);
    }
  };

  const saveDraftReferences = async () => {
    if (!userId || !references.length || pendingReads || submittingRef.current || isGenerating) return;
    submittingRef.current = true;
    try {
      await stageCurrentReferences('save');
    } finally {
      submittingRef.current = false;
    }
  };

  const handleGenerate = async () => {
    if (pendingReads || needsReferences || tooManyReferences) return;
    if (submittingRef.current || recognitionToken.current || useGenerateStore.getState().isGenerating) return;
    if (understandingOn && understandingAvailable && !understanding) {
      await recognize();
      return;
    }
    submittingRef.current = true;
    requestCompletionNotices();
    try {
      if (understanding) {
        await submitGeneration({
          prompt: understanding.prompt,
          negativePrompt: understanding.negativePrompt,
        });
      } else {
        await submitGeneration();
      }
    } finally {
      submittingRef.current = false;
    }
  };

  const submitGeneration = async (override?: { prompt: string; negativePrompt?: string }) => {
    const effectivePrompt = (override?.prompt ?? params.prompt).trim();
    if (!effectivePrompt) {
      toast.error('请输入提示词');
      return;
    }
    if (!modelAvailable) {
      toast.error('请先选择可用模型，或联系管理员配置');
      return;
    }
    if (customRatioError) {
      toast.error(customRatioError);
      return;
    }
    if (mode === 'img2img' && !references.length) {
      toast.error('图生图请先上传参考图');
      return;
    }

    const taskParams = {
      ...params,
      count: Math.min(Math.max(1, params.count || 1), maxBatchCount),
      creationMode: 'free' as const,
      productName: '',
      prompt: effectivePrompt,
      negPrompt: override?.negativePrompt ?? params.negPrompt,
    };
    const productPrompt = taskParams.prompt.trim();
    if (productPrompt.length > 32000) {
      toast.error('商品信息与画面要求超过 32000 字，请精简后再生成');
      return;
    }
    const taskMode = mode;
    const skill = workspaceSkills.find(item => item.id === skillId);
    if (skill?.requiresReference && taskMode !== 'img2img') {
      toast.error(`Skill「${skill.name}」需要先上传参考图`);
      return;
    }
    let referenceIds: string[] = [];
    if (taskMode === 'img2img') {
      const ids = await stageCurrentReferences('submit');
      if (!ids) return;
      referenceIds = ids;
    }
    const payload: GeneratePayload = {
      prompt: productPrompt,
      negPrompt: taskParams.negPrompt,
      provider: taskParams.provider,
      model: taskParams.model,
      ...imageOutputChoices(selectedProvider, taskParams.model, taskParams),
      ...(taskParams.keepMaster && taskParams.outputFormat !== 'gif' ? { keepMaster: true } : {}),
      ...(isCustomRatio ? { customAspectRatio: taskParams.customAspectRatio } : { aspectRatio }),
      ...(referenceIds.length ? { referenceIds } : {}),
    };

    if (useUserStore.getState().userId !== userId || useGenerateStore.getState().activeTaskId !== activeTaskId) return;
    setSelectedResultIds(new Set());
    setCompareResultIds(new Set());
    setPairCompareOpen(false);
    setUnderstandingState(null);
    await submitWorkspaceBatch({
      userId,
      activeId: activeTaskId,
      params: taskParams,
      mode: taskMode,
      payload: { ...payload, prompt: skill ? applySkillToPrompt(productPrompt, skill) : productPrompt },
      label: productPrompt.slice(0, 32),
      prompt: productPrompt,
    });
  };

  const completedResults = results.filter(r => r.status === 'completed' && r.imageUrl);
  const completedIds = completedResults.map(r => r.id);
  const selectedCompletedResults = completedResults.filter(r => selectedResultIds.has(r.id));
  const allSel = completedIds.length > 0 && completedIds.every(id => selectedResultIds.has(id));

  const toggleSel = (id: string) =>
    setSelectedResultIds(cur => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const toggleAll = () => setSelectedResultIds(allSel ? new Set() : new Set(completedIds));
  const toggleCompare = (id: string) =>
    setCompareResultIds(cur => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const dlOne = (r: GenerateResult, i: number) => {
    const extension = r.imageUrl.match(/\.(png|jpe?g|webp|gif|svg)(?:[?#]|$)/i)?.[1] || 'png';
    const a = document.createElement('a');
    a.href = r.imageUrl;
    a.download = `ai-${i + 1}-${r.id}.${extension}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  const dlBatch = () => {
    void downloadWorkspaceSelection(completedResults, selectedResultIds);
  };

  const handoffSelectedBatch = async (target: 'gemini-studio' | 'video') => {
    if (!userId || !inRouter || batchHandoffBusy) return;
    const chosen = completedResults.filter(r => selectedResultIds.has(r.id)).slice(0, 14);
    if (!chosen.length) {
      toast.error('请先勾选至少 1 张已完成图片');
      return;
    }
    setBatchHandoffBusy(true);
    try {
      const dataUrls = await Promise.all(chosen.map(item => toReferenceDataUrl(item.imageUrl)));
      const promptText = chosen[0].scenePrompt || params.prompt;
      const videoMode = dataUrls.length === 1 ? 'image' : dataUrls.length === 2 ? 'first_last' : 'reference';
      handOffAsset(userId, target, {
        imageDataUrl: dataUrls[0],
        imageDataUrls: dataUrls,
        ...(target === 'video' ? { videoMode } : {}),
        prompt: promptText,
        model: params.model,
      });
      navigation?.navigator.push(target === 'video' ? '/video' : '/gemini-studio', {
        assetSource: { prompt: promptText, model: params.model },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '图片准备失败，请重试');
    } finally {
      setBatchHandoffBusy(false);
    }
  };

  const applyKeepState = (id: string, kept: boolean) => {
    updateTaskResult(activeTaskId, id, { kept });
    setPreviewResult(current => (current?.id === id ? { ...current, kept } : current));
  };

  const keepOne = async (result: GenerateResult) => {
    if (result.status !== 'completed' || result.id.startsWith('pending-')) return;
    setKeepingIds(current => new Set(current).add(result.id));
    try {
      const saved = await keepGeneratedImage(result.id, !result.kept);
      applyKeepState(result.id, saved.kept);
      toast.success(saved.kept ? '作品已保存' : '已取消保存');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setKeepingIds(current => {
        const next = new Set(current);
        next.delete(result.id);
        return next;
      });
    }
  };

  const keepBatch = async () => {
    const sel = completedResults.filter(r => selectedResultIds.has(r.id) && !r.id.startsWith('pending-'));
    if (!sel.length) {
      toast.error('请先选择');
      return;
    }
    const ids = sel.map(r => r.id);
    setKeepingIds(current => {
      const next = new Set(current);
      ids.forEach(id => next.add(id));
      return next;
    });
    try {
      const { items } = await keepGeneratedImages(ids, true);
      items.forEach(item => applyKeepState(item.id, item.kept));
      toast.success(`已保存 ${items.filter(item => item.kept).length} 张作品`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '批量保存失败');
    } finally {
      setKeepingIds(current => {
        const next = new Set(current);
        ids.forEach(id => next.delete(id));
        return next;
      });
    }
  };

  const finished = results.filter(r => r.status !== 'pending').length;
  const failed = results.filter(r => r.status === 'failed').length;

  const refreshQuota = useCallback(async () => {
    const token = useUserStore.getState().token;
    if (!token) return;
    try {
      useUserStore.getState().applyProfile(token, await getCurrentUser());
    } catch {
      /* keep the last known quota */
    }
  }, []);
  useEffect(() => {
    if (finished) void refreshQuota();
  }, [finished, refreshQuota]);

  const refreshResults = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const owner = useUserStore.getState().userId;
    try {
      const targets = results.filter(item => !item.id.startsWith('pending-'));
      const settled = await Promise.allSettled(
        targets.map(async item => {
          const current = await getGenerateStatus(item.id);
          if (useUserStore.getState().userId !== owner) return;
          if (current.status === 'completed' || current.status === 'failed') {
            updateTaskResult(activeTaskId, item.id, {
              status: current.status,
              imageUrl: current.imageUrl || item.imageUrl,
              thumbnailUrl: current.thumbnailUrl || item.thumbnailUrl,
              masterAvailable: current.masterAvailable === true,
              error: (current.publicError || current.error) || undefined,
              failureCode: current.failureCode ?? null,
              retryable: current.retryable,
              ...(typeof current.width === 'number' ? { width: current.width } : {}),
              ...(typeof current.height === 'number' ? { height: current.height } : {}),
              ...(typeof current.requestedWidth === 'number' ? { requestedWidth: current.requestedWidth } : {}),
              ...(typeof current.requestedHeight === 'number' ? { requestedHeight: current.requestedHeight } : {}),
              ...(typeof current.originalWidth === 'number' ? { originalWidth: current.originalWidth } : {}),
              ...(typeof current.originalHeight === 'number' ? { originalHeight: current.originalHeight } : {}),
              ...(current.upscaled !== undefined ? { upscaled: current.upscaled } : {}),
              ...(current.cropped !== undefined ? { cropped: current.cropped } : {}),
              ...(current.padded !== undefined ? { padded: current.padded } : {}),
            });
          }
        }),
      );
      await refreshQuota();
      const failedCount = settled.filter(item => item.status === 'rejected').length;
      if (targets.length > 0 && failedCount === targets.length) {
        toast.error('批次刷新失败，请稍后重试');
      } else if (failedCount > 0) {
        toast(`部分结果刷新失败（${failedCount}/${targets.length}），其余已更新`);
      }
    } catch {
      toast.error('批次刷新失败，请稍后重试');
    } finally {
      setRefreshing(false);
    }
  };

  const clearTask = () => {
    if (!activeTaskId) return;
    const hasP = results.some(r => r.status === 'pending');
    if (!window.confirm(hasP ? '清空界面记录（后台继续）？' : '清空当前任务？')) return;
    deleteTask(activeTaskId);
  };

  const remainingLabel = quota
    ? quota.site?.remaining === 0
      ? '全站今日额度已用完'
      : '今日剩余 ' + Math.min(quota.remaining, quota.site?.remaining ?? quota.remaining) + ' 张'
    : '额度以账户设置为准';
  const placeholderRatio = isCustomRatio ? params.customAspectRatio : aspectRatio;

  const activePresetId = useMemo(() => {
    if (!selectedIsGpt) return '';
    if (params.outputBackground === 'transparent') return 'transparent-cutout';
    if (params.outputModeration === 'low') return 'apparel-moderation-low';
    if (params.outputBackground === 'opaque' && params.outputInputFidelity === 'high') return 'product-white-fidelity';
    const multiRefRatio = resolveGptPresetAspectRatio({ aspectRatio: '3:4' }, aspectRatios);
    if (!params.outputBackground && !params.outputModeration && params.outputInputFidelity === 'high' && aspectRatio === multiRefRatio) {
      return 'multi-ref-fusion';
    }
    return '';
  }, [aspectRatio, aspectRatios, params.outputBackground, params.outputInputFidelity, params.outputModeration, selectedIsGpt]);

  const hasTurnContent = results.length > 0 || Boolean(understanding) || understandingLoading;
  const composerFolded = hasTurnContent && foldedTaskId === activeTaskId;
  const activeParams = activeTask?.params || params;
  const displayModelId = activeParams.model || params.model;
  const displayModelLabel =
    selectedProvider && selectedProvider.models.includes(displayModelId)
      ? providerModelLabel(selectedProvider, displayModelId)
      : displayModelId;
  const turnRatioLabel =
    results[0]?.requestedRatio || activeParams.customAspectRatio || activeParams.aspectRatio || placeholderRatio || '1:1';
  const batchSlotCount = results.length || params.count || 1;

  return (
    <div
      className={`gpt-studio-page gemini-studio-page${draggingFile ? ' is-dragging' : ''}`}
      data-backdrop={backdrop}
      onPaste={handlePaste}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="gs-body">
        {onDismissDrawer && <button type="button" className="studio-panel-scrim" aria-label="收起侧栏" onClick={onDismissDrawer} />}
        {leftOpen && (
          <aside className="gs-sidebar" aria-label="生成批次列表">
            <div className="studio-panel-head">
              <span className="studio-panel-title">生成批次</span>
              <span className="studio-count-badge">{tasks.length}</span>
            </div>
            <div className="gs-session-list">
              {orderedTasks.map(task => {
                const busy = task.status === 'generating' || task.results.some(item => item.status === 'pending');
                const completedCount = task.results.filter(item => item.status === 'completed' && item.imageUrl).length;
                const failedCount = task.results.filter(item => item.status === 'failed').length;
                const cover = task.results.find(item => item.status === 'completed' && item.imageUrl);
                const title = task.params.prompt?.trim() || task.params.productName?.trim() || task.name || '新建批次';
                const statusText =
                  task.results.length > 0
                    ? `${busy ? '生成中 · ' : ''}已完成 ${completedCount}/${task.results.length} 张${failedCount > 0 ? ` · ${failedCount} 失败` : ''}`
                    : '草稿 · 待出图';
                const timeText = formatBatchTime(task.updatedAt || task.createdAt);

                return (
                  <div key={task.id} className={`gs-session-item${task.id === activeTaskId ? ' is-active' : ''}`}>
                    <button
                      type="button"
                      className="gs-session-main"
                      aria-current={task.id === activeTaskId ? 'true' : undefined}
                      onClick={() => {
                        switchTask(task.id);
                        onDismissDrawer?.();
                        setSelectedResultIds(new Set());
                        setCompareResultIds(new Set());
                        setPairCompareOpen(false);
                      }}
                    >
                      <div className="gs-session-thumb">
                        {cover ? (
                          <span
                            className="gs-session-thumb-media"
                            aria-hidden="true"
                            style={{
                              backgroundImage: `url("${(cover.thumbnailUrl || cover.imageUrl).replace(/["\\]/g, '\\$&')}")`,
                            }}
                          />
                        ) : busy ? (
                          <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Package size={15} aria-hidden="true" />
                        )}
                      </div>
                      <div className="gs-session-meta">
                        <strong className="gs-session-title">{title}</strong>
                        <span className="gs-session-sub">
                          {statusText}
                          {timeText ? ` · ${timeText}` : ''}
                        </span>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="gs-session-del"
                      disabled={busy}
                      aria-label={`删除批次 ${title}`}
                      title={busy ? '生成中的批次不可删除' : '删除批次'}
                      onClick={() => {
                        if (window.confirm(`确定删除批次「${title.slice(0, 28)}」吗？已保存至画廊的作品不会删除。`)) {
                          deleteTask(task.id);
                        }
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="gpt-sidebar-foot">
              单次 / 并发批次独立生图，互不串扰；多轮连续对话改图请切换至 Gemini 创意工坊。
            </div>
          </aside>
        )}

        <main className="gs-stage gs-main" data-backdrop={backdrop}>
          <div className="gs-thread">
            {hasTurnContent ? (
              <div className="gs-turn-list">
                <article className="gs-turn-card" aria-label="当前生成批次">
                  <div className="gs-turn-user">
                    <div className="gs-turn-head">
                      <span className="gs-turn-index gpt-batch-badge">
                        <Layers size={12} aria-hidden="true" />
                        <span>{batchSlotCount > 1 ? `并发批次 · ${batchSlotCount} 张` : '单次独立出图'}</span>
                      </span>
                      <span className="gs-turn-lineage">
                        {results.length > 0
                          ? `已完成 ${completedResults.length}/${results.length} 张${failed ? ` · ${failed} 张失败` : ''} · 不继承上文`
                          : '需求识别就绪 · 独立批次出图'}
                      </span>
                      <div className="gs-turn-chips">
                        {displayModelLabel && <span className="gs-chip">{displayModelLabel}</span>}
                        <span className="gs-chip">{turnRatioLabel}</span>
                        {activeParams.outputQuality && (
                          <span className="gs-chip is-thought">
                            {QUALITY_LABELS[activeParams.outputQuality] || activeParams.outputQuality}
                          </span>
                        )}
                        {activeParams.outputResolution && (
                          <span className="gs-chip">{activeParams.outputResolution.toUpperCase()}</span>
                        )}
                        {activeParams.outputFormat && (
                          <span className="gs-chip">{activeParams.outputFormat.toUpperCase()}</span>
                        )}
                        {selectedIsGpt && activeParams.outputBackground && (
                          <span className="gs-chip">
                            {activeParams.outputBackground === 'transparent'
                              ? '透明底'
                              : activeParams.outputBackground === 'opaque'
                                ? '纯色不透明'
                                : '自动背景'}
                          </span>
                        )}
                      </div>
                    </div>

                    <p className="gs-turn-prompt">{activeTask?.params.prompt || params.prompt}</p>

                    {references.length > 0 && (
                      <div className="gs-turn-refs" aria-label="本批次参考图">
                        {references.map((src, idx) => (
                          <div key={`turn-ref-${idx}`} className="gs-turn-ref-item">
                            <img src={src} alt={`批次参考图 ${idx + 1}`} loading="lazy" />
                            <span className="gs-turn-ref-tag">参考 #{idx + 1}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {results.length > 0 && (
                      <div className="gpt-turn-actions">
                        <BatchSelectionBar
                          allSelected={allSel}
                          selectedCount={selectedResultIds.size}
                          selectableCount={completedIds.length}
                          handoffBusy={batchHandoffBusy}
                          onToggleAll={toggleAll}
                          onKeep={() => void keepBatch()}
                          onDownload={dlBatch}
                          onSendToGemini={inRouter && hasGeminiProviders ? () => void handoffSelectedBatch('gemini-studio') : undefined}
                          onSendToVideo={inRouter ? () => void handoffSelectedBatch('video') : undefined}
                        />
                        <div className="gpt-turn-utility-btns">
                          {completedResults.length >= 2 && (
                            <button
                              type="button"
                              className="btn-ghost btn-sm"
                              disabled={selectedCompletedResults.length !== 2}
                              aria-label="双图对比"
                              title="勾选任意 2 张已完成结果即可并排对比细节"
                              onClick={() => setPairCompareOpen(true)}
                            >
                              <Columns2 size={13} />
                              <span>双图对比</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            disabled={refreshing}
                            onClick={() => void refreshResults()}
                          >
                            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
                            <span>刷新</span>
                          </button>
                          <button type="button" className="btn-quiet btn-sm" onClick={clearTask}>
                            <Trash2 size={13} />
                            <span>清空</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="gs-turn-model">
                    {understandingLoading && (
                      <div className="gs-turn-progress" role="status">
                        <LoaderCircle size={18} className="animate-spin" />
                        <div>
                          <strong>AI 正在识别商品特征与视觉需求…</strong>
                          <span>先识图提取卖点与构图约束，识别阶段不消耗生图额度</span>
                        </div>
                      </div>
                    )}

                    {understanding && (
                      <div className="understanding-panel" role="status" aria-label="AI 需求识别结果">
                        <div className="understanding-head">
                          <strong>AI 已理解需求</strong>
                          {references.length > 1 && <span>识别使用首图，生成使用全部 {references.length} 张参考图</span>}
                          <span className="gs-chip is-thought">核对无误后点击下方「按识别结果生成」</span>
                        </div>
                        <dl className="understanding-grid">
                          <div><dt>商品</dt><dd>{understanding.understanding.productName}</dd></div>
                          <div><dt>类目</dt><dd>{understanding.understanding.category}</dd></div>
                          <div><dt>材质</dt><dd>{understanding.understanding.materials.join('、')}</dd></div>
                          <div><dt>颜色</dt><dd>{understanding.understanding.colors.join('、')}</dd></div>
                          <div><dt>人群</dt><dd>{understanding.understanding.targetAudience}</dd></div>
                          <div><dt>场景</dt><dd>{understanding.understanding.scene}</dd></div>
                        </dl>
                        <p className="understanding-line"><span>卖点</span>{understanding.understanding.sellingPoints.join('、')}</p>
                        <p className="understanding-line"><span>必须保留</span>{understanding.understanding.mustKeep.join('、')}</p>
                        <p className="understanding-line"><span>优化提示词</span>{understanding.prompt}</p>
                        {understanding.negativePrompt && (
                          <p className="understanding-line"><span>负向提示词</span>{understanding.negativePrompt}</p>
                        )}
                      </div>
                    )}

                    {results.length > 0 && (
                      <div className={`gpt-results-stage${results.length === 1 ? ' is-single' : ' results-grid'}`}>
                        {results.map((result, index) => (
                          <ResultCard
                            key={`${result.idempotencyKey || result.id}:${index}`}
                            result={result}
                            index={index}
                            selected={selectedResultIds.has(result.id)}
                            onToggleSelect={() => toggleSel(result.id)}
                            sourceImage={references[0]}
                            comparing={compareResultIds.has(result.id) && Boolean(references[0])}
                            onToggleCompare={() => toggleCompare(result.id)}
                            keeping={keepingIds.has(result.id)}
                            onKeep={() => void keepOne(result)}
                            onDownload={() => dlOne(result, index)}
                            onPreview={() => setPreviewResult(result)}
                            onVisible={() => reportView(result)}
                            placeholderRatio={result.requestedRatio || placeholderRatio}
                            fallbackPrompt={activeTask?.params.prompt || params.prompt}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              </div>
            ) : (
              <div className="studio-hero studio-empty">
                <div className="studio-overview studio-hero-copy">
                  <div className="studio-overview-head">
                    <span className="studio-overview-icon" aria-hidden="true">
                      <Package size={15} />
                    </span>
                    <h1>GPT 电商工坊</h1>
                    <span className="studio-engine-tag">{selectedIsGpt ? 'GPT-Image 原生' : '批量出图引擎'}</span>
                  </div>
                  <p className="gpt-hero-desc">
                    专注电商主图、RGBA 透明底免抠素材与多参考图高保真融合。每次提交均为独立批次出图，不继承上下文历史。
                  </p>
                  <div className="studio-feature-list" aria-label="核心功能">
                    <span className="studio-feature-item">{maxReferenceImages} 图融合</span>
                    <span className="studio-feature-item">透明底免抠</span>
                    <span className="studio-feature-item">高保真锁商品</span>
                    <span className="studio-feature-item">1–{maxBatchCount} 张并发</span>
                    {selectedIsGpt && <span className="studio-feature-item">宽松审核防误拒</span>}
                  </div>
                </div>

                {selectedIsGpt && (
                  <div className="studio-shortcuts">
                    <div className="studio-shortcuts-head">
                      <span>GPT 电商快捷场景</span>
                      <small>点击一键填入商业参数与场景提示词</small>
                    </div>
                    <div className="studio-hero-grid" role="group" aria-label="GPT 电商快捷场景">
                      {GPT_ECOMMERCE_PRESETS.map(preset => {
                        const isActive = activePresetId === preset.id;
                        const badge = formatGptPresetBadge(preset, {
                          availableRatios: aspectRatios,
                          availableQualities,
                          maxReferenceImages,
                        });
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            aria-pressed={isActive}
                            className={`studio-hero-card${isActive ? ' is-active' : ''}`}
                            title={preset.description}
                            onClick={() => {
                              applyGptPreset(preset, false);
                              promptTextareaRef.current?.focus();
                            }}
                          >
                            <div className="studio-hero-card-top">
                              <strong>{preset.title}</strong>
                              <span className="studio-hero-tag">{badge}</span>
                            </div>
                            <p>{preset.description}</p>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <footer className={composerFolded ? 'gs-composer is-folded' : 'gs-composer'}>
            <div className="gs-composer-context">
              {tooManyReferences && (
                <div className="gpt-reference-notice" role="alert">
                  当前模型最多支持 {maxReferenceImages} 张参考图，请移除多余图片或切换模型。
                </div>
              )}
              {needsReferences && (
                <div className="gpt-reference-notice" role="status">
                  {recoverableIds ? (
                    <>
                      <span>此任务有 {recoverableIds.length} 张参考图待恢复，上传后暂存 24 小时。</span>
                      <RestoreReferences ids={recoverableIds} taskId={activeTaskId} userId={userId} onRestore={applySourceImages} />
                    </>
                  ) : (
                    <span>原有 {activeTask.missingReferenceCount} 张参考图未保留。请重新添加，或改用文生图。</span>
                  )}
                  <button type="button" className="btn-quiet btn-sm" onClick={() => fileInputRef.current?.click()}>重新添加</button>
                  <button type="button" className="btn-quiet btn-sm" onClick={() => {
                    setParams({ stagedReferenceIds: undefined });
                    setMode('txt2img');
                    setUnderstandingOn(false);
                  }}>改用文生图</button>
                </div>
              )}
              <div className="gpt-context-bar">
                <div className="gpt-context-status">
                  {references.length > 0 ? (
                    <ImagePlus size={13} aria-hidden="true" />
                  ) : (
                    <Layers size={13} aria-hidden="true" />
                  )}
                  <span className="gpt-context-mode">
                    {references.length > 0 ? `图生图 · 已附带 ${references.length}/${maxReferenceImages} 张参考图` : needsReferences ? '待补参考图' : '文生图'}
                  </span>
                  <span className="gpt-context-sep" aria-hidden="true">·</span>
                  <span className="gpt-quota-text">{remainingLabel}</span>
                  {hasTurnContent && (
                    <button
                      type="button"
                      className="gpt-compose-toggle"
                      aria-label={composerFolded ? '展开输入区' : '收起输入区'}
                      aria-expanded={!composerFolded}
                      aria-controls="gpt-composer-inputs"
                      onClick={() => setFoldedTaskId(composerFolded ? null : activeTaskId)}
                    >
                      {composerFolded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                      <span>{composerFolded ? '展开输入区' : '收起'}</span>
                    </button>
                  )}
                </div>

                <div className="gpt-context-tools">
                  <button
                    type="button"
                    className="gpt-tool-chip"
                    disabled={polishingPrompt || isGenerating}
                    onClick={() => void polishPrompt()}
                    title="调用语言大模型将简短商品描述扩写为高质感商业绘图提示词"
                  >
                    {polishingPrompt ? <LoaderCircle size={12} className="animate-spin" /> : <Sparkles size={12} />}
                    <span>{polishingPrompt ? '润色中…' : 'AI 润色'}</span>
                  </button>
                  <button type="button" className="gpt-tool-chip" onClick={() => setPromptLibraryOpen(true)}>
                    <BookOpen size={12} />
                    <span>提示词库</span>
                  </button>
                  <button
                    type="button"
                    className="gpt-tool-chip"
                    aria-label="粘贴商品图"
                    title="从剪贴板粘贴商品参考图"
                    onClick={() => void pasteImageFromClipboard()}
                  >
                    <ClipboardPaste size={12} />
                    <span>粘贴</span>
                  </button>
                  {references.length > 0 && (
                    <button
                      type="button"
                      className="gpt-tool-chip"
                      aria-label="暂存参考图"
                      title="上传到当前账号并暂存 24 小时。刷新后可恢复，不会提交生成任务。"
                      disabled={pendingReads > 0 || !!staging || isGenerating}
                      onClick={() => void saveDraftReferences()}
                    >
                      {staging === 'save' ? <LoaderCircle size={12} className="animate-spin" /> : <CloudUpload size={13} />}
                      <span>{staging === 'save' ? '暂存中…' : params.stagedReferenceIds?.length ? '已暂存' : '暂存 24h'}</span>
                    </button>
                  )}
                  {understandingAvailable && (
                    <>
                      <label className={`gpt-understanding-pill${understandingOn ? ' is-checked' : ''}`}>
                        <input
                          type="checkbox"
                          checked={understandingOn}
                          disabled={isGenerating || understandingLoading}
                          onChange={event => {
                            setUnderstandingOn(event.target.checked);
                            setUnderstandingState(null);
                          }}
                          aria-label="开启 AI 需求识别"
                        />
                        <span>AI 需求识别</span>
                      </label>
                      {understandingOn && (
                        <button
                          type="button"
                          className="gpt-tool-chip"
                          disabled={pendingReads > 0 || !!staging || tooManyReferences || needsReferences || understandingLoading || isGenerating}
                          onClick={() => void recognize()}
                        >
                          <RefreshCw size={12} className={understandingLoading ? 'animate-spin' : ''} />
                          <span>重新识别</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>

            {references.length > 0 && (
              <div className="gs-ref-tray" aria-label="已添加的商品参考图">
                {references.map((image, index) => (
                  <div key={index} className="gs-ref-card gpt-ref-card">
                    <div className="gs-ref-thumb">
                      <img src={image} alt={'参考图 ' + (index + 1)} />
                      <span className="gs-ref-num" aria-hidden="true">#{index + 1}</span>
                      <button
                        type="button"
                        className="gs-ref-remove"
                        aria-label={'移除参考图 ' + (index + 1)}
                        onClick={() => applySourceImages(references.filter((_, position) => position !== index))}
                      >
                        <X size={11} />
                      </button>
                    </div>
                  </div>
                ))}
                {references.length < maxReferenceImages && (
                  <button
                    type="button"
                    className="gpt-ref-add"
                    aria-label="继续添加参考图"
                    title="继续添加参考图"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Plus size={17} />
                    <span>添加</span>
                  </button>
                )}
              </div>
            )}

            <div className="gs-composer-row" id="gpt-composer-inputs">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                hidden
                onChange={event => {
                  const files = Array.from(event.target.files || []).filter(isAcceptedImageFile);
                  if (files.length) void addImageFiles(files);
                  event.target.value = '';
                }}
              />
              <button
                type="button"
                className="gs-attach-btn"
                title={`上传商品参考图（最多 ${maxReferenceImages} 张，单张 ≤ 10 MiB）`}
                aria-label="上传商品参考图"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={19} />
                <span className="gpt-attach-label">参考图</span>
                <span className="gs-attach-count">{references.length}/{maxReferenceImages}</span>
              </button>
              <textarea
                id="product-prompt"
                aria-label="绘图提示词"
                ref={promptTextareaRef}
                rows={3}
                maxLength={32000}
                className="gs-prompt-input"
                placeholder="例如：米白色磨砂保温杯，保留杯身 Logo，柔和棚拍顶光，极简石膏台面构图（Enter 生成，Shift+Enter 换行）…"
                value={params.prompt}
                onChange={event => {
                  setParams({ prompt: event.target.value });
                  requestAnimationFrame(resizePromptField);
                }}
                onInput={resizePromptField}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                    event.preventDefault();
                    if (!isGenerating) void handleGenerate();
                  }
                }}
              />
              <button
                type="button"
                onClick={() => void handleGenerate()}
                disabled={pendingReads > 0 || !!staging || needsReferences || tooManyReferences || isGenerating || understandingLoading || !modelAvailable || !!customRatioError || !params.prompt.trim()}
                aria-label={understandingLoading ? '正在识别需求' : isGenerating ? '任务处理中' : '生成图片'}
                className="gs-send-btn gpt-send-btn"
              >
                {understandingLoading || staging === 'submit' || pendingReads > 0 ? (
                  <>
                    <LoaderCircle size={15} className="animate-spin" />
                    <span>{pendingReads > 0 ? '读取中…' : staging === 'submit' ? '上传中…' : '识别中…'}</span>
                  </>
                ) : isGenerating ? (
                  <>
                    <LoaderCircle size={15} className="animate-spin" />
                    <span>生成中…</span>
                  </>
                ) : understanding ? (
                  <>
                    <WandSparkles size={15} />
                    <span>{'按识别结果生成 ' + params.count + ' 张'}</span>
                  </>
                ) : understandingOn && understandingAvailable ? (
                  <>
                    <Sparkles size={15} />
                    <span>先识别需求</span>
                  </>
                ) : (
                  <>
                    <ArrowUp size={16} />
                    <span>立即生成</span>
                  </>
                )}
              </button>
            </div>
          </footer>
        </main>

        {rightOpen && (
          <aside className="gs-inspector gpt-inspector" aria-label="商品出图设置">
            <div className="studio-panel-head">
              <span className="studio-panel-title">
                <SlidersHorizontal size={14} aria-hidden="true" />
                <span>GPT 创作配置</span>
              </span>
              <span className="studio-count-badge is-accent">
                {isCustomRatio ? params.customAspectRatio || '自定义' : aspectRatio || '1:1'} · {params.count} 张
              </span>
            </div>

            <div className="gs-inspector-scroll">
              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span>
                    <Package size={13} /> 图片模型
                  </span>
                  {selectedProvider && (
                    <span className="gs-param-hint">{selectedProvider.label || selectedProvider.provider}</span>
                  )}
                </div>
                <ParamSelect
                  block
                  value={JSON.stringify([params.provider, params.model])}
                  onChange={value => {
                    const [provider, model] = JSON.parse(value) as [string, string];
                    const nextProvider = visibleProviders.find(p => p.provider === provider);
                    const nextRatios = nextProvider?.aspectRatios?.[model] || IMAGE_ASPECT_RATIOS;
                    const nextRatio = nextRatios.includes(requestedRatio) ? requestedRatio : nextRatios[0];
                    setParams({ provider, model, customAspectRatio: undefined, aspectRatio: nextRatio });
                  }}
                  ariaLabel="模型与供应商"
                  disabled={!visibleProviders.length}
                >
                  {!visibleProviders.length && (
                    <option value={JSON.stringify([params.provider, params.model])}>
                      {modelsLoading ? '正在加载模型…' : modelsError ? '模型目录加载失败' : '暂无可用模型'}
                    </option>
                  )}
                  {visibleProviders.map(provider => (
                    <optgroup key={provider.provider} label={provider.label || provider.provider}>
                      {provider.models.map(model => (
                        <option key={model} value={JSON.stringify([provider.provider, model])}>
                          {providerModelLabel(provider, model)} · {provider.label || provider.provider}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </ParamSelect>

                {modelsError ? (
                  <CatalogStatusAlert
                    kind="error"
                    endpoint="GET /api/config/providers/image"
                    capability="图片生成"
                    detail={modelsError}
                    retrying={modelsLoading}
                    onRetry={() => void fetchModels(true)}
                  />
                ) : !modelsLoading && !visibleProviders.length ? (
                  <CatalogStatusAlert
                    kind="empty"
                    endpoint="GET /api/config/providers/image"
                    capability={mode === 'img2img' ? '图生图 / 垫图精修' : '图片生成'}
                    detail={
                      providers.length === 0
                        ? '目录接口已响应，但后台尚未启用任何图片模型渠道。'
                        : mode === 'img2img'
                          ? '已读取图片渠道，但当前渠道下暂无支持图生图（垫图）的模型；请移除参考图切回文生图，或在后台开启图生图能力。'
                          : '已读取图片渠道，但当前渠道下暂无可用的文生图模型。'
                    }
                    retrying={modelsLoading}
                    onRetry={() => void fetchModels(true)}
                  />
                ) : null}

                {hasGeminiProviders && (
                  <div className="gpt-gemini-hint">
                    <span>原生 4K、14 种超宽比例、思考规划与多轮改图已归口至 Gemini 专场</span>
                    {inRouter && (
                      <Link to="/gemini-studio">
                        <Gem size={12} aria-hidden="true" />
                        前往 Gemini 创意工坊
                      </Link>
                    )}
                  </div>
                )}
              </section>

              {selectedIsGpt && hasTurnContent && (
                <section className="gs-param-group">
                  <div className="gs-param-label">
                    <span>GPT 电商快捷场景</span>
                    <span className="gs-param-hint">一键预设</span>
                  </div>
                  <div className="gpt-scene-strip" role="group" aria-label="GPT 电商快捷场景">
                    {GPT_ECOMMERCE_PRESETS.map(preset => {
                      const isActive = activePresetId === preset.id;
                      const badge = formatGptPresetBadge(preset, {
                        availableRatios: aspectRatios,
                        availableQualities,
                        maxReferenceImages,
                      });
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={isActive}
                          className={'gpt-scene-pill' + (isActive ? ' is-active' : '')}
                          title={preset.description}
                          onClick={() => applyGptPreset(preset, false)}
                        >
                          <strong>{preset.title}</strong>
                          <small>{badge}</small>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              <section className="gs-param-group">
                {aspectRatios.length > 1 && (
                  <>
                    <div className="gs-param-label">
                      <span>常用画幅速选</span>
                      <span className="gs-param-hint">{isCustomRatio ? params.customAspectRatio || '自定义' : aspectRatio}</span>
                    </div>
                    <div className="optical-ratio-pills" role="group" aria-label="快捷画幅选择">
                      {aspectRatios.map(ratio => {
                        const [rw, rh] = ratio.split(':').map(Number);
                        const maxSide = Math.max(rw || 1, rh || 1);
                        const boxW = Math.max(7, Math.round(((rw || 1) / maxSide) * 13));
                        const boxH = Math.max(7, Math.round(((rh || 1) / maxSide) * 13));
                        const active = !isCustomRatio && aspectRatio === ratio;
                        return (
                          <button
                            key={ratio}
                            type="button"
                            disabled={!modelAvailable}
                            aria-pressed={active}
                            onClick={() => setParams({ aspectRatio: ratio as ImageAspectRatio, customAspectRatio: undefined })}
                            className={'optical-ratio-pill' + (active ? ' is-active' : '')}
                          >
                            <span
                              className="optical-ratio-frame"
                              style={{ width: `${boxW}px`, height: `${boxH}px` }}
                              aria-hidden="true"
                            />
                            <span>{ratio}</span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}

                <div className="param-grid gpt-param-grid">
                  <label className="field">
                    <span className="field-label">画面比例</span>
                    <ParamSelect
                      block
                      value={isCustomRatio ? 'custom' : aspectRatio || ''}
                      onChange={value =>
                        setParams(
                          value === 'custom'
                            ? { aspectRatio: undefined, customAspectRatio: aspectRatio || '1:1' }
                            : { aspectRatio: value as ImageAspectRatio, customAspectRatio: undefined },
                        )
                      }
                      ariaLabel="画面比例"
                      disabled={!modelAvailable}
                    >
                      {aspectRatios.map(ratio => (
                        <option key={ratio} value={ratio}>
                          {ratio}
                        </option>
                      ))}
                      {supportsCustomRatio && <option value="custom">自定义比例</option>}
                    </ParamSelect>
                  </label>
                  <label className="field">
                    <span className="field-label">生成张数</span>
                    <ParamSelect
                      block
                      value={String(Math.min(params.count, maxBatchCount))}
                      onChange={value => setParams({ count: Number(value) })}
                      ariaLabel="数量"
                    >
                      {batchCountOptions.map(count => (
                        <option key={count} value={count}>
                          {count} 张
                        </option>
                      ))}
                    </ParamSelect>
                  </label>
                </div>

                {isCustomRatio && (
                  <div className="ratio-inputs is-block">
                    <label>
                      宽
                      <input
                        aria-label="自定义比例宽"
                        aria-describedby="custom-ratio-hint"
                        aria-invalid={!!customRatioError}
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={1000}
                        step={1}
                        value={customRatioWidth}
                        onChange={event => setParams({ customAspectRatio: event.target.value + ':' + customRatioHeight })}
                      />
                    </label>
                    <span aria-hidden="true">:</span>
                    <label>
                      高
                      <input
                        aria-label="自定义比例高"
                        aria-describedby="custom-ratio-hint"
                        aria-invalid={!!customRatioError}
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={1000}
                        step={1}
                        value={customRatioHeight}
                        onChange={event => setParams({ customAspectRatio: customRatioWidth + ':' + event.target.value })}
                      />
                    </label>
                  </div>
                )}
                {isCustomRatio && (
                  <p id="custom-ratio-hint" role={customRatioError ? 'alert' : undefined} className={customRatioError ? 'field-error' : 'field-hint'}>
                    {customRatioError || '填写宽 : 高，例如 21:9；支持 1:3 至 3:1。'}
                  </p>
                )}
              </section>

              <section className="gs-param-group gpt-backdrop-inspector-group">
                <div className="gs-param-label">
                  <span>画布底色检视</span>
                  <span className="gs-param-hint">免抠边缘校验</span>
                </div>
                <OpticalBackdropSwitch value={backdrop} onChange={setBackdrop} compact />
              </section>

              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span>输出规格与画质</span>
                  <span className="gs-param-hint">{selectedIsGpt ? '透明底与保真档位' : '通用输出'}</span>
                </div>
                <div className="param-grid gpt-param-grid">
                  <ImageOutputControls provider={selectedProvider} labels />
                  {params.outputFormat !== 'gif' && (
                    <div className="param-span-full gpt-master-option">
                      <label>
                        <input
                          type="checkbox"
                          checked={params.keepMaster === true}
                          onChange={event => setParams({ keepMaster: event.target.checked })}
                          aria-describedby="master-hint"
                        />
                        保留高清原图
                      </label>
                      <small id="master-hint">模型返回更多像素时额外保留原图。仅本人可下载，随作品一起清理。成品尺寸不变。</small>
                    </div>
                  )}
                </div>
              </section>

              {workspaceSkills.length > 0 && (
                <section className="gs-param-group">
                  <label className="field">
                    <span className="gs-param-label">
                      <span>创作 Skill</span>
                      <span className="gs-param-hint">附加规则</span>
                    </span>
                    <ParamSelect
                      block
                      value={skillId}
                      onChange={value => {
                        setSkillId(value);
                        const skill = workspaceSkills.find(item => item.id === value);
                        if (skill?.defaultConfig.ratio && aspectRatios.includes(skill.defaultConfig.ratio)) {
                          setParams({ aspectRatio: skill.defaultConfig.ratio, customAspectRatio: undefined });
                        }
                        if (skill?.requiresReference && mode !== 'img2img') {
                          toast('「' + skill.name + '」需要参考图，请先上传商品图');
                        }
                      }}
                      ariaLabel="创作 Skill"
                    >
                      <option value="">不使用 Skill</option>
                      {workspaceSkills.map(skill => (
                        <option key={skill.id} value={skill.id}>
                          {skill.name}
                        </option>
                      ))}
                    </ParamSelect>
                  </label>
                </section>
              )}
            </div>
          </aside>
        )}
      </div>

      {draggingFile && (
        <div className="gs-drop-overlay" aria-hidden="true">
          <div className="gs-drop-card">
            <ImagePlus size={28} />
            <strong>松开即可添加为商品参考图</strong>
            <span>支持 PNG / JPG / WebP / GIF，单批最多 {maxReferenceImages} 张（单张 ≤ 10 MiB）</span>
          </div>
        </div>
      )}

      <Dialog
        open={pairCompareOpen && selectedCompletedResults.length === 2}
        onClose={() => setPairCompareOpen(false)}
        title="批次双图对比"
        size="xl"
      >
        {selectedCompletedResults.length === 2 && (
          <div className="gpt-pair-compare">
            {selectedCompletedResults.map((item, idx) => {
              const slotIndex = results.findIndex(entry => entry.id === item.id);
              const slotLabel = item.scene || `#${(slotIndex >= 0 ? slotIndex : idx) + 1}`;
              return (
                <div key={item.id} className="gpt-pair-card">
                  <div className="gpt-pair-head">
                    <span>
                      {slotLabel}
                      {item.width && item.height ? ` · ${item.width}×${item.height}` : ''}
                    </span>
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() => dlOne(item, slotIndex >= 0 ? slotIndex : idx)}
                    >
                      <Download size={13} />
                      下载
                    </button>
                  </div>
                  <div className="gpt-pair-media">
                    <img src={item.imageUrl} alt={`${slotLabel} 对比预览`} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Dialog>

      <AnimatePresence>
        {welcomeVisible && <AppleHelloOverlay userName={username || 'Creator'} onComplete={dismissWelcome} />}
      </AnimatePresence>
      <AnimatePresence>
        {promptLibraryOpen && (
          <PromptLibraryDialog
            open={promptLibraryOpen}
            onClose={() => setPromptLibraryOpen(false)}
            onSelect={p => setParams({ prompt: p })}
          />
        )}
      </AnimatePresence>
      <ImageLightbox
        src={previewResult?.imageUrl}
        alt={previewResult?.scenePrompt || '生成结果'}
        title={previewResult?.scenePrompt || params.prompt}
        label="查看大图"
        width={previewResult?.width}
        height={previewResult?.height}
        requestedWidth={previewResult?.requestedWidth}
        requestedHeight={previewResult?.requestedHeight}
        upscaled={previewResult?.upscaled}
        cropped={previewResult?.cropped}
        downloadName={
          previewResult
            ? `ai-${previewResult.id}.${previewResult.imageUrl.match(/\.(png|jpe?g|webp|gif|svg)(?:[?#]|$)/i)?.[1]?.toLowerCase() || 'png'}`
            : undefined
        }
        onClose={() => setPreviewResult(null)}
      />
    </div>
  );
}
