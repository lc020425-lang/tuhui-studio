import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ClipboardPaste,
  ChevronDown,
  Columns2,
  Download,
  Bookmark,
  BookmarkCheck,
  LoaderCircle,
  Maximize2,
  RefreshCw,
  Sliders,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  useGenerateStore,
  useUserStore,
  type GenerateResult,
  type GenerateTaskStatus,
} from '../store';
import {
  generate,
  generateMultiScenePrompts,
  getGenerateStatus,
  keepGeneratedImage,
  keepGeneratedImages,
  getImageModelProviders,
  getPublicSiteConfig,
  type MultiScenePromptItem,
  type PublicProvider,
} from '../api';
import { OverlayPortal } from '../components/common/OverlayPortal';
import { PromptLibraryDialog } from '../components/workspace/PromptLibraryDialog';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { usePreviewImageZoom } from '../hooks/usePreviewImageZoom';
import { AppleHelloOverlay } from '../components/auth/AppleHelloOverlay';
import { GenerationResultSize, projectGeneratedImageSize } from '../features/generation/GenerationResultSize';

const SIZES = [
  { label: '1024×1024', w: 1024, h: 1024 },
  { label: '2048×2048', w: 2048, h: 2048 },
  { label: '4096×4096', w: 4096, h: 4096 },
  { label: '1792×1024（7:4）', w: 1792, h: 1024 },
  { label: '1024×1792（4:7）', w: 1024, h: 1792 },
];

const MAX_IMG2IMG_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REFERENCE_IMAGES = 10;
const MAX_MULTI_SCENE_PRODUCT_IMAGES = 5;
const MULTI_SCENE_COUNTS = [2, 3, 4, 5, 6, 7, 8] as const;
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

function PageHeader({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <header className="workspace-page-header flex min-h-[52px] items-center gap-3 border-b border-[var(--theme-border)] px-5">
      <div className="workspace-breadcrumb-mark flex h-7 w-7 items-center justify-center rounded-lg"><Wand2 size={15} /></div>
      <div className="min-w-0 flex-1">
        <span className="workspace-eyebrow">STUDIO</span>
        <h2 className="truncate text-[15px] font-semibold tracking-[-0.2px]">{title}</h2>
      </div>
      {action}
    </header>
  );
}

function CompactSelect({ value, onChange, children, ariaLabel, disabled }: {
  value: string; onChange: (v: string) => void; children: React.ReactNode; ariaLabel: string; disabled?: boolean;
}) {
  return (
    <span className="workspace-composer-select relative inline-flex items-center">
      <select aria-label={ariaLabel} disabled={disabled} value={value} onChange={e => onChange(e.target.value)} className="appearance-none rounded-md border border-[var(--theme-border)] bg-[var(--theme-panel-strong)] px-3 py-1.5 pr-7 text-xs text-[var(--theme-text-soft)]">
        {children}
      </select>
      <ChevronDown size={12} className="pointer-events-none absolute right-2 text-[var(--theme-text-faint)]" />
    </span>
  );
}

function ResultStatus({ result }: { result: GenerateResult }) {
  if (result.status === 'pending') return <span className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--theme-primary)' }}><LoaderCircle size={11} className="animate-spin" />生成中</span>;
  if (result.status === 'failed') return <span className="flex items-center gap-1 text-[10px] text-[var(--status-danger)]"><AlertCircle size={11} />失败</span>;
  if (result.kept) return <span className="flex items-center gap-1 text-[10px] text-[var(--status-success)]"><BookmarkCheck size={11} />已保存</span>;
  return <span className="flex items-center gap-1 text-[10px] text-[var(--status-success)]"><CheckCircle2 size={11} />已完成</span>;
}

