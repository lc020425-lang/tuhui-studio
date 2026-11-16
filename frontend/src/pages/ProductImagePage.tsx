import { GENERATION_SUBMISSION_RECOVERED, retryGenerationSubmission, submissionConfirmationPatch } from '../services/generationRecovery';
import { ImageOutputControls } from '../components/workspace/ImageOutputControls';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import {
  ChevronRight,
  History,
  ImagePlus,
  Plus,
  Package,
  BookOpen,
  ClipboardPaste,
  LoaderCircle,
  RefreshCw,
  Wand2,
  X,
} from 'lucide-react';
import { BatchSelectionBar, ResultCard } from '../components/workspace/ResultCard';
import { ParamSelect } from '../components/workspace/ParamSelect';
import { ImageLightbox } from '../components/common/ImageLightbox';
import { nextPollDelay } from '../utils/pollDelay';
import toast from 'react-hot-toast';
import { useGenerateStore, useUserStore, type GenerateResult } from '../store';
import { noticeGenerationFinished } from '../services/completionNotice';
import { imageOutputChoices, getGenerateStatus, getGenerationByIdempotencyKey, keepGeneratedImage, keepGeneratedImages, reportGenerationViewed, getImageModelProviders, getAgentSkills, providerModelLabel, getPublicSiteConfig, getCurrentUser, IMAGE_ASPECT_RATIOS, isCustomImageAspectRatio, getPromptOptions, understandProductRequest, type AgentSkillSummary, type ImageAspectRatio, type GeneratePayload, type ProductUnderstandingResult, type PublicProvider } from '../api';
import { createIdempotencyKey, isAmbiguousGenerationError, isGenerationSubmissionActive, submitGenerationWithIdempotency } from '../services/generationSubmission';
import { PromptLibraryDialog } from '../components/workspace/PromptLibraryDialog';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { Dialog } from '../components/common/Dialog';
import { AppleHelloOverlay } from '../components/auth/AppleHelloOverlay';
import { useTaskLocation } from '../hooks/useTaskLocation';

const MAX_IMG2IMG_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REFERENCE_IMAGES = 10;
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

function loadImage(dataUri: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('参考图合成失败'));
    image.src = dataUri;
  });
}

