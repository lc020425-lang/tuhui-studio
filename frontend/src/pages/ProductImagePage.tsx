import { ImageOutputControls } from '../components/workspace/ImageOutputControls';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, UNSAFE_NavigationContext, useInRouterContext } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import {
  ChevronRight,
  Gem,
  History,
  ImagePlus,
  Layers,
  Plus,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  BookOpen,
  ClipboardPaste,
  LoaderCircle,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { BatchSelectionBar, ResultCard } from '../components/workspace/ResultCard';
import { ParamSelect } from '../components/workspace/ParamSelect';
import { ImageLightbox } from '../components/common/ImageLightbox';
import { useWorkspaceResults } from '../features/studio/useWorkspaceResults';
import toast from 'react-hot-toast';
import { useGenerateStore, useUserStore, type GenerateResult } from '../store';
import { requestCompletionNotices } from '../services/completionNotice';
import { imageOutputChoices, imageQualityOptions, isOpenAIImageModel, getGenerateStatus, keepGeneratedImage, keepGeneratedImages, getImageModelProviders, getAgentSkills, providerModelLabel, getPublicSiteConfig, getCurrentUser, IMAGE_ASPECT_RATIOS, isCustomImageAspectRatio, getPromptOptions, generateTextPrompt, understandProductRequest, type AgentSkillSummary, type ImageAspectRatio, type GeneratePayload, type ProductUnderstandingResult, type PublicProvider } from '../api';
import { stageWorkspaceReferences, submitWorkspaceBatch } from '../features/studio/workspaceBatch';
import { PromptLibraryDialog } from '../components/workspace/PromptLibraryDialog';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { Dialog } from '../components/common/Dialog';
import { AppleHelloOverlay } from '../components/auth/AppleHelloOverlay';
import { useTaskLocation } from '../hooks/useTaskLocation';
import { downloadWorkspaceSelection } from '../hooks/useWorkspaceBatchActions';
import { GPT_ECOMMERCE_PRESETS, partitionWorkspaceProviders, resolveGptPresetAspectRatio, type GptEcommercePreset } from '../components/workspace/gptPresets';
import { handOffAsset, takeAssetDraft } from '../services/assetHandoff';
import { subscribeTrayInject } from '../services/assetTray';
import { OpticalBackdropSwitch, useOpticalBackdrop } from '../components/common/OpticalBackdropSwitch';
import { CatalogStatusAlert, formatCatalogError } from '../components/common/CatalogStatusAlert';
import { toReferenceDataUrl } from '../services/referenceImages';

const MAX_IMG2IMG_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REFERENCE_IMAGES = 16;
const ACCEPTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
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
  try { return data?.getData('text/plain')?.trim() || ''; } catch { return ''; }
}

function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!isAcceptedImageFile(file)) { reject(new Error('请选择 PNG、JPG 或 WebP 图片')); return; }
    if (file.size > MAX_IMG2IMG_IMAGE_BYTES) { reject(new Error('图片不能超过 5MB')); return; }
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


/** Same rule as the server's applySkillsToPrompt: the skill's compact constraint goes last, within 32000 chars. */
function applySkillToPrompt(prompt: string, skill: Pick<AgentSkillSummary, 'promptSuffix'>): string {
  const suffix = skill.promptSuffix.trim();
  if (!suffix) return prompt;
  const tail = `

${suffix}`;
  return `${prompt.slice(0, Math.max(0, 32000 - tail.length)).trimEnd()}${tail}`;
}