export function WorkspacePage() {
  const userId = useUserStore(state => state.userId);
  const {
    tasks, activeTaskId, params, mode, isGenerating, results,
    setParams, setMode, setTaskResults, updateTaskResult, setTaskStatus, pushHistory, deleteTask,
  } = useGenerateStore();

  const [providers, setProviders] = useState<Provider[]>([]);
  const [progress, setProgress] = useState(0);
  const [welcomeVisible, setWelcomeVisible] = useState(false);
  const [keepingIds, setKeepingIds] = useState<Set<string>>(new Set());
  const [selectedResultIds, setSelectedResultIds] = useState<Set<string>>(new Set());
  const [compareResultIds, setCompareResultIds] = useState<Set<string>>(new Set());
  const [previewResult, setPreviewResult] = useState<GenerateResult | null>(null);
  const { viewportRef: previewZoomRef, scale: previewScale, position: previewPosition, dragging: previewDragging, resetZoom: resetPreviewZoom, viewportHandlers: previewPanHandlers } = usePreviewImageZoom(Boolean(previewResult));
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
  const [multiSceneEnabled, setMultiSceneEnabled] = useState(false);
  const [multiSceneCount, setMultiSceneCount] = useState(4);
  const [optimizingScenes, setOptimizingScenes] = useState(false);
  const [draggingFile, setDraggingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);
  const dragCounterRef = useRef(0);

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
      });
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    const onCatalog = () => {
      getImageModelProviders().then(setProviders).catch(() => {});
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
  const selectedCapabilities = selectedProvider?.capabilities?.[params.model];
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

  // One polling loop owns all persisted tasks; submission never owns their lifetime.
  useEffect(() => {
    if (!userId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    let failures = 0;
    const current = () => !disposed && useUserStore.getState().userId === userId;
    const poll = async () => {
      const pending = useGenerateStore.getState().tasks.flatMap(task => task.results
        .filter(result => result.status === 'pending' && !result.id.startsWith('pending-'))
        .map(result => ({ task, result })));
      for (const { task, result } of pending) {
        if (!current()) return;
        try {
          const st = await getGenerateStatus(result.id);
          if (!current()) return;
          failures = 0;
          if (st.status === 'completed' && st.imageUrl) {
            updateTaskResult(task.id, result.id, {
              imageUrl: st.imageUrl, status: 'completed', error: undefined,
              imageSize: projectGeneratedImageSize(st.imageSize),
            });
            pushHistory({ id: result.id, imageUrl: st.imageUrl, prompt: result.scenePrompt || task.params.prompt, createdAt: new Date().toISOString() });
          } else if (st.status === 'failed') {
            updateTaskResult(task.id, result.id, { status: 'failed', error: st.error || '生成失败' });
          } else {
            updateTaskResult(task.id, result.id, { error: Date.now() - Date.parse(task.createdAt) > 120_000 ? '本次生成耗时较长，可离开页面，稍后查看' : undefined });
          }
        } catch (error: any) {
          if (!current()) return;
          failures += 1;
          const status = error?.response?.status;
          updateTaskResult(task.id, result.id, { error: status === 404
            ? '暂未找到任务，结果待确认，请勿重复提交'
            : status === 401 || status === 403
              ? '查询权限不可用，请检查登录状态'
              : '连接暂时中断，正在恢复查询；后台任务可能仍在执行' });
          if (status === 401) return;
        }
      }
      if (current()) {
        const delay = document.hidden ? 30_000 : Math.min(30_000, failures ? 2000 * 2 ** Math.min(failures, 4) : Date.now() - started > 120_000 ? 10_000 : 2000);
        timer = setTimeout(() => void poll(), delay);
      }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [userId, updateTaskResult, pushHistory]);

  const submittingRef = useRef(false);
  const handleGenerate = async () => {
    if (submittingRef.current || useGenerateStore.getState().isGenerating) return;
    submittingRef.current = true;
    try { await submitGeneration(); } finally { submittingRef.current = false; }
  };

  const submitGeneration = async () => {
    if (!params.prompt.trim()) { toast.error('请输入提示词'); return; }
    if (!params.provider || !params.model) { toast.error('请先在管理后台配置可用模型'); return; }
    if (mode === 'img2img' && !(params.sourceImages?.length || params.sourceImage)) { toast.error('图生图请先上传参考图'); return; }

    const taskId = activeTaskId;
    const taskParams = { ...params };
    const taskMode = mode;
    const refs = taskParams.sourceImages?.length ? taskParams.sourceImages : (taskParams.sourceImage ? [taskParams.sourceImage] : []);
    let composed = refs[0];
    if (taskMode === 'img2img' && refs.length > 1) {
      try { composed = await composeReferenceImages(refs); } catch (e: any) { toast.error(e?.message || '参考图合成失败'); return; }
    }
    const caps = providers.find(p => p.provider === taskParams.provider)?.capabilities?.[taskParams.model];
    const { strength, ...rest } = taskParams;
    const payload: any = taskMode === 'img2img' ? { ...rest, sourceImage: composed, ...(caps?.strength ? { strength } : {}) } : { ...rest, sourceImage: undefined };

    let scenePlans: Array<MultiScenePromptItem | null> = [null];
    if (multiSceneEnabled) {
      setOptimizingScenes(true);
      try {
        const optimized = await generateMultiScenePrompts({
          productPrompt: taskParams.prompt.trim(),
          count: multiSceneCount,
          ...(refs.length > 0 ? { productImages: refs.slice(0, MAX_MULTI_SCENE_PRODUCT_IMAGES) } : {}),
        });
        if (!optimized.scenes.length) {
          toast.error('未生成有效场景提示词');
          return;
        }
        scenePlans = optimized.scenes;
        toast.success(`已用多模态优化 ${scenePlans.length} 组场景提示词`);
      } catch (e: any) {
        toast.error(e?.message || '多场景提示词优化失败');
        return;
      } finally {
        setOptimizingScenes(false);
      }
    }

    if (useUserStore.getState().userId !== userId || !useGenerateStore.getState().tasks.some(task => task.id === taskId)) return;
    const jobs = scenePlans.flatMap(scene => Array.from({ length: multiSceneEnabled ? 1 : (taskParams.count ?? 1) }, () => scene));
    const ids = jobs.map((_, i) => `pending-${Date.now()}-${i}`);
    setTaskResults(taskId, ids.map((id, index) => ({
      id,
      imageUrl: '',
      status: 'pending' as const,
      scene: jobs[index]?.scene,
      sceneGoal: jobs[index]?.goal,
      scenePrompt: jobs[index]?.prompt,
    })));
    setTaskStatus(taskId, 'generating');
    setSelectedResultIds(new Set());
    setCompareResultIds(new Set());

    await Promise.all(ids.map(async (cid, index) => {
      const scene = jobs[index];
      const scenePrompt = scene?.prompt || taskParams.prompt;
      let requestStarted = false;
      try {
        const request = generate({
          ...payload,
          prompt: scenePrompt,
          negPrompt: scene?.negativePrompt || taskParams.negPrompt,
          style: 'default',
          seed: Math.floor(Math.random() * 2_147_483_647) + index + 1,
        });
        requestStarted = true;
        const sub = await request;
        if (useUserStore.getState().userId !== userId) return;
        updateTaskResult(taskId, cid, { id: sub.id, status: 'pending', error: undefined, scene: scene?.scene, sceneGoal: scene?.goal, scenePrompt });
      } catch (e: any) {
        if (useUserStore.getState().userId !== userId) return;
        const status = e?.response?.status;
        const rejected = !requestStarted || (status >= 400 && status < 500 && status !== 408);
        updateTaskResult(taskId, cid, { status: rejected ? 'failed' : 'pending', error: rejected ? (e?.message || '提交被拒绝') : '提交结果待确认，请先检查作品记录，避免重复生成', scene: scene?.scene, sceneGoal: scene?.goal, scenePrompt });
      }
    }));
  };

  const completedResults = results.filter(r => r.status === 'completed' && r.imageUrl);
  const completedIds = completedResults.map(r => r.id);
  const allSel = completedIds.length > 0 && completedIds.every(id => selectedResultIds.has(id));

  const toggleSel = (id: string) => setSelectedResultIds(cur => { const n = new Set(cur); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => setSelectedResultIds(allSel ? new Set() : new Set(completedIds));
  const toggleCompare = (id: string) => setCompareResultIds(cur => { const n = new Set(cur); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const dlOne = (r: GenerateResult, i: number) => {
    const a = document.createElement('a'); a.href = r.imageUrl; a.download = `ai-${i + 1}-${r.id}.png`; document.body.appendChild(a); a.click(); a.remove();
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
      toast.success(saved.kept ? '已保存为认可产品图' : '已取消保存');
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
      toast.success(`已保存 ${items.filter(item => item.kept).length} 张认可产品图`);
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
  const sizeVal = `${params.width}x${params.height}`;

  const clearTask = () => {
    if (!activeTaskId) return;
    const hasP = results.some(r => r.status === 'pending');
    if (!window.confirm(hasP ? '清空界面记录（后台继续）？' : '清空当前任务？')) return;
    deleteTask(activeTaskId);
  };

  return (
    <div className="workspace-reference relative z-10 min-h-[calc(100dvh-3.5rem)] bg-[var(--theme-surface)] md:min-h-screen xl:h-[100dvh] xl:min-h-0 xl:overflow-hidden">
      <section className="workspace-main-panel flex min-h-[calc(100dvh-3.5rem)] min-w-0 flex-col overflow-hidden bg-[var(--theme-surface)] xl:h-full"
        onPaste={handlePaste} onDragEnter={handleDragEnter} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
        <header className="workspace-page-header flex items-center justify-between border-b px-5">
          <div className="flex items-center gap-3">
            <div className="workspace-breadcrumb-mark flex h-7 w-7 items-center justify-center rounded-lg"><Wand2 size={15} /></div>
            <div>
              <div className="workspace-eyebrow">STUDIO</div>
              <div className="text-[15px] font-semibold tracking-[-0.2px] text-[var(--theme-text)]">{activeTask?.name || '图像工作台'}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs">
            {optimizingScenes && <span className="rounded-full border border-[var(--theme-border)] bg-[var(--theme-panel)] px-3 py-1 text-[var(--theme-text-muted)]">多模态正在编写多组场景提示词…</span>}
            {results.length > 0 && <span className="rounded-full border border-[var(--theme-border)] bg-[var(--theme-panel)] px-3 py-1 text-[var(--theme-text-muted)] tabular-nums">{finished}/{results.length} 完成</span>}
            {results.length > 0 && <button onClick={clearTask} className="btn-ghost px-3 py-1.5 text-xs">清空</button>}
          </div>
        </header>

        {results.length > 0 && (
          <div className="workspace-batch-toolbar flex items-center gap-3 border-b text-xs text-[var(--theme-text-muted)]">
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={allSel} onChange={toggleAll} disabled={!completedIds.length} className="h-3.5 w-3.5 accent-[var(--theme-primary)]" /> 全选
            </label>
            <span className="tabular-nums">已选 {selectedResultIds.size}/{completedIds.length}</span>
            <button onClick={() => void keepBatch()} disabled={!selectedResultIds.size} className="ml-auto btn-ghost px-3 py-1 disabled:opacity-40"><Bookmark size={13} className="mr-1 inline" />保存所选</button>
            <button onClick={dlBatch} disabled={!selectedResultIds.size} className="btn-ghost px-3 py-1 disabled:opacity-40"><Download size={13} className="mr-1 inline" />批量下载</button>
          </div>
        )}

        <div className="workspace-results-canvas min-h-0 flex-1 overflow-y-auto">
          {results.length === 0 ? (
            <div className="workspace-empty-state mx-auto mt-8 flex max-w-md flex-col items-center justify-center rounded-2xl border p-10 text-center">
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-panel)]"><Wand2 size={26} className="text-[var(--theme-primary)]" /></div>
              <div className="text-lg font-semibold tracking-tight">开始创作</div>
              <p className="mt-2 text-sm text-[var(--theme-text-muted)]">在下方输入一条产品提示词。勾选「多模态多场景提示词」后，会拆成多组场景并分别优化后再出图。</p>
            </div>
          ) : (
            <div className="workspace-results-grid mx-auto grid max-w-[1680px] grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {results.map((result, index) => {
                const comparing = compareResultIds.has(result.id) && Boolean(params.sourceImages?.length || params.sourceImage);
                const sel = selectedResultIds.has(result.id);
                return (
                  <div key={result.id} className="workspace-result-card group overflow-hidden border">
                    <div className="flex items-center justify-between border-b px-3 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        <input type="checkbox" checked={sel} onChange={() => toggleSel(result.id)} disabled={result.status !== 'completed'} className="h-3.5 w-3.5 accent-[var(--theme-primary)]" />
                        <span className="font-medium text-[var(--theme-text-soft)]">{result.scene || `#${index + 1}`}</span>
                        <ResultStatus result={result} />
                      </div>
                      <div className="flex items-center gap-1 opacity-70 group-hover:opacity-100">
                        {result.status === 'completed' && (params.sourceImages?.length || params.sourceImage) && (
                          <button onClick={() => toggleCompare(result.id)} className="btn-ghost px-2 py-1 text-[10px]"><Columns2 size={12} /> {comparing ? '结果' : '对比'}</button>
                        )}
                        {result.status === 'completed' && (
                          <button onClick={() => void keepOne(result)} disabled={keepingIds.has(result.id)} className="btn-ghost px-2 py-1" title={result.kept ? '取消保存' : '保存为认可产品图'}>
                            {result.kept ? <BookmarkCheck size={13} /> : <Bookmark size={13} />}
                          </button>
                        )}
                        {result.status === 'completed' && <button onClick={() => dlOne(result, index)} className="btn-ghost px-2 py-1"><Download size={13} /></button>}
                      </div>
                    </div>

                    {result.status === 'pending' && <div className="flex aspect-[4/3] items-center justify-center bg-[var(--theme-panel-strong)] text-xs text-[var(--theme-text-muted)]">{result.error || (result.scene ? `正在生成「${result.scene}」` : '生成中…')}</div>}
                    {result.status === 'failed' && <div className="p-6 text-center text-xs text-[var(--status-danger)]">{result.error || '生成失败'}</div>}
                    {result.status === 'completed' && result.imageUrl && (
                      comparing ? (
                        <div className="grid grid-cols-2 divide-x divide-[var(--theme-border)] bg-[var(--theme-panel-strong)]">
                          <div className="relative"><div className="absolute left-2 top-2 z-10 rounded bg-black/70 px-1.5 py-px text-[9px] text-white/80">原图</div><img src={(params.sourceImages?.[0] || params.sourceImage)} className="h-full w-full object-contain" /></div>
                          <button onClick={() => setPreviewResult(result)} className="relative"><div className="absolute left-2 top-2 z-10 rounded bg-black/70 px-1.5 py-px text-[9px] text-white/80">结果</div><img src={result.imageUrl} className="h-full w-full object-contain" /></button>
                        </div>
                      ) : (
                        <button onClick={() => setPreviewResult(result)} className="block w-full"><img src={result.imageUrl} className="max-h-[520px] w-full object-contain" /></button>
                      )
                    )}
                    {result.status === 'completed' && <GenerationResultSize imageSize={result.imageSize} />}
                    {(result.scenePrompt || params.prompt) && (
                      <div className="space-y-1 border-t px-3 py-2">
                        {result.sceneGoal && <div className="text-[10px] text-[var(--theme-text-faint)]">{result.sceneGoal}</div>}
                        <div className="line-clamp-3 text-[11px] text-[var(--theme-text-subtle)]">{result.scenePrompt || params.prompt}</div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <footer className="workspace-composer-footer">
          <div className="workspace-composer-shell mx-auto max-w-[1100px]">
            {((params.sourceImages?.length || 0) > 0 || params.sourceImage) && (
              <div className="workspace-composer-attachments mb-1.5">
                {(params.sourceImages?.length ? params.sourceImages : [params.sourceImage!]).map((img, i) => (
                  <div key={i} className="workspace-composer-thumb relative overflow-hidden">
                    <img src={img} alt={`参考图 ${i + 1}`} className="h-full w-full object-cover" />
                    <button onClick={() => { const cur = params.sourceImages?.length ? params.sourceImages : [params.sourceImage!]; applySourceImages(cur.filter((_, k) => k !== i)); }} aria-label={`移除参考图 ${i + 1}`} className="workspace-composer-thumb-remove"><X size={11} /></button>
                  </div>
                ))}
                <div className="workspace-reference-count self-center">{(params.sourceImages?.length || 1)}/{MAX_REFERENCE_IMAGES}</div>
              </div>
            )}

            <div className="workspace-prompt-composer flex items-end gap-2 rounded-2xl border bg-[var(--theme-panel)] p-2">
              <button onClick={() => fileInputRef.current?.click()} className="app-icon-button" title="上传"><Upload size={17} /></button>
              <button onClick={() => void pasteImageFromClipboard()} className="app-icon-button" title="粘贴"><ClipboardPaste size={17} /></button>
              <button onClick={() => setPromptLibraryOpen(true)} className="app-icon-button" title="提示词库"><BookOpen size={17} /></button>
              <textarea aria-label="绘图提示词" ref={promptTextareaRef} rows={2} className="min-h-[52px] max-h-[280px] flex-1 resize-y overflow-y-auto bg-transparent px-2 py-1.5 text-[14.5px] leading-6 outline-none" placeholder={multiSceneEnabled ? '输入一条产品提示词，多模态会拆成多组场景并分别优化…' : (mode === 'img2img' ? '描述如何基于参考图重绘…' : '描述你想要的画面…')} value={params.prompt} onChange={e => { setParams({ prompt: e.target.value }); requestAnimationFrame(resizePromptField); }} onInput={resizePromptField} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); if (!isGenerating && !optimizingScenes) void handleGenerate(); } }} />
              <button onClick={() => void handleGenerate()} disabled={isGenerating || optimizingScenes} aria-label={isGenerating || optimizingScenes ? '任务处理中' : '生成图片'} title="生成图片" className="workspace-send-button">{isGenerating || optimizingScenes ? '…' : '↑'}</button>
            </div>

            <div className="workspace-composer-params mt-1.5 flex flex-wrap gap-2 text-xs">
              {visibleProviders.length === 0 ? <span className="text-[var(--theme-text-faint)]">暂无可用模型</span> : (
                <>
                  <CompactSelect value={params.provider} onChange={p => { const pr = visibleProviders.find(x => x.provider === p); setParams({ provider: p, model: pr?.models?.[0] || '' }); }} ariaLabel="提供商">{visibleProviders.map(p => <option key={p.provider} value={p.provider}>{p.label || p.provider}</option>)}</CompactSelect>
                  <CompactSelect value={params.model} onChange={m => setParams({ model: m })} ariaLabel="模型">{(selectedProvider?.models || []).map(m => <option key={m} value={m}>{m}</option>)}</CompactSelect>
                </>
              )}
              <CompactSelect value={sizeVal} onChange={v => { const s = SIZES.find(x => `${x.w}x${x.h}` === v); if (s) setParams({ width: s.w, height: s.h }); }} ariaLabel="尺寸">{SIZES.map(s => <option key={`${s.w}x${s.h}`} value={`${s.w}x${s.h}`}>{s.label}</option>)}</CompactSelect>
              <CompactSelect value={params.quality === 'hd' || params.quality === 'high' ? 'high' : params.quality === 'low' ? 'low' : 'medium'} onChange={quality => setParams({ quality })} ariaLabel="出图质量">
                <option value="low">质量 · 低</option>
                <option value="medium">质量 · 中</option>
                <option value="high">质量 · 高</option>
              </CompactSelect>
              {multiSceneEnabled ? (
                <CompactSelect value={String(multiSceneCount)} onChange={v => setMultiSceneCount(Number(v))} ariaLabel="场景数量">{MULTI_SCENE_COUNTS.map(n => <option key={n} value={n}>{n} 组场景</option>)}</CompactSelect>
              ) : (
                <CompactSelect value={String(params.count)} onChange={v => setParams({ count: Number(v) })} ariaLabel="数量">{[1, 2, 3, 4, 5, 6, 7, 8].map(n => <option key={n} value={n}>×{n}</option>)}</CompactSelect>
              )}
              <label className="workspace-multi-scene-toggle inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--theme-border)] bg-[var(--theme-panel)] px-2.5 py-1 text-[11px] text-[var(--theme-text-soft)]">
                <input type="checkbox" checked={multiSceneEnabled} disabled={isGenerating || optimizingScenes} onChange={e => setMultiSceneEnabled(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--theme-primary)]" />
                多模态多场景提示词
              </label>
              {mode === 'img2img' && selectedCapabilities?.strength && (
                <div className="flex items-center gap-1.5 rounded-md border border-[var(--theme-border)] bg-[var(--theme-panel)] px-2 py-1 text-[var(--theme-text-subtle)]">
                  <Sliders size={12} />
                  <input aria-label="重绘强度" type="range" min={1} max={100} value={Math.round(params.strength * 100)} onChange={e => setParams({ strength: Number(e.target.value) / 100 })} className="w-16 accent-[var(--theme-primary)]" />
                  <span className="tabular-nums w-8 text-right">{Math.round(params.strength * 100)}%</span>
                </div>
              )}
            </div>
          </div>
          <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" onChange={e => { const fs = Array.from(e.target.files || []).filter(isAcceptedImageFile); if (fs.length) void addImageFiles(fs); e.target.value = ''; }} />
        </footer>
      </section>

      <AnimatePresence>
        {welcomeVisible && <AppleHelloOverlay userName={useUserStore.getState().username || 'Creator'} onComplete={() => setWelcomeVisible(false)} />}
      </AnimatePresence>
      <AnimatePresence>
        {promptLibraryOpen && <PromptLibraryDialog open={promptLibraryOpen} onClose={() => setPromptLibraryOpen(false)} onSelect={p => setParams({ prompt: p })} />}
      </AnimatePresence>
      <AnimatePresence>
        {previewResult && previewResult.imageUrl && (
          <OverlayPortal>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[90] flex items-center justify-center bg-black/85 p-4" onClick={() => setPreviewResult(null)}>
              <div className="relative max-h-[92vh] max-w-[96vw]" onClick={e => e.stopPropagation()}>
                <img src={previewResult.imageUrl} className="max-h-[92vh] max-w-[96vw] rounded object-contain" />
                <button onClick={() => setPreviewResult(null)} className="absolute -right-2 -top-2 rounded-full bg-black/90 px-3 py-1 text-white">关闭</button>
              </div>
            </motion.div>
          </OverlayPortal>
        )}
      </AnimatePresence>
    </div>
  );
}
