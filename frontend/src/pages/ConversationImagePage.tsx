import { ImageOutputControls } from '../components/workspace/ImageOutputControls';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import {
  ArrowRight,
  ArrowUp,
  BookOpen,
  ClipboardPaste,
  Bookmark,
  ImagePlus,
  Layers,
  LoaderCircle,
  Sparkles,
  Sun,
  Wand2,
  X,
} from 'lucide-react';
import { BatchSelectionBar, ResultCard } from '../components/workspace/ResultCard';
import { ParamSelect } from '../components/workspace/ParamSelect';
import { ImageLightbox } from '../components/common/ImageLightbox';
import { nextPollDelay } from '../utils/pollDelay';
import toast from 'react-hot-toast';
import { useGenerateStore, useUserStore, type GenerateResult } from '../store';
import { noticeGenerationFinished, requestCompletionNotices } from '../services/completionNotice';
import { imageOutputChoices, getGenerateStatus, getGenerationByIdempotencyKey, getCurrentUser, providerModelLabel, keepGeneratedImage, keepGeneratedImages, reportGenerationViewed, getImageModelProviders, getPublicSiteConfig, IMAGE_ASPECT_RATIOS, isCustomImageAspectRatio, type ImageAspectRatio, type GeneratePayload, type PublicProvider } from '../api';
import { createIdempotencyKey, isAmbiguousGenerationError, submitGenerationWithIdempotency } from '../services/generationSubmission';
import { PromptLibraryDialog } from '../components/workspace/PromptLibraryDialog';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { AppleHelloOverlay } from '../components/auth/AppleHelloOverlay';
import { useTaskLocation } from '../hooks/useTaskLocation';
import { downloadWorkspaceSelection } from '../hooks/useWorkspaceBatchActions';

const MAX_IMG2IMG_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REFERENCE_IMAGES = 10;
const ACCEPTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
type Provider = PublicProvider;

const STARTER_PRESETS: Array<{
  id: string;
  title: string;
  tag: string;
  ratio: ImageAspectRatio;
  prompt: string;
  icon: 'layers' | 'sun' | 'sparkles';
}> = [
  {
    id: 'white-studio',
    title: '电商白底精修',
    tag: '1:1 主图',
    ratio: '1:1',
    icon: 'layers',
    prompt: '将商品置于纯白无缝商业棚拍背景，保留真实材质纹理与自然接触投影，轮廓清晰，无多余文字',
  },
  {
    id: 'lifestyle-scene',
    title: '自然光场景图',
    tag: '4:5 氛围',
    ratio: '4:5',
    icon: 'sun',
    prompt: '将产品摆放在清晨温润木质桌面旁，窗边柔和自然光斑与浅景深虚化，干净高级生活方式商业摄影',
  },
  {
    id: 'minimal-podium',
    title: '极简几何陈列',
    tag: '3:4 海报',
    ratio: '3:4',
    icon: 'sparkles',
    prompt: '极简建筑石膏立体台面与细腻微光泽金属装饰搭配陈列，柔和棚拍顶光，大片级商品静物构图',
  },
];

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