async function composeReferenceImages(images: string[]): Promise<string> {
  if (images.length <= 1) return images[0] || '';
  const loaded = await Promise.all(images.map(loadImage));
  const canvas = document.createElement('canvas');
  const columns = images.length > 4 ? 3 : 2;
  const cellSize = 640;
  const rows = Math.ceil(loaded.length / columns);
  canvas.width = columns * cellSize;
  canvas.height = rows * cellSize;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('参考图合成失败');
  context.fillStyle = '#f4f1eb';
  context.fillRect(0, 0, canvas.width, canvas.height);
  loaded.forEach((image, index) => {
    const scale = Math.min(cellSize / image.width, cellSize / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    const x = (index % columns) * cellSize + (cellSize - width) / 2;
    const y = Math.floor(index / columns) * cellSize + (cellSize - height) / 2;
    context.drawImage(image, x, y, width, height);
  });
  return canvas.toDataURL('image/jpeg', 0.9);
}

/** Same rule as the server's applySkillsToPrompt: the skill's compact constraint goes last, within 4000 chars. */
function applySkillToPrompt(prompt: string, skill: Pick<AgentSkillSummary, 'promptSuffix'>): string {
  const suffix = skill.promptSuffix.trim();
  if (!suffix) return prompt;
  const tail = `

${suffix}`;
  return `${prompt.slice(0, Math.max(0, 4000 - tail.length)).trimEnd()}${tail}`;
}

export function ProductImagePage() {
  useTaskLocation();
  const userId = useUserStore(state => state.userId);
  const {
    tasks, activeTaskId, params, mode, isGenerating, results,
    setParams, setMode, setTaskResults, updateTaskResult, setTaskStatus, pushHistory, deleteTask, createTask, switchTask,
  } = useGenerateStore();

  const [providers, setProviders] = useState<Provider[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState('');
  const [progress, setProgress] = useState(0);
  const [welcomeVisible, setWelcomeVisible] = useState(false);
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
  const [understanding, setUnderstanding] = useState<ProductUnderstandingResult | null>(null);
  const quota = useUserStore(state => state.quota);
  const references = params.sourceImages?.length ? params.sourceImages : params.sourceImage ? [params.sourceImage] : [];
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
    field.style.height = `${Math.max(132, Math.min(field.scrollHeight, 240))}px`;
  }, []);

  useEffect(() => {
    resizePromptField();
  }, [params.prompt, resizePromptField]);

  const activeTask = tasks.find(t => t.id === activeTaskId) || tasks[0];

  useEffect(() => {
    if (!userId || sessionStorage.getItem(`ai-draw-hello-seen:${useUserStore.getState().username || userId}`) === '1') return;
    setWelcomeVisible(true);
    sessionStorage.setItem(`ai-draw-hello-seen:${useUserStore.getState().username || userId}`, '1');
  }, [userId]);

  useEffect(() => {
    let disposed = false;
    Promise.all([getImageModelProviders(), getPublicSiteConfig().catch(() => ({} as Record<string, string>))])
      .then(([data, siteConfig]) => {
        if (disposed) return;
        setProviders(data);
        if (params.provider) return;
        const configured = data.find(p => p.provider === siteConfig.default_provider && p.models.includes(siteConfig.default_model));
        const fb = configured || data[0];
        if (fb) setParams({ provider: fb.provider, model: configured ? siteConfig.default_model : fb.models[0] || '' });
      })
      .catch(() => { if (!disposed) setModelsError('模型加载失败，请刷新重试'); })
      .finally(() => { if (!disposed) setModelsLoading(false); });
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    const onCatalog = () => {
      getImageModelProviders().then(data => { setProviders(data); setModelsError(''); }).catch(() => setModelsError('模型目录更新失败，请刷新重试'));
    };
    const unsub = subscribeProviderCatalogUpdates(onCatalog);
    return unsub;
  }, []);

  // Skills enabled for 对话生图 append their compact constraint to every prompt of the task.
  useEffect(() => {
    let disposed = false;
    getAgentSkills('workspace').then(items => { if (!disposed) setWorkspaceSkills(items); }).catch(() => undefined);
    return () => { disposed = true; };
  }, []);

  const visibleProviders = useMemo(() => providers
    .map(p => ({
      ...p,
      models: p.models.filter(m => mode === 'img2img' ? supportsImg2Img(p, m) : p.capabilities?.[m]?.textToImage !== false),
    }))
    .filter(p => p.models.length > 0), [mode, providers]);

  const selectedProvider = visibleProviders.find(p => p.provider === params.provider);
  const aspectRatios = selectedProvider?.aspectRatios?.[params.model] || IMAGE_ASPECT_RATIOS;
  const requestedRatio = params.aspectRatio || (params.width > params.height ? '16:9' : params.height > params.width ? '9:16' : '1:1');
  const aspectRatio = aspectRatios.includes(requestedRatio) ? requestedRatio : aspectRatios[0];
  const isCustomRatio = params.customAspectRatio !== undefined;
  const [customRatioWidth, customRatioHeight] = (params.customAspectRatio ?? '1:1').split(':');
  const customRatioError = isCustomRatio && !isCustomImageAspectRatio(params.customAspectRatio)
    ? '请输入 1–1000 的正整数，比例范围为 1:3 至 3:1' : '';
  const modelAvailable = Boolean(selectedProvider?.models.includes(params.model) && aspectRatio && !modelsError);
  const img2imgAvailable = useMemo(() => providers.some(p => p.models.some(m => supportsImg2Img(p, m))), [providers]);

  useEffect(() => {
    const prov = visibleProviders.find(p => p.provider === params.provider);
    const ok = !!prov?.models.includes(params.model);
    if ((!prov || !ok) && visibleProviders.length > 0) {
      const f = visibleProviders[0];
      setParams({ provider: f.provider, model: f.models[0] || '' });
    }
  }, [params.provider, params.model, visibleProviders, setParams]);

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
    catch (e: any) { toast.error(e?.message || '图片读取失败'); return null; }
  }, []);

  const addImageFiles = useCallback(async (files: File[]) => {
    const cur = (params.sourceImages?.length ? params.sourceImages : (params.sourceImage ? [params.sourceImage] : []));
    const room = MAX_REFERENCE_IMAGES - cur.length;
    if (room <= 0) { toast.error(`最多添加 ${MAX_REFERENCE_IMAGES} 张`); return; }
    const loaded = await Promise.all(files.slice(0, room).map(applyImageFile));
    const ok = loaded.filter((x): x is string => !!x);
    if (ok.length) applySourceImages([...cur, ...ok]);
  }, [applyImageFile, applySourceImages, params.sourceImage, params.sourceImages]);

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
  const watchedResultIds = useRef(new Set<string>());
  const reportedViewIds = useRef(new Set<string>());
  const reportView = useCallback((result: GenerateResult) => {
    if (!result.submittedAt || !watchedResultIds.current.has(result.id) || reportedViewIds.current.has(result.id)) return;
    reportedViewIds.current.add(result.id);
    void reportGenerationViewed(result.id, Date.now() - result.submittedAt).catch(() => undefined);
  }, []);

  // One polling loop owns all persisted tasks; submission never owns their lifetime.
  useEffect(() => {
    if (!userId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let polling = false;
    let pollRequested = false;
    const current = () => !disposed && useUserStore.getState().userId === userId;
    const poll = async () => {
      if (polling) return;
      polling = true;
      clearTimeout(timer);
      try {
        const pending = useGenerateStore.getState().tasks.flatMap(task => task.results
          .filter(result => result.status === 'pending')
          .map(result => ({ task, result })));
        for (const { task, result } of pending) {
          if (!current()) return;
          let generationId = result.id;
          try {
            if (generationId.startsWith('pending-')) {
              if (isGenerationSubmissionActive(result.idempotencyKey)) continue;
              if (!result.idempotencyKey) {
                updateTaskResult(task.id, generationId, { status: 'unconfirmed', error: '旧提交缺少查询编号，请先检查作品记录再重新提交。' });
                continue;
              }
              const recovered = await getGenerationByIdempotencyKey(result.idempotencyKey!);
              if (!current()) return;
              updateTaskResult(task.id, generationId, { id: recovered.id, error: undefined, retryPayload: undefined, needsReferenceImage: undefined, confirmationStartedAt: undefined });
              generationId = recovered.id;
            }
            watchedResultIds.current.add(generationId);
            const st = await getGenerateStatus(generationId);
            if (!current()) return;
            failures = 0;
            if (st.status === 'completed' && st.imageUrl) {
              if (result.phase !== 'download') {
                updateTaskResult(task.id, generationId, {
                  phase: 'download',
                  attempt: st.attempt,
                  timings: st.timings,
                  phaseStartedAt: null,
                  error: undefined,
                });
                await new Promise(resolve => setTimeout(resolve, 450));
                if (!current()) return;
              }
              updateTaskResult(task.id, generationId, { imageUrl: st.imageUrl, thumbnailUrl: st.thumbnailUrl || undefined, status: 'completed', phase: 'download', attempt: st.attempt, timings: st.timings, phaseStartedAt: null, error: undefined });
              pushHistory({ id: generationId, imageUrl: st.imageUrl, prompt: result.scenePrompt || task.params.prompt, createdAt: new Date().toISOString() });
              noticeGenerationFinished('completed', userId, result.idempotencyKey);
            } else if (st.status === 'failed' || st.status === 'needs_review') {
              updateTaskResult(task.id, generationId, { status: 'failed', error: st.error || '生成失败', phase: st.phase, attempt: st.attempt, timings: st.timings, phaseStartedAt: null });
              noticeGenerationFinished('failed', userId, result.idempotencyKey);
            } else {
              const waited = Date.now() - (result.submittedAt ?? Date.parse(task.createdAt));
              updateTaskResult(task.id, generationId, {
                phase: st.phase || 'request',
                attempt: st.attempt,
                timings: st.timings,
                phaseStartedAt: st.phaseStartedAt,
                ...(st.expectedMs ? { expectedMs: st.expectedMs } : {}),
                error: waited <= 120_000 ? undefined : '本次生成耗时较长，可离开页面，稍后查看',
              });
            }
          } catch (error: any) {
            if (!current()) return;
            failures += 1;
            const status = error?.response?.status;
            updateTaskResult(task.id, generationId, generationId.startsWith('pending-') ? submissionConfirmationPatch(result, task.createdAt) : { error: status === 404
              ? generationId.startsWith('pending-') ? '正在使用原幂等键确认提交结果，请勿重复提交' : '暂未找到任务，结果待确认，请勿重复提交'
              : status === 401 || status === 403
                ? '查询权限不可用，请检查登录状态'
                : '连接暂时中断，正在恢复查询；后台任务可能仍在执行' });
            if (status === 401) return;
          }
        }
      } finally {
        polling = false;
      }
      if (current()) {
        // Background tabs keep a short interval (browsers throttle it anyway) so a result
        // is ready the moment the user returns; returning also polls at once.
        const delay = pollRequested ? 0 : nextPollDelay({ failures, visibleMs: 2_000, hiddenMs: 5_000 });
        pollRequested = false;
        timer = setTimeout(() => void poll(), delay);
      }
    };
    const requestPoll = () => {
      if (polling) { pollRequested = true; return; }
      void poll();
    };
    const pollWhenVisible = () => { if (!document.hidden) requestPoll(); };
    window.addEventListener(GENERATION_SUBMISSION_RECOVERED, requestPoll);
    document.addEventListener('visibilitychange', pollWhenVisible);
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', pollWhenVisible);
      window.removeEventListener(GENERATION_SUBMISSION_RECOVERED, requestPoll);
    };
  }, [userId, updateTaskResult, pushHistory]);

  const submittingRef = useRef(false);
  const runUnderstanding = async (): Promise<ProductUnderstandingResult | null> => {
    const productImage = references[0];
    const requirement = params.prompt.trim();
    setUnderstandingLoading(true);
    try {
      return await understandProductRequest({ productImage, requirement });
    } catch {
      // 自动降级：识别不可用时不阻断生图，按原提示词继续
      toast('AI 需求识别暂不可用，已按原提示词生成');
      return null;
    } finally {
      setUnderstandingLoading(false);
    }
  };

  const handleGenerate = async () => {
    if (submittingRef.current || useGenerateStore.getState().isGenerating) return;
    submittingRef.current = true;
    try {
      const state = useGenerateStore.getState();
      const unconfirmed = state.results.filter(result => result.status === 'unconfirmed');
      if (unconfirmed.length) {
        if (unconfirmed.every(result => !result.idempotencyKey)) {
          toast.error('旧提交缺少查询编号，请先核对作品记录，再新建任务。');
          return;
        }
        await Promise.all(unconfirmed.map(result => retryGenerationSubmission(state.activeTaskId, result.id, providers, composeReferenceImages)));
        return;
      }

      if (understanding) {
        // 已识别：用只读结果里的提示词，并把商品图作为图生图输入
        await submitGeneration({ prompt: understanding.prompt, negativePrompt: understanding.negativePrompt, sourceImage: references[0] });
        setUnderstanding(null);
        return;
      }
      if (understandingOn && understandingAvailable) {
        // 前置条件不满足时直接提示，不进入降级路径
        if (!references[0]) { toast.error('AI 需求识别需要先上传商品图'); return; }
        if (!params.prompt.trim()) { toast.error('请先填写商品卖点与画面要求'); return; }
        const recognized = await runUnderstanding();
        if (recognized) { setUnderstanding(recognized); return; }
      }
      await submitGeneration();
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
    if (productPrompt.length > 4000) { toast.error('商品信息与画面要求超过 4000 字，请精简后再生成'); return; }
    const taskMode = overrideImage ? 'img2img' : mode;
    const skill = workspaceSkills.find(item => item.id === skillId);
    if (skill?.requiresReference && taskMode !== 'img2img') { toast.error(`Skill「${skill.name}」需要先上传参考图`); return; }
    const refs = taskParams.sourceImages?.length ? taskParams.sourceImages : (taskParams.sourceImage ? [taskParams.sourceImage] : []);
    let composed = overrideImage ?? refs[0];
    if (!overrideImage && taskMode === 'img2img' && refs.length > 1) {
      try { composed = await composeReferenceImages(refs); } catch (e: any) { toast.error(e?.message || '参考图合成失败'); return; }
    }
    const payload: GeneratePayload = {
      prompt: productPrompt,
      negPrompt: taskParams.negPrompt,
      provider: taskParams.provider,
      model: taskParams.model,
      ...imageOutputChoices(selectedProvider, taskParams.model, taskParams),
      ...(isCustomRatio ? { customAspectRatio: taskParams.customAspectRatio } : { aspectRatio }),
      ...(taskMode === 'img2img' ? { sourceImage: composed } : {}),
    };

    if (useUserStore.getState().userId !== userId || useGenerateStore.getState().activeTaskId !== activeTaskId) return;
    const taskId = results.length ? createTask(productPrompt.slice(0, 32)) : activeTaskId;
    setParams(taskParams);
    if (taskId !== activeTaskId) setMode(taskMode);
    const submittedPayload: GeneratePayload = { ...payload, prompt: skill ? applySkillToPrompt(productPrompt, skill) : productPrompt, style: 'default' };
    const ids = Array.from({ length: taskParams.count ?? 1 }, (_, index) => 'pending-' + Date.now() + '-' + index);
    const submittedAt = Date.now();
    const idempotencyKeys = ids.map(() => createIdempotencyKey());
    setTaskResults(taskId, ids.map((id, index) => ({
      idempotencyKey: idempotencyKeys[index],
      retryPayload: submittedPayload,
      needsReferenceImage: Boolean(submittedPayload.sourceImage),
      id,
      imageUrl: '',
      submittedAt,
      status: 'pending' as const,
      scenePrompt: productPrompt,
    })));
    setTaskStatus(taskId, 'generating');
    setSelectedResultIds(new Set());
    setCompareResultIds(new Set());

    await Promise.all(ids.map(async (cid, index) => {
      const scenePrompt = productPrompt;
      try {
        const sub = await submitGenerationWithIdempotency(submittedPayload, idempotencyKeys[index], () => { if (useUserStore.getState().userId !== userId) throw new DOMException('登录账号已切换', 'AbortError'); });
        if (useUserStore.getState().userId !== userId) return;
        updateTaskResult(taskId, cid, { id: sub.id, status: 'pending', error: undefined, scenePrompt, retryPayload: undefined, needsReferenceImage: undefined, confirmationStartedAt: undefined });
      } catch (e: any) {
        if (useUserStore.getState().userId !== userId) return;
        const rejected = !isAmbiguousGenerationError(e);
        updateTaskResult(taskId, cid, { status: rejected ? 'failed' : 'pending', confirmationStartedAt: rejected ? undefined : Date.now(), error: rejected ? (e?.message || '提交被拒绝') : '提交结果待确认，正在使用原幂等键查询，请勿重复提交', scenePrompt });
      }
    }));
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
    const sel = completedResults.filter(r => selectedResultIds.has(r.id));
    if (!sel.length) { toast.error('请先选择'); return; }
    sel.forEach((r, i) => dlOne(r, i));
    toast.success(`已开始下载 ${sel.length} 张`);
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

  const finished = results.filter(r => r.status === 'completed' || r.status === 'failed').length;
  const unconfirmedCount = results.filter(r => r.status === 'unconfirmed').length;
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
      await Promise.all(results.filter(item => !item.id.startsWith('pending-')).map(async item => {
        const current = await getGenerateStatus(item.id);
        if (useUserStore.getState().userId !== owner) return;
        if (current.status === 'completed' || current.status === 'failed') updateTaskResult(activeTaskId, item.id, {
          status: current.status, imageUrl: current.imageUrl || item.imageUrl,
          thumbnailUrl: current.thumbnailUrl || item.thumbnailUrl, error: current.error || undefined,
        });
      }));
      await refreshQuota();
    } catch { toast.error('批次刷新失败，请稍后重试'); }
    finally { setRefreshing(false); }
  };

  const clearTask = () => {
    if (!activeTaskId) return;
    const hasP = results.some(r => r.status === 'pending' || r.status === 'unconfirmed');
    if (!window.confirm(hasP ? '清空界面记录（后台继续）？' : '清空当前任务？')) return;
    deleteTask(activeTaskId);
  };

  const remainingLabel = quota
    ? quota.site?.remaining === 0 ? '全站今日额度已用完' : '今日剩余 ' + Math.min(quota.remaining, quota.site?.remaining ?? quota.remaining) + ' 张'
    : '额度以账户设置为准';
  const placeholderRatio = isCustomRatio ? params.customAspectRatio : aspectRatio;

  return (
    <div className="product-studio">
      <section className={'product-form' + (draggingFile ? ' is-dragging' : '')} aria-label="商品出图设置"
        onPaste={handlePaste} onDragEnter={handleDragEnter} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
        <div className="product-form-scroll">
          <div className="field">
            <div className="field-label"><label htmlFor="product-prompt">商品卖点与画面要求</label><button type="button" className="text-link" onClick={() => setPromptLibraryOpen(true)}><BookOpen size={14} />提示词库</button></div>
            <textarea id="product-prompt" aria-label="绘图提示词" ref={promptTextareaRef} rows={5} maxLength={3600} className="input-field product-prompt"
              placeholder="例如：米白色磨砂保温杯，保留杯身 Logo。突出磨砂质感，光线柔和，画面不加文字。也可以补充品牌色、使用场景和需要避开的元素。"
              value={params.prompt} onChange={event => { setParams({ prompt: event.target.value }); requestAnimationFrame(resizePromptField); }} onInput={resizePromptField}
              onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); if (!isGenerating) void handleGenerate(); } }} />
            <p className="field-hint">以产品原貌为准，只填写真实卖点；需要海报文案时，请提供准确文字。</p>
          </div>

          <div className="field">
            <div className="field-label"><span>商品参考图</span><small className="tabular">{references.length} / {MAX_REFERENCE_IMAGES}</small></div>
            {references.length ? <div className="reference-grid">
              {references.map((image, index) => <div className="thumb reference-thumb" key={index}>
                <img src={image} alt={'参考图 ' + (index + 1)} />
                <button type="button" className="thumb-remove" onClick={() => applySourceImages(references.filter((_, position) => position !== index))} aria-label={'移除参考图 ' + (index + 1)}><X size={12} /></button>
              </div>)}
              {references.length < MAX_REFERENCE_IMAGES && <button type="button" className="reference-add" onClick={() => fileInputRef.current?.click()} aria-label="继续添加参考图"><Plus size={20} /></button>}
            </div> : <button type="button" className={'dropzone' + (draggingFile ? ' is-dragging' : '')} onClick={() => fileInputRef.current?.click()}>
              <span className="dropzone-icon"><ImagePlus size={20} /></span>
              <strong>{draggingFile ? '松开以添加商品图' : '上传商品图'}</strong>
              <small>点击、拖拽或粘贴 PNG / JPG / WebP</small>
            </button>}
            <div className="field-hint flex items-center justify-between gap-3">
              <span>先放商品原图，再补充细节图</span>
              <button type="button" className="text-link" onClick={() => void pasteImageFromClipboard()} aria-label="粘贴商品图" title="从剪贴板粘贴"><ClipboardPaste size={14} />粘贴</button>
            </div>
          </div>

          {understandingAvailable && <div className="field">
            <label className="understanding-toggle">
              <input
                type="checkbox"
                checked={understandingOn}
                disabled={isGenerating || understandingLoading}
                onChange={event => { setUnderstandingOn(event.target.checked); setUnderstanding(null); }}
                aria-label="开启 AI 需求识别"
              />
              <span>
                <strong>AI 需求识别</strong>
                <small>先用多模态模型看图并理解需求，再按优化后的提示词生图；商品图会作为图生图输入保留原貌。</small>
              </span>
            </label>
          </div>}

          <div className="form-section">
            <p className="form-section-title">输出设置</p>
            <div className="param-grid">
              <label className="field param-span-2"><span className="field-label">图片模型</span>
                <ParamSelect block value={JSON.stringify([params.provider, params.model])} onChange={value => { const [provider, model] = JSON.parse(value) as [string, string]; setParams({ provider, model }); }} ariaLabel="模型与供应商" disabled={!visibleProviders.length}>
                  {!visibleProviders.length && <option value={JSON.stringify([params.provider, params.model])}>{modelsLoading ? '正在加载模型…' : '暂无可用模型'}</option>}
                  {visibleProviders.map(provider => <optgroup key={provider.provider} label={provider.label || provider.provider}>{provider.models.map(model => <option key={model} value={JSON.stringify([provider.provider, model])}>{providerModelLabel(provider, model)} · {provider.label || provider.provider}</option>)}</optgroup>)}
                </ParamSelect>
              </label>
              <label className="field"><span className="field-label">画面比例</span>
                <ParamSelect block value={isCustomRatio ? 'custom' : aspectRatio || ''} onChange={value => setParams(value === 'custom' ? { aspectRatio: undefined, customAspectRatio: aspectRatio || '1:1' } : { aspectRatio: value as ImageAspectRatio, customAspectRatio: undefined })} ariaLabel="画面比例" disabled={!modelAvailable}>
                  {aspectRatios.map(ratio => <option key={ratio} value={ratio}>{ratio}</option>)}<option value="custom">自定义比例</option>
                </ParamSelect>
              </label>
              <label className="field"><span className="field-label">生成张数</span>
                <ParamSelect block value={String(params.count)} onChange={value => setParams({ count: Number(value) })} ariaLabel="数量">{[1, 2, 3, 4, 5, 6, 7, 8].map(count => <option key={count} value={count}>{count}</option>)}</ParamSelect>
              </label>
              <ImageOutputControls provider={selectedProvider} labels />
              {workspaceSkills.length > 0 && <label className="field param-span-2"><span className="field-label">创作 Skill</span>
                <ParamSelect block value={skillId} onChange={value => {
                  setSkillId(value); const skill = workspaceSkills.find(item => item.id === value);
                  if (skill?.defaultConfig.ratio && aspectRatios.includes(skill.defaultConfig.ratio)) setParams({ aspectRatio: skill.defaultConfig.ratio, customAspectRatio: undefined });
                  if (skill?.requiresReference && mode !== 'img2img') toast('「' + skill.name + '」需要参考图，请先上传商品图');
                }} ariaLabel="创作 Skill"><option value="">不使用 Skill</option>{workspaceSkills.map(skill => <option key={skill.id} value={skill.id}>{skill.name}</option>)}</ParamSelect>
              </label>}
            </div>
            {modelsError && <p role="alert" className="field-error">{modelsError}</p>}
            {isCustomRatio && <div className="ratio-inputs is-block">
              <label>宽<input aria-label="自定义比例宽" aria-describedby="custom-ratio-hint" aria-invalid={!!customRatioError} type="number" inputMode="numeric" min={1} max={1000} step={1} value={customRatioWidth} onChange={event => setParams({ customAspectRatio: event.target.value + ':' + customRatioHeight })} /></label>
              <span aria-hidden="true">:</span>
              <label>高<input aria-label="自定义比例高" aria-describedby="custom-ratio-hint" aria-invalid={!!customRatioError} type="number" inputMode="numeric" min={1} max={1000} step={1} value={customRatioHeight} onChange={event => setParams({ customAspectRatio: customRatioWidth + ':' + event.target.value })} /></label>
            </div>}
            {isCustomRatio && <p id="custom-ratio-hint" role={customRatioError ? 'alert' : undefined} className={customRatioError ? 'field-error' : 'field-hint'}>{customRatioError || '填写宽 : 高，例如 21:9；支持 1:3 至 3:1。'}</p>}
          </div>
        </div>

        {understanding && <div className="understanding-panel" role="status" aria-label="AI 需求识别结果">
          <div className="understanding-head">
            <strong>AI 已理解需求</strong>
            <button type="button" className="text-link" onClick={() => { setUnderstanding(null); void handleGenerate(); }} disabled={understandingLoading || isGenerating}>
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

        <footer className="product-form-footer">
          <span className="product-quota">{remainingLabel}</span>
          <button type="button" onClick={() => void handleGenerate()} disabled={isGenerating || understandingLoading || !modelAvailable || !!customRatioError || !params.prompt.trim()} aria-label={understandingLoading ? '正在识别需求' : isGenerating ? '任务处理中' : '生成图片'} className="btn-primary btn-lg product-generate">
            {understandingLoading
              ? <><LoaderCircle size={16} className="animate-spin" />正在识别需求</>
              : isGenerating
                ? <><LoaderCircle size={16} className="animate-spin" />处理中</>
                : understanding
                  ? <><Wand2 size={16} />{'按识别结果生成 ' + params.count + ' 张'}</>
                  : <><Wand2 size={16} />{unconfirmedCount ? '重试未确认提交' : '生成 ' + params.count + ' 张图片'}</>}
          </button>
        </footer>
        <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" onChange={event => { const files = Array.from(event.target.files || []).filter(isAcceptedImageFile); if (files.length) void addImageFiles(files); event.target.value = ''; }} />
      </section>

      <section className="product-results" aria-label="生成批次">
        <header className="product-results-header">
          <div className="min-w-0">
            <h2 className="panel-title">生成批次</h2>
            <p className="panel-subtitle truncate">{results.length > 0
              ? `${activeTask?.name || '当前批次'} · ${finished}/${results.length} 完成${unconfirmedCount ? ' · ' + unconfirmedCount + ' 张提交待确认' : ''}${failed ? ' · ' + failed + ' 张失败' : ''}`
              : '图片按批次保存，可在历史批次中找回'}</p>
          </div>
          <div className="product-results-actions">
            {results.length > 0 && <>
              <button type="button" className="btn-quiet btn-sm" onClick={() => createTask()}><Plus size={14} />新批次</button>
              <button type="button" className="btn-quiet btn-sm" onClick={clearTask}>清空</button>
            </>}
            <button type="button" className="btn-ghost btn-sm" onClick={() => setHistoryOpen(true)}><History size={14} />历史批次</button>
            <button type="button" className="btn-ghost btn-sm" disabled={refreshing} onClick={() => void refreshResults()}><RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />刷新</button>
          </div>
        </header>
        {results.length > 0 && (
          <div className="product-results-bar">
            <BatchSelectionBar allSelected={allSel} selectedCount={selectedResultIds.size} selectableCount={completedIds.length}
              onToggleAll={toggleAll} onKeep={() => void keepBatch()} onDownload={dlBatch} />
          </div>
        )}

        <div className="product-results-body">
          {results.length === 0 ? (
            <div className="empty-state h-full">
              <span className="empty-state-icon"><Package size={20} strokeWidth={1.6} /></span>
              <p className="empty-state-title">还没有生成结果</p>
              <p className="empty-state-text">填写商品信息后开始生成，图片会按批次保存在这里。</p>
            </div>
          ) : (
            <div className="results-grid">
              {results.map((result, index) => (
                <ResultCard
                  key={result.id}
                  result={result}
                onRetrySubmission={() => void retryGenerationSubmission(activeTaskId, result.id, providers, composeReferenceImages)}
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
                  placeholderRatio={placeholderRatio}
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
        {welcomeVisible && <AppleHelloOverlay userName={useUserStore.getState().username || 'Creator'} onComplete={() => setWelcomeVisible(false)} />}
      </AnimatePresence>
      <AnimatePresence>
        {promptLibraryOpen && <PromptLibraryDialog open={promptLibraryOpen} onClose={() => setPromptLibraryOpen(false)} onSelect={p => setParams({ prompt: p })} />}
      </AnimatePresence>
      <ImageLightbox
        src={previewResult?.imageUrl}
        alt={previewResult?.scenePrompt || '生成结果'}
        title={previewResult?.scenePrompt || params.prompt}
        label="查看大图"
        downloadName={previewResult ? `ai-${previewResult.id}.png` : undefined}
        onClose={() => setPreviewResult(null)}
      />
    </div>
  );
}