export function ProductImagePage() {
  useTaskLocation();
  const userId = useUserStore(state => state.userId);
  const {
    tasks, activeTaskId, params, mode, isGenerating, results,
    setParams, setMode, updateTaskResult, deleteTask, createTask, switchTask,
  } = useGenerateStore();

  const [providers, setProviders] = useState<Provider[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState('');
  const [welcomeDismissedKey, setWelcomeDismissedKey] = useState('');
  const [keepingIds, setKeepingIds] = useState<Set<string>>(new Set());
  const [selectedResultIds, setSelectedResultIds] = useState<Set<string>>(new Set());
  const [compareResultIds, setCompareResultIds] = useState<Set<string>>(new Set());
  const [previewResult, setPreviewResult] = useState<GenerateResult | null>(null);
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
  const [draggingFile, setDraggingFile] = useState(false);
  const [workspaceSkills, setWorkspaceSkills] = useState<AgentSkillSummary[]>([]);
  const [skillId, setSkillId] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // AI 需求识别：管理员全局开启且多模态通道可用时才展示
  const [understandingAvailable, setUnderstandingAvailable] = useState(false);
  const [understandingOn, setUnderstandingOn] = useState(false);
  const [understandingLoading, setUnderstandingLoading] = useState(false);
  const [understandingState, setUnderstandingState] = useState<{ key: string; data: ProductUnderstandingResult } | null>(null);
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
      try { sessionStorage.setItem(welcomeStorageKey, '1'); } catch { /* ignore storage errors */ }
      setWelcomeDismissedKey(welcomeStorageKey);
    }
  }, [welcomeStorageKey]);
  const references = params.sourceImages?.length ? params.sourceImages : params.sourceImage ? [params.sourceImage] : [];
  const understandingKey = useMemo(
    () => JSON.stringify([userId, activeTaskId, params.prompt, params.sourceImage || '', params.sourceImages || []]),
    [activeTaskId, params.prompt, params.sourceImage, params.sourceImages, userId],
  );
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
      .catch(() => { if (!cancelled) setUnderstandingAvailable(false); });
    return () => { cancelled = true; };
  }, []);

  const resizePromptField = useCallback(() => {
    const field = promptTextareaRef.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${Math.max(88, Math.min(field.scrollHeight, 192))}px`;
  }, []);

  useEffect(() => {
    resizePromptField();
  }, [params.prompt, resizePromptField]);

  const inRouter = useInRouterContext();
  const navigation = useContext(UNSAFE_NavigationContext);
  const [polishingPrompt, setPolishingPrompt] = useState(false);
  const [batchHandoffBusy, setBatchHandoffBusy] = useState(false);
  const [wideCanvas, setWideCanvas] = useState(false);
  const [backdrop, setBackdrop] = useOpticalBackdrop();
  const activeTask = tasks.find(t => t.id === activeTaskId) || tasks[0];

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
      toast.success(incomingImages.length > 1 ? `已接收 ${incomingImages.length} 张参考图，可直接多图融合精修` : '已接收参考图，可直接套用 GPT 透明底或高保真精修');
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
        if (fb) useGenerateStore.getState().setParams({ provider: fb.provider, model: configured ? siteConfig.default_model : fb.models[0] || '' });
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
        if (fb) useGenerateStore.getState().setParams({ provider: fb.provider, model: configured ? siteConfig.default_model : fb.models[0] || '' });
      })
      .catch(error => { if (!disposed) setModelsError(formatCatalogError(error, '图片模型目录加载失败')); })
      .finally(() => { if (!disposed) setModelsLoading(false); });
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    const onCatalog = () => { void fetchModels(false); };
    return subscribeProviderCatalogUpdates(onCatalog);
  }, [fetchModels]);

  // Skills enabled for GPT 电商工坊 append their compact constraint to every prompt of the task.
  useEffect(() => {
    let disposed = false;
    getAgentSkills('workspace').then(items => { if (!disposed) setWorkspaceSkills(items); }).catch(() => undefined);
    return () => { disposed = true; };
  }, []);

  const { workspaceProviders, hasGeminiProviders } = useMemo(
    () => partitionWorkspaceProviders(providers),
    [providers],
  );

  const visibleProviders = useMemo(() => workspaceProviders
    .map(p => ({
      ...p,
      models: p.models.filter(m => mode === 'img2img' ? supportsImg2Img(p, m) : p.capabilities?.[m]?.textToImage !== false),
    }))
    .filter(p => p.models.length > 0), [mode, workspaceProviders]);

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
  const customRatioError = isCustomRatio && !isCustomImageAspectRatio(params.customAspectRatio)
    ? '请输入 1–1000 的正整数，比例范围为 1:3 至 3:1' : '';
  const modelAvailable = Boolean(selectedProvider?.models.includes(params.model) && aspectRatio && !modelsError);
  const img2imgAvailable = useMemo(() => workspaceProviders.some(p => p.models.some(m => supportsImg2Img(p, m))), [workspaceProviders]);
  const selectedIsGpt = isOpenAIImageModel(params.model);

  const applyGptPreset = useCallback((preset: GptEcommercePreset, replacePrompt = false) => {
    const availableQualities = imageQualityOptions(selectedProvider, params.model);
    const resolvedQuality = preset.outputQuality && availableQualities.includes(preset.outputQuality)
      ? preset.outputQuality
      : availableQualities.includes('high')
        ? 'high'
        : undefined;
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
  }, [aspectRatios, params.model, params.outputFormat, params.prompt, resizePromptField, selectedProvider, setParams]);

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

  const applySourceImages = useCallback((images: string[]) => {
    const next = images.filter(Boolean).slice(0, MAX_REFERENCE_IMAGES);
    setParams({
      sourceImages: next.length ? next : undefined,
      sourceImage: next.length === 1 ? next[0] : undefined,
    });
    setMode(next.length ? 'img2img' : 'txt2img');
    if (next.length && !img2imgAvailable) toast.error('当前没有支持图生图的模型');
  }, [img2imgAvailable, setMode, setParams]);

  const applyImageFile = useCallback(async (file: File) => {
    try { return await readImageFile(file); }
    catch (error: unknown) { toast.error(error instanceof Error ? error.message : '图片读取失败'); return null; }
  }, []);

  const addImageFiles = useCallback(async (files: File[]) => {
    const cur = (params.sourceImages?.length ? params.sourceImages : (params.sourceImage ? [params.sourceImage] : []));
    const room = MAX_REFERENCE_IMAGES - cur.length;
    if (room <= 0) { toast.error(`最多添加 ${MAX_REFERENCE_IMAGES} 张`); return; }
    const loaded = await Promise.all(files.slice(0, room).map(applyImageFile));
    const ok = loaded.filter((x): x is string => !!x);
    if (ok.length) applySourceImages([...cur, ...ok]);
  }, [applyImageFile, applySourceImages, params.sourceImage, params.sourceImages]);

  useEffect(
    () =>
      subscribeTrayInject(injected => {
        const imgs = injected.filter(item => item.kind === 'image');
        if (!imgs.length) return;
        void Promise.all(imgs.map(item => toReferenceDataUrl(item.url)))
          .then(dataUrls => {
            const cur = params.sourceImages?.length ? params.sourceImages : params.sourceImage ? [params.sourceImage] : [];
            applySourceImages([...cur, ...dataUrls]);
          })
          .catch(() => toast.error('托盘参考图读取失败'));
      }),
    [applySourceImages, params.sourceImage, params.sourceImages],
  );

  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLElement>) => {
    const f = getClipboardImageFile(e.clipboardData);
    if (!f) return;
    const t = getClipboardText(e.clipboardData);
    const looksUrl = /^https?:\/\//i.test(t) || t.startsWith('data:image/');
    if (!t || looksUrl) e.preventDefault();
    void addImageFiles([f]);
  }, [addImageFiles]);

  const pasteImageFromClipboard = useCallback(async () => {
    if (!navigator.clipboard?.read) { toast.error('当前浏览器不支持读取剪贴板'); return; }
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
    } catch { toast.error('无法读取剪贴板'); }
  }, [addImageFiles]);

  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; };
  const handleDragEnter = (e: React.DragEvent) => { e.preventDefault(); dragCounterRef.current += 1; if (Array.from(e.dataTransfer.types || []).includes('Files')) setDraggingFile(true); };
  const handleDragLeave = (e: React.DragEvent) => { e.preventDefault(); dragCounterRef.current = Math.max(0, dragCounterRef.current - 1); if (dragCounterRef.current === 0) setDraggingFile(false); };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault(); dragCounterRef.current = 0; setDraggingFile(false);
    const files = Array.from(e.dataTransfer.files || []).filter(isAcceptedImageFile);
    if (files.length) void addImageFiles(files);
  };

  // Results seen pending in this page session; only these report a submit-to-visible time,
  // so reopening the page later never records hours of waiting that nobody did.
  const reportView = useWorkspaceResults(userId);

  const submittingRef = useRef(false);
  const recognitionToken = useRef(0);
  useEffect(() => { recognitionToken.current += 1; }, [understandingKey]);
  useEffect(() => () => { recognitionToken.current += 1; }, []);
  const recognize = async () => {
    if (submittingRef.current || !understandingOn || !understandingAvailable) return;
    if (!references[0]) { toast.error('AI 需求识别需要先上传商品图'); return; }
    if (!params.prompt.trim()) { toast.error('请先填写商品卖点与画面要求'); return; }
    const version = ++recognitionToken.current;
    const keySnapshot = understandingKey;
    submittingRef.current = true; setUnderstandingState(null); setUnderstandingLoading(true);
    try {
      const result = await understandProductRequest({ productImage: references[0], requirement: params.prompt.trim() });
      if (version === recognitionToken.current) setUnderstandingState({ key: keySnapshot, data: result });
    } catch { if (version === recognitionToken.current) toast.error('需求识别失败，可重试或关闭识别后生成'); }
    finally { submittingRef.current = false; if (version === recognitionToken.current) setUnderstandingLoading(false); }
  };
  const handleGenerate = async () => {
    if (submittingRef.current || useGenerateStore.getState().isGenerating) return;
    if (understandingOn && understandingAvailable && !understanding) { await recognize(); return; }
    submittingRef.current = true;
    requestCompletionNotices();
    try {
      if (understanding) {
        await submitGeneration({ prompt: understanding.prompt, negativePrompt: understanding.negativePrompt, sourceImage: references[0] });
        setUnderstandingState(null);
      } else await submitGeneration();
    } finally { submittingRef.current = false; }
  };

  const submitGeneration = async (override?: { prompt: string; negativePrompt?: string; sourceImage?: string }) => {
    const effectivePrompt = (override?.prompt ?? params.prompt).trim();
    if (!effectivePrompt) { toast.error('请输入提示词'); return; }
    if (!modelAvailable) { toast.error('请先选择可用模型，或联系管理员配置'); return; }
    if (customRatioError) { toast.error(customRatioError); return; }
    const overrideImage = override?.sourceImage;
    if (mode === 'img2img' && !overrideImage && !(params.sourceImages?.length || params.sourceImage)) { toast.error('图生图请先上传参考图'); return; }

    const taskParams = {
      ...params,
      creationMode: 'free' as const,
      productName: '',
      prompt: effectivePrompt,
      negPrompt: override?.negativePrompt ?? params.negPrompt,
    };
    const productPrompt = taskParams.prompt.trim();
    if (productPrompt.length > 32000) { toast.error('商品信息与画面要求超过 32000 字，请精简后再生成'); return; }
    const taskMode = overrideImage ? 'img2img' : mode;
    const skill = workspaceSkills.find(item => item.id === skillId);
    if (skill?.requiresReference && taskMode !== 'img2img') { toast.error(`Skill「${skill.name}」需要先上传参考图`); return; }
    const refs = taskParams.sourceImages?.length ? taskParams.sourceImages : (taskParams.sourceImage ? [taskParams.sourceImage] : []);
    let referenceIds: string[] = [];
    if (taskMode === 'img2img') {
      try { referenceIds = await stageWorkspaceReferences(overrideImage ? [overrideImage] : refs, () => useUserStore.getState().userId === userId && useGenerateStore.getState().activeTaskId === activeTaskId); }
      catch (error) { toast.error(error instanceof Error ? error.message : '参考图上传失败'); return; }
    }
    const payload: GeneratePayload = {
      prompt: productPrompt,
      negPrompt: taskParams.negPrompt,
      provider: taskParams.provider,
      model: taskParams.model,
      ...imageOutputChoices(selectedProvider, taskParams.model, taskParams),
      ...(isCustomRatio ? { customAspectRatio: taskParams.customAspectRatio } : { aspectRatio }),
      ...(referenceIds.length ? { referenceIds } : {}),
    };

    if (useUserStore.getState().userId !== userId || useGenerateStore.getState().activeTaskId !== activeTaskId) return;
    setSelectedResultIds(new Set()); setCompareResultIds(new Set());
    await submitWorkspaceBatch({userId, activeId:activeTaskId, params:taskParams, mode:taskMode,
      payload:{...payload,prompt:skill ? applySkillToPrompt(productPrompt,skill) : productPrompt}, label:productPrompt.slice(0,32), prompt:productPrompt });
  };

  const completedResults = results.filter(r => r.status === 'completed' && r.imageUrl);
  const completedIds = completedResults.map(r => r.id);
  const allSel = completedIds.length > 0 && completedIds.every(id => selectedResultIds.has(id));

  const toggleSel = (id: string) => setSelectedResultIds(cur => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setSelectedResultIds(allSel ? new Set() : new Set(completedIds));
  const toggleCompare = (id: string) => setCompareResultIds(cur => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const dlOne = (r: GenerateResult, i: number) => {
    const extension = r.imageUrl.match(/\.(png|jpe?g|webp)(?:[?#]|$)/i)?.[1] || 'png';
    const a = document.createElement('a'); a.href = r.imageUrl; a.download = `ai-${i + 1}-${r.id}.${extension}`; document.body.appendChild(a); a.click(); a.remove();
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
    setPreviewResult(current => current?.id === id ? { ...current, kept } : current);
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
    if (!sel.length) { toast.error('请先选择'); return; }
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
    try { useUserStore.getState().applyProfile(token, await getCurrentUser()); } catch { /* keep the last known quota */ }
  }, []);
  useEffect(() => { if (finished) void refreshQuota(); }, [finished, refreshQuota]);

  const refreshResults = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const owner = useUserStore.getState().userId;
    try {
      const targets = results.filter(item => !item.id.startsWith('pending-'));
      const settled = await Promise.allSettled(targets.map(async item => {
        const current = await getGenerateStatus(item.id);
        if (useUserStore.getState().userId !== owner) return;
        if (current.status === 'completed' || current.status === 'failed') updateTaskResult(activeTaskId, item.id, {
          status: current.status, imageUrl: current.imageUrl || item.imageUrl,
          thumbnailUrl: current.thumbnailUrl || item.thumbnailUrl, error: current.error || undefined,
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
      }));
      await refreshQuota();
      const failedCount = settled.filter(item => item.status === 'rejected').length;
      if (targets.length > 0 && failedCount === targets.length) {
        toast.error('批次刷新失败，请稍后重试');
      } else if (failedCount > 0) {
        toast(`部分结果刷新失败（${failedCount}/${targets.length}），其余已更新`);
      }
    } catch { toast.error('批次刷新失败，请稍后重试'); }
    finally { setRefreshing(false); }
  };

  const clearTask = () => {
    if (!activeTaskId) return;
    const hasP = results.some(r => r.status === 'pending');
    if (!window.confirm(hasP ? '清空界面记录（后台继续）？' : '清空当前任务？')) return;
    deleteTask(activeTaskId);
  };

  const remainingLabel = quota
    ? quota.site?.remaining === 0 ? '全站今日额度已用完' : '今日剩余 ' + Math.min(quota.remaining, quota.site?.remaining ?? quota.remaining) + ' 张'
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

  return (
    <div className={'product-studio' + (wideCanvas ? ' is-wide-canvas' : '')} data-backdrop={backdrop}>
      <section className={'product-form' + (draggingFile ? ' is-dragging' : '')} aria-label="商品出图设置"
        onPaste={handlePaste} onDragEnter={handleDragEnter} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
        <div className="studio-panel-head">
          <span className="studio-panel-title">
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>GPT 创作配置</span>
          </span>
          <span className={'studio-count-badge' + (references.length ? ' is-accent' : '')}>
            {references.length ? `${references.length}/${MAX_REFERENCE_IMAGES} 图` : (selectedIsGpt ? 'GPT-Image' : '批量模式')}
          </span>
        </div>

        <div className="product-form-scroll">
          {selectedIsGpt && (
            <div className="field">
              <div className="field-label">
                <span>GPT 电商快捷场景</span>
                <small>一键预设参数</small>
              </div>
              <div className="gpt-scene-strip" role="group" aria-label="GPT 电商快捷场景">
                {GPT_ECOMMERCE_PRESETS.map(preset => {
                  const isActive = activePresetId === preset.id;
                  const resolvedRatio = resolveGptPresetAspectRatio(preset, aspectRatios);
                  const badge = resolvedRatio && resolvedRatio !== preset.aspectRatio
                    ? preset.badge.replace(preset.aspectRatio, resolvedRatio)
                    : preset.badge;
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
            </div>
          )}

          <div className="field">
            <div className="field-label">
              <label htmlFor="product-prompt">商品卖点与画面要求</label>
              <span className="inline-flex items-center gap-2.5">
                <button
                  type="button"
                  className="text-link"
                  disabled={polishingPrompt || isGenerating}
                  onClick={() => void polishPrompt()}
                  title="调用语言大模型将简短商品描述扩写为高质感商业绘图提示词"
                >
                  {polishingPrompt ? <LoaderCircle size={13} className="animate-spin" /> : <Sparkles size={13} />}
                  {polishingPrompt ? '润色中…' : 'AI 润色'}
                </button>
                <button type="button" className="text-link" onClick={() => setPromptLibraryOpen(true)}><BookOpen size={13.5} />提示词库</button>
              </span>
            </div>
            <textarea id="product-prompt" aria-label="绘图提示词" ref={promptTextareaRef} rows={3} maxLength={32000} className="input-field product-prompt"
              placeholder="例如：米白色磨砂保温杯，保留杯身 Logo，柔和棚拍顶光，极简石膏台面构图，不加文字…"
              value={params.prompt} onChange={event => { setParams({ prompt: event.target.value }); requestAnimationFrame(resizePromptField); }} onInput={resizePromptField}
              onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); if (!isGenerating) void handleGenerate(); } }} />
            <p className="field-hint">围绕真实外观与场景描述；需要海报文字时请注明准确文案。</p>
          </div>

          <div className="field">
            <div className="field-label">
              <span className="inline-flex items-center gap-1.5">商品参考图<small className="tabular">{references.length} / {MAX_REFERENCE_IMAGES}</small></span>
              <button type="button" className="text-link" onClick={() => void pasteImageFromClipboard()} aria-label="粘贴商品图" title="从剪贴板粘贴"><ClipboardPaste size={13.5} />粘贴</button>
            </div>
            {references.length ? <div className="reference-grid">
              {references.map((image, index) => <div className="thumb reference-thumb" key={index}>
                <img src={image} alt={'参考图 ' + (index + 1)} />
                <span className="reference-thumb-num" aria-hidden="true">#{index + 1}</span>
                <button type="button" className="thumb-remove" onClick={() => applySourceImages(references.filter((_, position) => position !== index))} aria-label={'移除参考图 ' + (index + 1)}><X size={12} /></button>
              </div>)}
              {references.length < MAX_REFERENCE_IMAGES && <button type="button" className="reference-add" onClick={() => fileInputRef.current?.click()} aria-label="继续添加参考图"><Plus size={18} /></button>}
            </div> : <button type="button" className={'dropzone product-dropzone' + (draggingFile ? ' is-dragging' : '')} onClick={() => fileInputRef.current?.click()}>
              <span className="dropzone-icon"><ImagePlus size={18} /></span>
              <span className="product-dropzone-copy">
                <strong>{draggingFile ? '松开以添加商品图' : '上传商品参考图'}</strong>
                <small>点击、拖拽或粘贴 PNG / JPG / WebP · 最多 {MAX_REFERENCE_IMAGES} 张</small>
              </span>
            </button>}
          </div>

          {understandingAvailable && <div className="field">
            <label className={'understanding-toggle' + (understandingOn ? ' is-checked' : '')}>
              <span className="understanding-copy">
                <span className="understanding-title-row">
                  <strong>AI 需求识别</strong>
                  <em className="understanding-tag">多模态</em>
                </span>
                <small>先识图理解卖点并优化提示词，同时保留商品原貌生图</small>
              </span>
              <span className="understanding-switch">
                <input
                  type="checkbox"
                  checked={understandingOn}
                  disabled={isGenerating || understandingLoading}
                  onChange={event => { setUnderstandingOn(event.target.checked); setUnderstandingState(null); }}
                  aria-label="开启 AI 需求识别"
                />
                <span className="understanding-switch-thumb" aria-hidden="true" />
              </span>
            </label>
          </div>}

          {understanding && <div className="understanding-panel" role="status" aria-label="AI 需求识别结果">
            <div className="understanding-head">
              <strong>AI 已理解需求</strong>
              <button type="button" className="text-link" onClick={() => void recognize()} disabled={understandingLoading || isGenerating}>
                <RefreshCw size={13} />重新识别
              </button>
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
            <p className="understanding-line"><span>负向提示词</span>{understanding.negativePrompt}</p>
            <p className="field-hint">结果只读；点下方「按识别结果生成」直接出图，或先「重新识别」。</p>
          </div>}

          <div className="form-section">
            <div className="product-section-head">
              <p className="form-section-title">输出参数</p>
              <span className="product-section-meta tabular">{isCustomRatio ? (params.customAspectRatio || '自定义') : (aspectRatio || '1:1')} · {params.count} 张</span>
            </div>
            <div className="param-grid">
              <label className="field param-span-full"><span className="field-label">图片模型</span>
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
                  {!visibleProviders.length && <option value={JSON.stringify([params.provider, params.model])}>{modelsLoading ? '正在加载模型…' : modelsError ? '模型目录加载失败' : '暂无可用模型'}</option>}
                  {visibleProviders.map(provider => <optgroup key={provider.provider} label={provider.label || provider.provider}>{provider.models.map(model => <option key={model} value={JSON.stringify([provider.provider, model])}>{providerModelLabel(provider, model)} · {provider.label || provider.provider}</option>)}</optgroup>)}
                </ParamSelect>
                {hasGeminiProviders && (
                  <div className="gpt-gemini-hint">
                    <span>原生 4K、14 种超宽比例、思考规划与多轮改图已归口至 Gemini 专场</span>
                    {inRouter && <Link to="/gemini-studio"><Gem size={12} aria-hidden="true" />前往 Gemini 创意工坊</Link>}
                  </div>
                )}
              </label>
              {aspectRatios.length > 1 && (
                <div className="field param-span-full">
                  <span className="field-label">
                    <span>常用画幅速选</span>
                    <small>几何可视</small>
                  </span>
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
                          <span className="optical-ratio-frame" style={{ width: `${boxW}px`, height: `${boxH}px` }} aria-hidden="true" />
                          <span>{ratio}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <label className="field"><span className="field-label">画面比例</span>
                <ParamSelect block value={isCustomRatio ? 'custom' : aspectRatio || ''} onChange={value => setParams(value === 'custom' ? { aspectRatio: undefined, customAspectRatio: aspectRatio || '1:1' } : { aspectRatio: value as ImageAspectRatio, customAspectRatio: undefined })} ariaLabel="画面比例" disabled={!modelAvailable}>
                  {aspectRatios.map(ratio => <option key={ratio} value={ratio}>{ratio}</option>)}{supportsCustomRatio && <option value="custom">自定义比例</option>}
                </ParamSelect>
              </label>
              <label className="field"><span className="field-label">生成张数</span>
                <ParamSelect block value={String(params.count)} onChange={value => setParams({ count: Number(value) })} ariaLabel="数量">{[1, 2, 3, 4, 5, 6, 7, 8].map(count => <option key={count} value={count}>{count} 张</option>)}</ParamSelect>
              </label>
              <ImageOutputControls provider={selectedProvider} labels />
              {workspaceSkills.length > 0 && <label className="field param-span-full"><span className="field-label">创作 Skill</span>
                <ParamSelect block value={skillId} onChange={value => {
                  setSkillId(value); const skill = workspaceSkills.find(item => item.id === value);
                  if (skill?.defaultConfig.ratio && aspectRatios.includes(skill.defaultConfig.ratio)) setParams({ aspectRatio: skill.defaultConfig.ratio, customAspectRatio: undefined });
                  if (skill?.requiresReference && mode !== 'img2img') toast('「' + skill.name + '」需要参考图，请先上传商品图');
                }} ariaLabel="创作 Skill"><option value="">不使用 Skill</option>{workspaceSkills.map(skill => <option key={skill.id} value={skill.id}>{skill.name}</option>)}</ParamSelect>
              </label>}
            </div>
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
            {isCustomRatio && <div className="ratio-inputs is-block">
              <label>宽<input aria-label="自定义比例宽" aria-describedby="custom-ratio-hint" aria-invalid={!!customRatioError} type="number" inputMode="numeric" min={1} max={1000} step={1} value={customRatioWidth} onChange={event => setParams({ customAspectRatio: event.target.value + ':' + customRatioHeight })} /></label>
              <span aria-hidden="true">:</span>
              <label>高<input aria-label="自定义比例高" aria-describedby="custom-ratio-hint" aria-invalid={!!customRatioError} type="number" inputMode="numeric" min={1} max={1000} step={1} value={customRatioHeight} onChange={event => setParams({ customAspectRatio: customRatioWidth + ':' + event.target.value })} /></label>
            </div>}
            {isCustomRatio && <p id="custom-ratio-hint" role={customRatioError ? 'alert' : undefined} className={customRatioError ? 'field-error' : 'field-hint'}>{customRatioError || '填写宽 : 高，例如 21:9；支持 1:3 至 3:1。'}</p>}
          </div>
        </div>

        <footer className="product-form-footer">
          <span className="product-quota">{remainingLabel}</span>
          <button type="button" onClick={() => void handleGenerate()} disabled={isGenerating || understandingLoading || !modelAvailable || !!customRatioError || !params.prompt.trim()} aria-label={understandingLoading ? '正在识别需求' : isGenerating ? '任务处理中' : '生成图片'} className="btn-primary product-generate">
            {understandingLoading
              ? <><LoaderCircle size={15} className="animate-spin" />正在识别需求</>
              : isGenerating
                ? <><LoaderCircle size={15} className="animate-spin" />处理中</>
                : understanding
                  ? <><Wand2 size={15} />{'按识别结果生成 ' + params.count + ' 张'}</>
                  : <><Wand2 size={15} />{'生成 ' + params.count + ' 张图片'}</>}
          </button>
        </footer>
        <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" onChange={event => { const files = Array.from(event.target.files || []).filter(isAcceptedImageFile); if (files.length) void addImageFiles(files); event.target.value = ''; }} />
      </section>

      <section className="product-results" aria-label="生成批次">
        <header className="studio-panel-head product-results-header">
          <div className="product-results-heading">
            <h2 className="studio-panel-title">
              <Layers size={14} aria-hidden="true" />
              <span>生成批次</span>
            </h2>
            <span className="product-results-meta truncate">{results.length > 0
              ? `${activeTask?.name || '当前批次'} · ${finished}/${results.length} 完成${failed ? ' · ' + failed + ' 张失败' : ''}`
              : '图片按批次保存，可在历史批次中找回'}</span>
          </div>
          <div className="product-results-actions">
            <OpticalBackdropSwitch value={backdrop} onChange={setBackdrop} compact />
            <button
              type="button"
              className="btn-ghost btn-sm hidden md:inline-flex"
              onClick={() => setWideCanvas(v => !v)}
              title={wideCanvas ? '展开左侧创作配置栏' : '收起左侧配置栏，开启宽屏审片'}
            >
              {wideCanvas ? <PanelLeftOpen size={13} /> : <PanelLeftClose size={13} />}
              <span>{wideCanvas ? '展开配置' : '宽屏审片'}</span>
            </button>
            {results.length > 0 && <>
              <button type="button" className="btn-quiet btn-sm" onClick={() => createTask()}><Plus size={13} />新批次</button>
              <button type="button" className="btn-quiet btn-sm" onClick={clearTask}>清空</button>
            </>}
            <button type="button" className="btn-ghost btn-sm" onClick={() => setHistoryOpen(true)}><History size={13} />历史批次</button>
            <button type="button" className="btn-ghost btn-sm" disabled={refreshing} onClick={() => void refreshResults()}><RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />刷新</button>
          </div>
        </header>
        {results.length > 0 && (
          <div className="product-results-bar">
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
          </div>
        )}

        <div className="product-results-body">
          {results.length === 0 ? (
            <div className="studio-hero">
              <div className="studio-overview">
                <div className="studio-overview-head">
                  <span className="studio-overview-icon" aria-hidden="true"><Package size={15} /></span>
                  <h3>GPT 电商工坊</h3>
                  <span className="studio-engine-tag">{selectedIsGpt ? 'GPT-Image 原生' : '批量出图引擎'}</span>
                </div>
                <div className="studio-feature-list" aria-label="核心功能">
                  {selectedIsGpt ? (
                    <>
                      <span className="studio-feature-item">透明底免抠 PNG</span>
                      <span className="studio-feature-item">高保真锁商品</span>
                      <span className="studio-feature-item">最高 16 图融合</span>
                      <span className="studio-feature-item">1–8 张批量并发</span>
                      <span className="studio-feature-item">宽松审核防误拒</span>
                    </>
                  ) : (
                    <>
                      <span className="studio-feature-item">1–8 张批量并发</span>
                      <span className="studio-feature-item">多图参考精修</span>
                      <span className="studio-feature-item">批次对比与下载</span>
                    </>
                  )}
                </div>
              </div>

              <div className="studio-shortcuts">
                <div className="studio-shortcuts-head">
                  <span>快捷场景</span>
                  <small>点击一键填入参数与模板</small>
                </div>
                <div className="studio-hero-grid" role="group" aria-label="快速商品场景模板">
                  {GPT_ECOMMERCE_PRESETS.map(preset => {
                    const resolvedRatio = resolveGptPresetAspectRatio(preset, aspectRatios);
                    const badge = resolvedRatio && resolvedRatio !== preset.aspectRatio
                      ? preset.badge.replace(preset.aspectRatio, resolvedRatio)
                      : preset.badge;
                    return (
                    <button
                      key={preset.id}
                      type="button"
                      className="studio-hero-card"
                      title={preset.description}
                      onClick={() => applyGptPreset(preset, true)}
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
            </div>
          ) : (
            <div className="results-grid">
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
                  fallbackPrompt={params.prompt}
                />
              ))}
            </div>
          )}
        </div>
      </section>

      <Dialog open={historyOpen} onClose={() => setHistoryOpen(false)} title="历史批次" size="md">
        <div className="history-list">
          {[...tasks].reverse().map(task => {
            const cover = task.results.find(item => item.imageUrl);
            return <button type="button" key={task.id} onClick={() => { switchTask(task.id); setHistoryOpen(false); setSelectedResultIds(new Set()); setCompareResultIds(new Set()); }} className={'history-row' + (task.id === activeTaskId ? ' active' : '')}>
              {cover ? <img src={cover.thumbnailUrl || cover.imageUrl} alt="" /> : <span className="history-row-placeholder"><Package size={20} /></span>}
              <span className="history-row-text"><strong>{task.params.productName || task.name}</strong><small>{new Date(task.createdAt).toLocaleString('zh-CN')} · {task.results.length ? task.results.filter(item => item.status === 'completed').length + '/' + task.results.length + ' 已完成' : '草稿'}</small></span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>;
          })}
        </div>
      </Dialog>
      <AnimatePresence>
        {welcomeVisible && <AppleHelloOverlay userName={username || 'Creator'} onComplete={dismissWelcome} />}
      </AnimatePresence>
      <AnimatePresence>
        {promptLibraryOpen && <PromptLibraryDialog open={promptLibraryOpen} onClose={() => setPromptLibraryOpen(false)} onSelect={p => setParams({ prompt: p })} />}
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
        downloadName={previewResult ? `ai-${previewResult.id}.${previewResult.imageUrl.match(/\.(png|jpe?g|webp)(?:[?#]|$)/i)?.[1]?.toLowerCase() || 'png'}` : undefined}
        onClose={() => setPreviewResult(null)}
      />
    </div>
  );
}