export function ConversationImagePage() {
  useTaskLocation();
  const userId = useUserStore(state => state.userId);
  const {
    tasks, activeTaskId, params, mode, isGenerating, results,
    setParams, setMode, setTaskResults, updateTaskResult, setTaskStatus, pushHistory, deleteTask, createTask,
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
  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);
  const composerFooterRef = useRef<HTMLElement>(null);
  const dragCounterRef = useRef(0);

  useEffect(() => {
    const footer = composerFooterRef.current;
    if (!footer) return;
    const update = () => document.documentElement.style.setProperty('--workspace-composer-height', `${footer.getBoundingClientRect().height}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(footer);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('--workspace-composer-height');
    };
  }, []);
  const resizePromptField = useCallback(() => {
    const field = promptTextareaRef.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, 280)}px`;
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

  const handleComposerPaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => { handlePaste(e as any); }, [handlePaste]);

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
    const current = () => !disposed && useUserStore.getState().userId === userId;
    const poll = async () => {
      if (polling) return;
      polling = true;
      clearTimeout(timer);
      try {
        const pending = useGenerateStore.getState().tasks.flatMap(task => task.results
          .filter(result => result.status === 'pending' && (!result.id.startsWith('pending-') || result.idempotencyKey))
          .map(result => ({ task, result })));
        for (const { task, result } of pending) {
          if (!current()) return;
          let generationId = result.id;
          try {
            if (generationId.startsWith('pending-')) {
              const recovered = await getGenerationByIdempotencyKey(result.idempotencyKey!);
              if (!current()) return;
              updateTaskResult(task.id, generationId, { id: recovered.id, error: undefined });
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
              noticeGenerationFinished('completed');
            } else if (st.status === 'failed') {
              updateTaskResult(task.id, generationId, { status: 'failed', error: st.error || '生成失败', phase: st.phase, attempt: st.attempt, timings: st.timings, phaseStartedAt: null });
              noticeGenerationFinished('failed');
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
            updateTaskResult(task.id, generationId, { error: status === 404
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
        const delay = nextPollDelay({ failures, visibleMs: 2_000, hiddenMs: 5_000 });
        timer = setTimeout(() => void poll(), delay);
      }
    };
    const pollWhenVisible = () => { if (!document.hidden) void poll(); };
    document.addEventListener('visibilitychange', pollWhenVisible);
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', pollWhenVisible);
    };
  }, [userId, updateTaskResult, pushHistory]);

  const submittingRef = useRef(false);
  const handleGenerate = async () => {
    if (submittingRef.current || useGenerateStore.getState().isGenerating) return;
    submittingRef.current = true;
    // Still inside the click, so browsers allow the one-time notification prompt.
    requestCompletionNotices();
    try { await submitGeneration(); } finally { submittingRef.current = false; }
  };

  const submitGeneration = async () => {
    if (!params.prompt.trim()) { toast.error('请输入提示词'); return; }
    if (!modelAvailable) { toast.error('请先选择可用模型，或联系管理员配置'); return; }
    if (customRatioError) { toast.error(customRatioError); return; }
    if (mode === 'img2img' && !(params.sourceImages?.length || params.sourceImage)) { toast.error('图生图请先上传参考图'); return; }

    const sourceTaskId = activeTaskId;
    const taskParams = { ...params };
    const taskMode = mode;
    const refs = taskParams.sourceImages?.length ? taskParams.sourceImages : (taskParams.sourceImage ? [taskParams.sourceImage] : []);
    let composed = refs[0];
    if (taskMode === 'img2img' && refs.length > 1) {
      try { composed = await composeReferenceImages(refs); } catch (e: any) { toast.error(e?.message || '参考图合成失败'); return; }
    }
    const payload: GeneratePayload = {
      prompt: taskParams.prompt,
      negPrompt: taskParams.negPrompt,
      provider: taskParams.provider,
      model: taskParams.model,
      ...imageOutputChoices(selectedProvider, taskParams.model, taskParams),
      ...(isCustomRatio ? { customAspectRatio: taskParams.customAspectRatio } : { aspectRatio }),
      ...(taskMode === 'img2img'
        ? {
            sourceImage: composed,
            ...(refs.length > 1 ? { sourceImages: refs } : {}),
          }
        : {}),
    };

    if (useUserStore.getState().userId !== userId || useGenerateStore.getState().activeTaskId !== sourceTaskId) return;
    const taskId = results.length ? createTask(taskParams.prompt.trim().slice(0, 24) || '新对话') : sourceTaskId;
    if (taskId !== sourceTaskId) { setParams(taskParams); setMode(taskMode); }
    const ids = Array.from({ length: taskParams.count ?? 1 }, (_, index) => `pending-${Date.now()}-${index}`);
    const submittedAt = Date.now();
    const idempotencyKeys = ids.map(() => createIdempotencyKey());
    setTaskResults(taskId, ids.map((id, index) => ({
      idempotencyKey: idempotencyKeys[index],
      id,
      imageUrl: '',
      submittedAt,
      status: 'pending' as const,
      scenePrompt: taskParams.prompt,
    })));
    setTaskStatus(taskId, 'generating');
    setSelectedResultIds(new Set());
    setCompareResultIds(new Set());

    await Promise.all(ids.map(async (cid, index) => {
      const scenePrompt = taskParams.prompt;
      try {
        const sub = await submitGenerationWithIdempotency({
          ...payload,
          prompt: scenePrompt,
          negPrompt: taskParams.negPrompt,
          style: 'default',
        }, idempotencyKeys[index], () => { if (useUserStore.getState().userId !== userId) throw new DOMException('登录账号已切换', 'AbortError'); });
        if (useUserStore.getState().userId !== userId) return;
        updateTaskResult(taskId, cid, { id: sub.id, status: 'pending', error: undefined, scenePrompt });
      } catch (e: any) {
        if (useUserStore.getState().userId !== userId) return;
        const rejected = !isAmbiguousGenerationError(e);
        updateTaskResult(taskId, cid, { status: rejected ? 'failed' : 'pending', error: rejected ? (e?.message || '提交被拒绝') : '提交结果待确认，正在使用原幂等键查询，请勿重复提交', scenePrompt });
      }
    }));
    const token = useUserStore.getState().token;
    if (token && useUserStore.getState().userId === userId) {
      void getCurrentUser().then(profile => useUserStore.getState().applyProfile(token, profile)).catch(() => undefined);
    }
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
      toast.success(saved.kept ? '已保存作品' : '已取消保存');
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

  const clearTask = () => {
    if (!activeTaskId) return;
    const hasP = results.some(r => r.status === 'pending');
    if (!window.confirm(hasP ? '清空界面记录（后台继续）？' : '清空当前任务？')) return;
    deleteTask(activeTaskId);
  };

  const sourceImages = params.sourceImages?.length ? params.sourceImages : (params.sourceImage ? [params.sourceImage] : []);
  const placeholderRatio = isCustomRatio ? params.customAspectRatio : aspectRatio;

  return (
    <div className={'studio' + (draggingFile ? ' is-dragging' : '')}
      onPaste={handlePaste} onDragEnter={handleDragEnter} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
      {results.length > 0 && (
        <div className="results-toolbar">
          <div className="results-toolbar-info">
            <strong className="results-toolbar-title" title={activeTask?.name}>{activeTask?.name || '新对话'}</strong>
            <span className="badge tabular">{finished}/{results.length} 完成</span>
            {failed > 0 && <span className="badge badge-danger">{failed} 张失败</span>}
          </div>
          <BatchSelectionBar allSelected={allSel} selectedCount={selectedResultIds.size} selectableCount={completedIds.length}
            onToggleAll={toggleAll} onKeep={() => void keepBatch()} onDownload={dlBatch} />
          <button type="button" onClick={clearTask} className="btn-quiet btn-sm">清空</button>
        </div>
      )}

      <div className="results-canvas">
        {results.length === 0 ? (
          <div className="studio-empty">
            <span className="empty-state-icon"><Wand2 size={22} /></span>
            <span className="studio-hero-badge">创作工作台 · 支持文本生图与多图融合重绘</span>
            <h2 className="empty-state-title">描述想法，让画面成形</h2>
            <p className="empty-state-text">输入画面描述，或添加参考图开始重绘。选择模型、画幅、清晰度和画质，按自己的需求生成。</p>

            <div className="studio-starter-grid" aria-label="灵感模板">
              {STARTER_PRESETS.map(preset => {
                const Icon = preset.icon === 'layers' ? Layers : preset.icon === 'sun' ? Sun : Sparkles;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className="studio-starter-card"
                    onClick={() => {
                      const nextRatio = aspectRatios.includes(preset.ratio) ? preset.ratio : aspectRatio;
                      setParams({
                        prompt: preset.prompt,
                        ...(nextRatio ? { aspectRatio: nextRatio, customAspectRatio: undefined } : {}),
                      });
                      requestAnimationFrame(() => {
                        resizePromptField();
                        promptTextareaRef.current?.focus();
                      });
                    }}
                  >
                    <div className="studio-starter-head">
                      <span className="studio-starter-icon" aria-hidden="true"><Icon size={15} /></span>
                      <span className="studio-starter-tag">{preset.tag}</span>
                    </div>
                    <div>
                      <p className="studio-starter-title">{preset.title}</p>
                      <p className="studio-starter-desc">{preset.prompt}</p>
                    </div>
                    <span className="studio-starter-cta">
                      <span>一键填入提示词</span>
                      <ArrowRight size={12} aria-hidden="true" />
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                className="studio-starter-card"
                onClick={() => fileInputRef.current?.click()}
              >
                <div className="studio-starter-head">
                  <span className="studio-starter-icon" aria-hidden="true"><ImagePlus size={15} /></span>
                  <span className="studio-starter-tag">最多 {MAX_REFERENCE_IMAGES} 张</span>
                </div>
                <div>
                  <p className="studio-starter-title">参考图融合重绘</p>
                  <p className="studio-starter-desc">上传产品原图或构图参考，保持外观特征进行换景、换光或风格重绘。</p>
                </div>
                <span className="studio-starter-cta">
                  <span>选择本地图片</span>
                  <ArrowRight size={12} aria-hidden="true" />
                </span>
              </button>
            </div>

            <div className="studio-empty-tips">
              <button
                type="button"
                onClick={() => setPromptLibraryOpen(true)}
                className="chip"
              >
                <BookOpen size={12} aria-hidden="true" />
                <span>浏览提示词库</span>
              </button>
              <span><span className="kbd">Enter</span>生成</span>
              <span><span className="kbd">Shift</span>+<span className="kbd">Enter</span>换行</span>
              <span><ImagePlus size={13} />拖入或粘贴参考图</span>
              <span><Bookmark size={13} />喜欢的结果可以保存到作品记录</span>
            </div>
          </div>
        ) : (
          <div className="results-grid">
            {results.map((result, index) => (
              <ResultCard
                key={result.id}
                result={result}
                index={index}
                selected={selectedResultIds.has(result.id)}
                onToggleSelect={() => toggleSel(result.id)}
                sourceImage={sourceImages[0]}
                comparing={compareResultIds.has(result.id) && Boolean(sourceImages[0])}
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

      <footer ref={composerFooterRef} className="composer-dock">
        <div className="composer">
          {sourceImages.length > 0 && (
            <div className="composer-attachments">
              {sourceImages.map((img, i) => (
                <div key={i} className="thumb composer-thumb">
                  <img src={img} alt={`参考图 ${i + 1}`} />
                  <button type="button" onClick={() => applySourceImages(sourceImages.filter((_, k) => k !== i))} aria-label={`移除参考图 ${i + 1}`} className="thumb-remove"><X size={11} /></button>
                </div>
              ))}
              <span className="composer-attachments-count tabular">{mode === 'img2img' ? '图生图 · ' : ''}{sourceImages.length}/{MAX_REFERENCE_IMAGES}</span>
            </div>
          )}

          <textarea aria-label="绘图提示词" ref={promptTextareaRef} rows={2} className="composer-input"
            placeholder={mode === 'img2img' ? '描述如何基于参考图重绘…' : '描述你想要的画面…'} value={params.prompt}
            onChange={e => { setParams({ prompt: e.target.value }); requestAnimationFrame(resizePromptField); }} onInput={resizePromptField}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); if (!isGenerating) void handleGenerate(); } }} />

          <div className="composer-bar">
            <div className="composer-tools">
              <button type="button" onClick={() => fileInputRef.current?.click()} className="icon-btn" title="上传参考图" aria-label="上传参考图"><ImagePlus size={17} /></button>
              <button type="button" onClick={() => void pasteImageFromClipboard()} className="icon-btn" title="从剪贴板粘贴参考图" aria-label="粘贴参考图"><ClipboardPaste size={17} /></button>
              <button type="button" onClick={() => setPromptLibraryOpen(true)} className="icon-btn" title="提示词库" aria-label="提示词库"><BookOpen size={17} /></button>
            </div>
            <span className="divider-v" aria-hidden="true" />
            <div className="composer-params">
              {visibleProviders.length === 0 ? <span role={modelsError ? 'alert' : 'status'} className="composer-params-note">{modelsLoading ? '正在加载模型…' : modelsError || '暂无可用模型，请联系管理员配置'}</span> : (
                <ParamSelect className="composer-model" value={JSON.stringify([params.provider, params.model])} onChange={value => {
                  const [provider, model] = JSON.parse(value) as [string, string];
                  setParams({ provider, model });
                }} ariaLabel="模型与供应商">
                  {visibleProviders.map(p => <optgroup key={p.provider} label={p.label || p.provider}>{p.models.map(model => <option key={model} value={JSON.stringify([p.provider, model])}>{providerModelLabel(p, model)}</option>)}</optgroup>)}
                </ParamSelect>
              )}
              <ParamSelect value={isCustomRatio ? 'custom' : aspectRatio || ''} onChange={value => setParams(value === 'custom'
                ? { aspectRatio: undefined, customAspectRatio: aspectRatio || '1:1' }
                : { aspectRatio: value as ImageAspectRatio, customAspectRatio: undefined })} ariaLabel="画面比例" disabled={!modelAvailable}>
                {aspectRatios.map(ratio => { const [w, h] = ratio.split(':').map(Number); return <option key={ratio} value={ratio}>{ratio} {w === h ? '方形' : w > h ? '横向' : '竖向'}</option>; })}
                <option value="custom">自定义比例</option>
              </ParamSelect>
              {isCustomRatio && <div className="ratio-inputs">
                <label>宽<input aria-label="自定义比例宽" aria-describedby="custom-ratio-hint" aria-invalid={!!customRatioError} type="number" inputMode="numeric" min={1} max={1000} step={1} value={customRatioWidth} onChange={e => setParams({ customAspectRatio: `${e.target.value}:${customRatioHeight}` })} /></label>
                <span aria-hidden="true">:</span>
                <label>高<input aria-label="自定义比例高" aria-describedby="custom-ratio-hint" aria-invalid={!!customRatioError} type="number" inputMode="numeric" min={1} max={1000} step={1} value={customRatioHeight} onChange={e => setParams({ customAspectRatio: `${customRatioWidth}:${e.target.value}` })} /></label>
              </div>}
              <ImageOutputControls provider={selectedProvider} />
              <ParamSelect value={String(params.count)} onChange={value => setParams({ count: Number(value) })} ariaLabel="数量">{[1, 2, 3, 4, 5, 6, 7, 8].map(count => <option key={count} value={count}>×{count}</option>)}</ParamSelect>
            </div>
            <button type="button" onClick={() => void handleGenerate()} disabled={isGenerating || !modelAvailable || !!customRatioError || !params.prompt.trim()} aria-label={isGenerating ? '任务处理中' : '生成图片'} title="生成图片（Enter）" className="composer-send">
              {isGenerating ? <LoaderCircle size={18} className="animate-spin" /> : <ArrowUp size={18} />}
            </button>
          </div>
        </div>
        {isCustomRatio && <p id="custom-ratio-hint" role={customRatioError ? 'alert' : undefined} className={'composer-hint' + (customRatioError ? ' is-error' : '')}>{customRatioError || '填写宽 : 高，例如 21:9；支持 1:3 至 3:1。'}</p>}
        <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" onChange={e => { const fs = Array.from(e.target.files || []).filter(isAcceptedImageFile); if (fs.length) void addImageFiles(fs); e.target.value = ''; }} />
      </footer>

      {draggingFile && <div className="studio-drop-overlay" aria-hidden="true"><ImagePlus size={22} />松开以添加参考图</div>}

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
