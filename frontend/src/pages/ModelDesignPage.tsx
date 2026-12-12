import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkCheck,
  BookmarkPlus,
  CheckCircle2,
  Download,
  Eye,
  FolderPlus,
  Grid,
  ImagePlus,
  Layers,
  LoaderCircle,
  PackagePlus,
  RefreshCw,
  Shield,
  ShieldAlert,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  UserRound,
  Wand2,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { PageToolbar } from '../components/layout/PageToolbar';
import { Dialog } from '../components/common/Dialog';
import { AssetActions } from '../components/workspace/AssetActions';
import {
  ModelLibraryBrowser,
  costumeToSlot,
  portraitToSlot,
  poseToSlot,
  type LibraryTab,
} from '../components/model-design/ModelLibraryBrowser';
import { UploadModelAssetModal } from '../components/model-design/UploadModelAssetModal';
import {
  fetchCostumeCatalog,
  fetchPortraitCatalog,
  fetchPoseCatalog,
  getModelDesignStatus,
  stageModelReference,
} from '../modules/model-design/api';
import {
  activeSlotExternalRef,
  activeSlotImageUrl,
  activeSlotThumbUrl,
  buildModelDesignPrompt,
  buildRecipeSummary,
  recipeSlotCount,
} from '../modules/model-design/promptBuilder';
import { stitchModelRecipeCanvas } from '../modules/model-design/stitchSheet';
import {
  MODEL_STYLE_PRESETS,
  type CostumeCatalogItem,
  type ModelAssetItem,
  type ModelAssetKind,
  type ModelDesignStatus,
  type ModelRecipe,
  type PoseCatalogGroup,
  type RecipeSlotRef,
  type StudioResultSlot,
} from '../modules/model-design/types';
import {
  getCurrentUser,
  getGenerateStatus,
  getGenerationByIdempotencyKey,
  getImageModelProviders,
  IMAGE_ASPECT_RATIOS,
  imageOutputChoices,
  keepGeneratedImage,
  providerModelLabel,
  uploadWorkspaceReference,
  type GeneratePayload,
  type ImageAspectRatio,
  type ImageOutputFormat,
  type ImageOutputResolution,
  type PublicProvider,
} from '../api';
import {
  createIdempotencyKey,
  isAmbiguousGenerationError,
  submitGenerationWithIdempotency,
} from '../services/generationSubmission';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { subscribeTrayInject } from '../services/assetTray';
import { OpticalBackdropSwitch, useOpticalBackdrop } from '../components/common/OpticalBackdropSwitch';
import { CatalogStatusAlert, formatCatalogError } from '../components/common/CatalogStatusAlert';
import { toReferenceDataUrl } from '../services/referenceImages';
import { useUserStore } from '../store';
import '../styles/model-design.css';

type PageTab = 'studio' | LibraryTab;
const MAX_EXTRA_REFS = 6;
const ACCEPTED_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

function readLocalFileAsSlot(file: File, label: string): Promise<RecipeSlotRef> {
  return new Promise((resolve, reject) => {
    if (!ACCEPTED_MIME.has(file.type)) {
      reject(new Error('仅支持 PNG、JPG 或 WebP 图片'));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      reject(new Error('本地快速上传不能超过 5 MB（大图请点右上角「上传素材」入库）'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('读取图片失败'));
        return;
      }
      const cleanName = file.name.replace(/\.[^.]+$/, '').slice(0, 40) || label;
      resolve({
        id: `upload:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        source: 'upload',
        name: cleanName,
        subtitle: '本地上传',
        promptHint: '',
        thumbUrl: reader.result,
        imageUrl: reader.result,
        dataUrl: reader.result,
      });
    };
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function phaseText(slot: StudioResultSlot): string {
  if (slot.status === 'pending') return '排队受理中…';
  if (slot.phase === 'download') return '正在保存高清成图…';
  if (slot.phase === 'request') return '正在发送模型请求…';
  return 'AI 模特渲染中…';
}

export function ModelDesignPage() {
  const userId = useUserStore(state => state.userId);
  const applyProfile = useUserStore(state => state.applyProfile);
  const token = useUserStore(state => state.token);

  const [activeTab, setActiveTab] = useState<PageTab>('studio');
  const [sfw, setSfw] = useState(true);
  const [status, setStatus] = useState<ModelDesignStatus | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);

  // Recipe 3+N state
  const [recipe, setRecipe] = useState<ModelRecipe>({
    portrait: null,
    costume: null,
    pose: null,
    extras: [],
  });
  const [stylePresetId, setStylePresetId] = useState('ecommerce_studio');
  const [customNote, setCustomNote] = useState('');
  const [manualPrompt, setManualPrompt] = useState<string | null>(null);
  const [negPrompt, setNegPrompt] = useState('拼图边框, 分栏线, 文字水印, 多余肢体, 畸形手指, 模糊低质');
  const [sendStitchedSheet, setSendStitchedSheet] = useState(false);

  // Provider & output params (reusing TUHUI's configured image providers)
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [rawProviderCount, setRawProviderCount] = useState(0);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [providersError, setProvidersError] = useState('');
  const [selectedProvider, setSelectedProvider] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [aspectRatio, setAspectRatio] = useState<ImageAspectRatio>('3:4');
  const [resolution, setResolution] = useState<ImageOutputResolution | ''>('');
  const [outputFormat, setOutputFormat] = useState<ImageOutputFormat>('jpeg');
  const [count, setCount] = useState(1);

  // Execution & Results
  const [submitting, setSubmitting] = useState(false);
  const [shuffling, setShuffling] = useState(false);
  const [results, setResults] = useState<StudioResultSlot[]>([]);
  const resultsRef = useRef(results);
  resultsRef.current = results;

  // Modals & Lightbox
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadInitialKind, setUploadInitialKind] = useState<ModelAssetKind>('portrait');
  const [editingAsset, setEditingAsset] = useState<ModelAssetItem | null>(null);
  const [promoteGeneration, setPromoteGeneration] = useState<{ id: string; previewUrl: string; defaultName?: string; defaultPrompt?: string } | null>(null);
  const [sheetPreviewUrl, setSheetPreviewUrl] = useState('');
  const [sheetBusy, setSheetBusy] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; title: string; subtitle?: string; onPick?: () => void; pickLabel?: string } | null>(null);
  const [backdrop, setBackdrop] = useOpticalBackdrop();

  // Hidden file input for quick slot upload
  const slotFileTarget = useRef<'portrait' | 'costume' | 'pose' | 'extra'>('extra');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadStatus = useCallback(() => {
    void getModelDesignStatus().then(setStatus).catch(() => undefined);
  }, []);

  const loadProviders = useCallback((showLoading = false) => {
    if (showLoading) {
      setProvidersLoading(true);
      setProvidersError('');
    }
    void getImageModelProviders().then(list => {
      setRawProviderCount(list.length);
      const usable = list.filter(p => p.models.length > 0);
      setProviders(usable);
      setProvidersError('');
      if (usable.length > 0) {
        setSelectedProvider(prev => {
          if (prev && usable.some(p => p.provider === prev)) return prev;
          const img2imgProvider = usable.find(p => p.models.some(m => p.capabilities?.[m]?.imageToImage));
          return (img2imgProvider || usable[0]).provider;
        });
      }
    }).catch(error => {
      setProvidersError(formatCatalogError(error, '模特生图渠道加载失败'));
    }).finally(() => {
      setProvidersLoading(false);
    });
  }, []);

  useEffect(() => {
    loadStatus();
    loadProviders(false);
    return subscribeProviderCatalogUpdates(() => loadProviders(true));
  }, [loadStatus, loadProviders]);

  const currentProviderObj = useMemo(
    () => providers.find(p => p.provider === selectedProvider) || providers[0] || null,
    [providers, selectedProvider],
  );

  useEffect(() => {
    if (!currentProviderObj) return;
    if (!currentProviderObj.models.includes(selectedModel)) {
      const preferred = currentProviderObj.models.find(m => currentProviderObj.capabilities?.[m]?.imageToImage)
        || currentProviderObj.models[0]
        || '';
      setSelectedModel(preferred);
    }
  }, [currentProviderObj, selectedModel]);

  const availableAspectRatios = useMemo(() => {
    const supported = currentProviderObj?.aspectRatios?.[selectedModel];
    if (supported?.length) {
      return IMAGE_ASPECT_RATIOS.filter(r => supported.includes(r));
    }
    return [...IMAGE_ASPECT_RATIOS];
  }, [currentProviderObj, selectedModel]);

  const availableResolutions = useMemo<ImageOutputResolution[]>(
    () => currentProviderObj?.imageOptions?.[selectedModel]?.resolutions ?? [],
    [currentProviderObj, selectedModel],
  );

  useEffect(() => {
    if (availableAspectRatios.length && !availableAspectRatios.includes(aspectRatio)) {
      setAspectRatio(availableAspectRatios.includes('3:4') ? '3:4' : availableAspectRatios[0]);
    }
  }, [availableAspectRatios, aspectRatio]);

  useEffect(() => {
    if (resolution && !availableResolutions.includes(resolution)) {
      setResolution('');
    }
  }, [availableResolutions, resolution]);

  // Auto-assembled prompt synced unless user explicitly customized text
  const autoPrompt = useMemo(
    () => buildModelDesignPrompt({ recipe, stylePresetId, customNote, sendStitchedSheet }),
    [recipe, stylePresetId, customNote, sendStitchedSheet],
  );
  const effectivePrompt = manualPrompt !== null ? manualPrompt : autoPrompt;

  // Stable polling signature so updating one slot does not tear down/reset the polling timer
  const activePollSignature = useMemo(
    () => results
      .filter(item => item.status === 'pending' || item.status === 'running')
      .map(item => `${item.id}:${item.idempotencyKey || ''}`)
      .join('|'),
    [results],
  );

  // Poll active pending/running results (including ambiguous temp-* slots via idempotencyKey)
  useEffect(() => {
    if (!activePollSignature) return;
    let cancelled = false;
    let polling = false;
    const poll = async () => {
      if (polling || cancelled) return;
      polling = true;
      try {
        const now = Date.now();
        const active = resultsRef.current.filter(item =>
          (item.status === 'pending' || item.status === 'running')
          && (!item.id.startsWith('temp-') || (Boolean(item.idempotencyKey) && (Boolean(item.error) || now - item.createdAt > 5_000))),
        );
        if (!active.length) return;
        let anyFinished = false;
        const patches = new Map<string, Partial<StudioResultSlot>>();
        await Promise.allSettled(active.map(async slot => {
          let resolvedId = slot.id;
          if (resolvedId.startsWith('temp-')) {
            if (!slot.idempotencyKey) return;
            const recovered = await getGenerationByIdempotencyKey(slot.idempotencyKey);
            if (cancelled) return;
            resolvedId = recovered.id;
          }
          const st = await getGenerateStatus(resolvedId);
          if (cancelled) return;
          if (st.status === 'completed' || st.status === 'failed') anyFinished = true;
          patches.set(slot.id, {
            id: resolvedId,
            status: st.status,
            imageUrl: st.imageUrl || slot.imageUrl,
            thumbnailUrl: st.thumbnailUrl || slot.thumbnailUrl,
            error: st.status === 'failed' ? (st.publicError || st.error || '生成失败') : undefined,
            duration: st.duration || slot.duration,
            expectedMs: st.expectedMs,
            phase: st.phase ?? slot.phase,
            phaseStartedAt: st.phaseStartedAt ?? slot.phaseStartedAt,
            ...(typeof st.width === 'number' ? { width: st.width } : {}),
            ...(typeof st.height === 'number' ? { height: st.height } : {}),
            ...(typeof st.requestedWidth === 'number' ? { requestedWidth: st.requestedWidth } : {}),
            ...(typeof st.requestedHeight === 'number' ? { requestedHeight: st.requestedHeight } : {}),
            ...(st.cropped !== undefined ? { cropped: st.cropped } : {}),
            ...(st.upscaled !== undefined ? { upscaled: st.upscaled } : {}),
          });
        }));
        if (!cancelled && patches.size > 0) {
          setResults(prev => prev.map(item => {
            const patch = patches.get(item.id);
            return patch ? { ...item, ...patch } : item;
          }));
        }
        if (anyFinished && !cancelled && token) {
          void getCurrentUser().then(me => {
            if (useUserStore.getState().token === token) applyProfile(token, me);
          }).catch(() => undefined);
        }
      } finally {
        polling = false;
      }
    };
    const timer = setInterval(() => void poll(), 2200);
    return () => { cancelled = true; clearInterval(timer); };
  }, [activePollSignature, token, applyProfile]);

  const toggleSfw = () => {
    if (sfw) {
      if (!window.confirm('关闭 SFW 安全模式后，将显示包含 18+ 成人向人体素体与内衣/性感穿搭在内的全部分类，确认已满 18 周岁并仅用于合规创作吗？')) {
        return;
      }
      setSfw(false);
      toast.success('已解锁完整分类');
    } else {
      setSfw(true);
      toast.success('已重新开启 SFW 安全过滤');
    }
  };

  const triggerSlotUpload = (target: 'portrait' | 'costume' | 'pose' | 'extra') => {
    slotFileTarget.current = target;
    fileInputRef.current?.click();
  };

  const handleFileInputChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    const target = slotFileTarget.current;
    try {
      if (target === 'extra') {
        const remaining = MAX_EXTRA_REFS - recipe.extras.length;
        if (remaining <= 0) {
          toast.error(`附加/商品参考图最多添加 ${MAX_EXTRA_REFS} 张`);
          return;
        }
        const added = await Promise.all(files.slice(0, remaining).map(f => readLocalFileAsSlot(f, '商品参考')));
        setRecipe(prev => ({ ...prev, extras: [...prev.extras, ...added] }));
        setManualPrompt(null);
      } else {
        const slot = await readLocalFileAsSlot(files[0], target === 'portrait' ? '上传人像' : target === 'costume' ? '上传服装' : '上传姿势');
        setRecipe(prev => ({ ...prev, [target]: slot }));
        setManualPrompt(null);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '读取图片失败');
    }
  };

  // Clipboard paste in Studio adds image directly to extras
  useEffect(() => {
    if (activeTab !== 'studio') return;
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA'].includes(target.tagName)) return;
      const items = Array.from(event.clipboardData?.items || []);
      const imgItem = items.find(i => i.type.startsWith('image/'));
      const file = imgItem?.getAsFile();
      if (!file) return;
      event.preventDefault();
      void readLocalFileAsSlot(file, '剪贴板参考图').then(slot => {
        setRecipe(prev => {
          if (prev.extras.length >= MAX_EXTRA_REFS) {
            toast.error(`附加参考图最多 ${MAX_EXTRA_REFS} 张`);
            return prev;
          }
          toast.success('已从剪贴板添加到商品/附加参考图');
          return { ...prev, extras: [...prev.extras, slot] };
        });
        setManualPrompt(null);
      }).catch(err => toast.error(err instanceof Error ? err.message : '粘贴失败'));
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [activeTab]);

  // Receive assets directly from Global Asset Tray
  useEffect(
    () =>
      subscribeTrayInject(injected => {
        const imgs = injected.filter(item => item.kind === 'image');
        if (!imgs.length) return;
        void (async () => {
          try {
            const slots: RecipeSlotRef[] = await Promise.all(
              imgs.slice(0, MAX_EXTRA_REFS + 2).map(async (entry, idx) => {
                const dataUrl = await toReferenceDataUrl(entry.url);
                return {
                  id: `tray:${Date.now()}:${idx}`,
                  source: 'upload' as const,
                  name: (entry.prompt || entry.sourceStudio || `托盘素材 #${idx + 1}`).slice(0, 32),
                  subtitle: `来自 ${entry.sourceStudio}`,
                  promptHint: entry.prompt?.slice(0, 120) || '',
                  thumbUrl: dataUrl,
                  imageUrl: dataUrl,
                  dataUrl,
                };
              }),
            );
            let targetDesc = '附加商品槽';
            setRecipe(prev => {
              if (slots.length === 1 && !prev.portrait) {
                targetDesc = '人像五官槽';
                return { ...prev, portrait: slots[0] };
              }
              if (slots.length === 1 && !prev.costume) {
                targetDesc = '服装穿搭槽';
                return { ...prev, costume: slots[0] };
              }
              const nextExtras = [...prev.extras, ...slots].slice(0, MAX_EXTRA_REFS);
              return { ...prev, extras: nextExtras };
            });
            setManualPrompt(null);
            setActiveTab('studio');
            toast.success(`已将 ${slots.length} 张托盘素材填入${targetDesc}`);
          } catch (error) {
            toast.error(error instanceof Error ? error.message : '接收托盘素材失败');
          }
        })();
      }),
    [],
  );

  const handleRandomRecipe = async () => {
    if (shuffling) return;
    setShuffling(true);
    try {
      const [portraits, costumes, poses] = await Promise.all([
        fetchPortraitCatalog({ sfw, page: 1, pageSize: 60 }).catch(() => null),
        fetchCostumeCatalog({ sfw, primaryCategory: '现实', page: 1, pageSize: 60 }).catch(() => null),
        fetchPoseCatalog({ sfw, grouped: true, page: 1, pageSize: 60 }).catch(() => null),
      ]);
      const pick = <T,>(arr: T[] | undefined): T | null => (arr && arr.length ? arr[Math.floor(Math.random() * arr.length)] : null);
      const pItem = pick(portraits?.items);
      const cItem = pick(costumes?.items as CostumeCatalogItem[] | undefined);
      const poseGroup = pick(poses?.items as PoseCatalogGroup[] | undefined);
      const poseVariant = poseGroup?.variants[0];

      if (!pItem && !cItem && !poseVariant) {
        toast.error('当前图库为空，请先上传自有素材或检查外部参考图库连接');
        return;
      }
      setRecipe(prev => ({
        ...prev,
        portrait: pItem ? portraitToSlot(pItem) : prev.portrait,
        costume: cItem ? costumeToSlot(cItem) : prev.costume,
        pose: poseVariant ? poseToSlot(poseVariant, false) : prev.pose,
      }));
      setManualPrompt(null);
      toast.success('已随机组合一套模特配方');
    } finally {
      setShuffling(false);
    }
  };

  const handlePreviewSheet = async () => {
    if (recipeSlotCount(recipe) === 0) {
      toast.error('请至少选择 1 张参考图再合成拼图');
      return;
    }
    setSheetBusy(true);
    try {
      const dataUrl = await stitchModelRecipeCanvas(recipe);
      setSheetPreviewUrl(dataUrl);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '生成拼图失败');
    } finally {
      setSheetBusy(false);
    }
  };

  const stageSlotToReferenceId = async (slot: RecipeSlotRef): Promise<string> => {
    if (slot.source === 'upload' && slot.dataUrl) {
      return (await uploadWorkspaceReference(slot.dataUrl)).id;
    }
    if (slot.source === 'team' && slot.assetId) {
      const variant = slot.hasDepth && slot.useDepth ? 'depth' : 'original';
      return (await stageModelReference({ source: 'asset', assetId: slot.assetId, variant })).id;
    }
    const extRef = activeSlotExternalRef(slot);
    if (slot.source === 'external' && extRef) {
      return (await stageModelReference({ source: 'external', externalRef: extRef })).id;
    }
    throw new Error(`参考图「${slot.name}」无法准备，请重新选择`);
  };

  const handleGenerate = async () => {
    if (submitting) return;
    if (!currentProviderObj || !selectedModel) {
      toast.error('尚未配置可用的图像模型渠道，请联系管理员在后台添加');
      return;
    }
    if (recipeSlotCount(recipe) === 0) {
      toast.error('请至少选择 1 项参考图（人像、服装、姿势或商品图）');
      return;
    }
    if (!effectivePrompt.trim()) {
      toast.error('请填写提示词');
      return;
    }

    setSubmitting(true);
    try {
      let referenceIds: string[];
      if (sendStitchedSheet) {
        const sheetDataUrl = await stitchModelRecipeCanvas(recipe);
        const sheetRef = await uploadWorkspaceReference(sheetDataUrl);
        referenceIds = [sheetRef.id];
      } else {
        const ordered: RecipeSlotRef[] = [
          ...(recipe.portrait ? [recipe.portrait] : []),
          ...(recipe.costume ? [recipe.costume] : []),
          ...(recipe.pose ? [recipe.pose] : []),
          ...recipe.extras,
        ];
        referenceIds = [];
        for (const slot of ordered) {
          referenceIds.push(await stageSlotToReferenceId(slot));
        }
      }

      const summary = buildRecipeSummary(recipe);
      const outputChoices = imageOutputChoices(currentProviderObj, selectedModel, {
        outputResolution: resolution || undefined,
        outputFormat,
      });
      const basePayload: GeneratePayload = {
        prompt: effectivePrompt.trim(),
        negPrompt: negPrompt.trim(),
        provider: currentProviderObj.provider,
        model: selectedModel,
        style: `model-design:${stylePresetId}`,
        aspectRatio,
        ...outputChoices,
        referenceIds,
        action: 'model-design',
      };

      const now = Date.now();
      const pendingSlots: StudioResultSlot[] = Array.from({ length: count }, (_, idx) => ({
        id: `temp-${now}-${idx}`,
        idempotencyKey: createIdempotencyKey(),
        status: 'pending',
        imageUrl: '',
        requestedRatio: aspectRatio,
        prompt: effectivePrompt.trim(),
        provider: currentProviderObj.provider,
        model: selectedModel,
        recipeSummary: summary,
        createdAt: now + idx,
      }));
      setResults(prev => [...pendingSlots, ...prev].slice(0, 32));

      let acceptedCount = 0;
      let ambiguousCount = 0;
      let failedCount = 0;
      await Promise.all(pendingSlots.map(async slot => {
        try {
          const accepted = await submitGenerationWithIdempotency(
            basePayload,
            slot.idempotencyKey,
            () => {
              if (useUserStore.getState().userId !== userId) {
                throw new DOMException('账号已切换', 'AbortError');
              }
            },
          );
          acceptedCount += 1;
          setResults(prev => prev.map(item => (item.id === slot.id ? {
            ...item,
            id: accepted.id,
            status: accepted.status || (accepted.pending ? 'pending' : 'completed'),
            imageUrl: accepted.imageUrl || item.imageUrl,
            error: undefined,
          } : item)));
        } catch (error) {
          const ambiguous = isAmbiguousGenerationError(error);
          if (ambiguous) ambiguousCount += 1;
          else failedCount += 1;
          setResults(prev => prev.map(item => (item.id === slot.id ? {
            ...item,
            status: ambiguous ? 'pending' : 'failed',
            error: ambiguous
              ? '提交结果待确认，正在自动通过幂等键恢复查询'
              : error instanceof Error ? error.message : '提交失败',
          } : item)));
        }
      }));
      if (failedCount === 0 && ambiguousCount === 0) {
        toast.success(`已提交 ${acceptedCount} 张模特设计任务到生成队列`);
      } else if (acceptedCount === 0 && ambiguousCount === 0) {
        toast.error('模特设计任务提交失败，请检查模型配置或剩余额度');
      } else {
        const parts = [
          acceptedCount > 0 ? `已提交 ${acceptedCount} 张` : '',
          ambiguousCount > 0 ? `${ambiguousCount} 张待确认` : '',
          failedCount > 0 ? `${failedCount} 张失败` : '',
        ].filter(Boolean);
        toast(parts.join('，'));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '提交模特设计任务失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleKeep = async (slot: StudioResultSlot) => {
    if (slot.id.startsWith('temp-')) return;
    const nextKeep = !slot.kept;
    try {
      await keepGeneratedImage(slot.id, nextKeep);
      setResults(prev => prev.map(item => (item.id === slot.id ? { ...item, kept: nextKeep } : item)));
      toast.success(nextKeep ? '已保留到画廊' : '已取消保留');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败');
    }
  };

  const slotCount = recipeSlotCount(recipe);
  const recipeSummary = useMemo(() => buildRecipeSummary(recipe), [recipe]);
  const totalPoses = (status?.external.counts.poses || 0) + (status?.team.counts.pose || 0);
  const totalCostumes = (status?.external.counts.costumes || 0) + (status?.team.counts.costume || 0);
  const totalPortraits = (status?.external.counts.portraits || 0) + (status?.team.counts.portrait || 0);

  return (
    <div className="model-design-page page-fill">
      <PageToolbar>
        <div className="md-toolbar">
          <div className="md-toolbar-tabs" role="tablist" aria-label="模特设计视图">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'studio'}
              className={`md-tab-btn${activeTab === 'studio' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('studio')}
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>合成台</span>
              {slotCount > 0 && <span className="md-tab-count is-accent">{slotCount}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'portraits'}
              className={`md-tab-btn${activeTab === 'portraits' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('portraits')}
            >
              <span>人像库</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'costumes'}
              className={`md-tab-btn${activeTab === 'costumes' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('costumes')}
            >
              <span>服装库</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'poses'}
              className={`md-tab-btn${activeTab === 'poses' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('poses')}
            >
              <span>姿势库</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'assets'}
              className={`md-tab-btn${activeTab === 'assets' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('assets')}
            >
              <span>自有库</span>
            </button>
          </div>
        </div>
      </PageToolbar>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple={slotFileTarget.current === 'extra'}
        className="hidden"
        onChange={e => void handleFileInputChange(e)}
      />

      {activeTab === 'studio' ? (
        <div className="md-studio-grid">
          {/* LEFT WORKBENCH: SCROLLABLE RECIPE & PROMPT + STICKY EXECUTION DOCK */}
          <section className="md-studio-left" aria-label="模特配方与参数配置">
            <div className="md-studio-scroll">
              {/* 01: 3 Core Slots */}
              <div className="md-section">
                <div className="md-section-head">
                  <h2 className="md-section-title">
                    <span className="md-section-index">01</span>
                    <span>三合一模特配方</span>
                  </h2>
                  <div className="md-head-actions">
                    <button
                      type="button"
                      className="btn-quiet btn-sm"
                      disabled={shuffling}
                      onClick={() => void handleRandomRecipe()}
                      title="从人像/服装/姿势库随机搭配一套灵感方案"
                    >
                      {shuffling ? <LoaderCircle size={13} className="animate-spin" /> : <Shuffle size={13} />}
                      <span>随机搭配</span>
                    </button>
                    {slotCount > 0 && (
                      <button
                        type="button"
                        className="btn-quiet btn-sm"
                        onClick={() => {
                          setRecipe({ portrait: null, costume: null, pose: null, extras: [] });
                          setManualPrompt(null);
                        }}
                      >
                        <Trash2 size={13} />
                        <span>清空</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="md-slots-grid">
                  {/* Slot A: Portrait */}
                  <div className={`md-slot-card${recipe.portrait ? ' is-filled' : ''}`}>
                    <div className="md-slot-head">
                      <span className="md-slot-label"><em>A</em> 人像</span>
                      {recipe.portrait && (
                        <button
                          type="button"
                          className="md-slot-clear"
                          aria-label="清空人像"
                          onClick={() => { setRecipe(prev => ({ ...prev, portrait: null })); setManualPrompt(null); }}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                    <div className="md-slot-media">
                      {recipe.portrait ? (
                        <>
                          <img
                            src={activeSlotThumbUrl(recipe.portrait)}
                            alt={recipe.portrait.name}
                            className="is-cover"
                            onClick={() => setLightbox({ src: activeSlotImageUrl(recipe.portrait!), title: recipe.portrait!.name, subtitle: recipe.portrait!.subtitle })}
                          />
                          <div className="md-slot-hover-bar">
                            <button type="button" onClick={() => setActiveTab('portraits')}>换图</button>
                            <button type="button" onClick={() => triggerSlotUpload('portrait')}>上传</button>
                          </div>
                        </>
                      ) : (
                        <div className="md-slot-empty">
                          <button type="button" className="md-slot-pick-area" onClick={() => setActiveTab('portraits')}>
                            <span className="md-slot-icon"><UserRound size={17} /></span>
                            <strong>选模特人像</strong>
                            <small>五官与发型</small>
                          </button>
                          <button type="button" className="md-slot-upload-link" onClick={() => triggerSlotUpload('portrait')}>
                            本地上传
                          </button>
                        </div>
                      )}
                    </div>
                    {recipe.portrait && (
                      <div className="md-slot-foot">
                        <span className="md-slot-name" title={recipe.portrait.name}>{recipe.portrait.name}</span>
                      </div>
                    )}
                  </div>

                  {/* Slot B: Costume */}
                  <div className={`md-slot-card${recipe.costume ? ' is-filled' : ''}`}>
                    <div className="md-slot-head">
                      <span className="md-slot-label"><em>B</em> 服装</span>
                      {recipe.costume && (
                        <button
                          type="button"
                          className="md-slot-clear"
                          aria-label="清空服装"
                          onClick={() => { setRecipe(prev => ({ ...prev, costume: null })); setManualPrompt(null); }}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                    <div className="md-slot-media">
                      {recipe.costume ? (
                        <>
                          <img
                            src={activeSlotThumbUrl(recipe.costume)}
                            alt={recipe.costume.name}
                            className="is-cover"
                            onClick={() => setLightbox({ src: activeSlotImageUrl(recipe.costume!), title: recipe.costume!.name, subtitle: recipe.costume!.subtitle })}
                          />
                          <div className="md-slot-hover-bar">
                            <button type="button" onClick={() => setActiveTab('costumes')}>换图</button>
                            <button type="button" onClick={() => triggerSlotUpload('costume')}>上传</button>
                          </div>
                        </>
                      ) : (
                        <div className="md-slot-empty">
                          <button type="button" className="md-slot-pick-area" onClick={() => setActiveTab('costumes')}>
                            <span className="md-slot-icon"><Layers size={17} /></span>
                            <strong>选服装穿搭</strong>
                            <small>版型与材质</small>
                          </button>
                          <button type="button" className="md-slot-upload-link" onClick={() => triggerSlotUpload('costume')}>
                            本地上传
                          </button>
                        </div>
                      )}
                    </div>
                    {recipe.costume && (
                      <div className="md-slot-foot">
                        <span className="md-slot-name" title={recipe.costume.name}>{recipe.costume.name}</span>
                        {recipe.costume.views && recipe.costume.views.length > 1 && (
                          <div className="md-slot-toggle-row">
                            {recipe.costume.views.map(v => (
                              <button
                                key={v.id}
                                type="button"
                                className={`md-angle-pill${recipe.costume?.selectedViewId === v.id ? ' is-active' : ''}`}
                                onClick={() => {
                                  setRecipe(prev => prev.costume ? { ...prev, costume: { ...prev.costume, selectedViewId: v.id } } : prev);
                                  setManualPrompt(null);
                                }}
                              >
                                {v.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Slot C: Pose (with White Model | Depth Map switch) */}
                  <div className={`md-slot-card${recipe.pose ? ' is-filled' : ''}`}>
                    <div className="md-slot-head">
                      <span className="md-slot-label"><em>C</em> 姿势</span>
                      {recipe.pose && (
                        <button
                          type="button"
                          className="md-slot-clear"
                          aria-label="清空姿势"
                          onClick={() => { setRecipe(prev => ({ ...prev, pose: null })); setManualPrompt(null); }}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                    <div className="md-slot-media">
                      {recipe.pose ? (
                        <>
                          <img
                            src={activeSlotThumbUrl(recipe.pose)}
                            alt={recipe.pose.name}
                            onClick={() => setLightbox({ src: activeSlotImageUrl(recipe.pose!), title: recipe.pose!.name, subtitle: recipe.pose!.subtitle })}
                          />
                          <div className="md-slot-hover-bar">
                            <button type="button" onClick={() => setActiveTab('poses')}>换图</button>
                            <button type="button" onClick={() => triggerSlotUpload('pose')}>上传</button>
                          </div>
                        </>
                      ) : (
                        <div className="md-slot-empty">
                          <button type="button" className="md-slot-pick-area" onClick={() => setActiveTab('poses')}>
                            <span className="md-slot-icon"><Sparkles size={17} /></span>
                            <strong>选动作姿势</strong>
                            <small>白模 / 深度图</small>
                          </button>
                          <button type="button" className="md-slot-upload-link" onClick={() => triggerSlotUpload('pose')}>
                            本地上传
                          </button>
                        </div>
                      )}
                    </div>
                    {recipe.pose && (
                      <div className="md-slot-foot">
                        <span className="md-slot-name" title={recipe.pose.name}>{recipe.pose.name}</span>
                        {recipe.pose.hasDepth && (
                          <div className="md-depth-toggle" role="group" aria-label="姿势图类型切换">
                            <button
                              type="button"
                              className={!recipe.pose.useDepth ? 'is-active' : ''}
                              onClick={() => {
                                setRecipe(prev => prev.pose ? { ...prev, pose: { ...prev.pose, useDepth: false } } : prev);
                                setManualPrompt(null);
                              }}
                            >
                              白模
                            </button>
                            <button
                              type="button"
                              className={recipe.pose.useDepth ? 'is-active' : ''}
                              onClick={() => {
                                setRecipe(prev => prev.pose ? { ...prev, pose: { ...prev.pose, useDepth: true } } : prev);
                                setManualPrompt(null);
                              }}
                            >
                              深度图
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* 02: Extra Product / Scene Reference Images (+N) */}
              <div className="md-section">
                <div className="md-section-head">
                  <h2 className="md-section-title">
                    <span className="md-section-index">02</span>
                    <span>商品与场景参考（{recipe.extras.length}/{MAX_EXTRA_REFS}）</span>
                  </h2>
                  {slotCount > 0 && (
                    <button
                      type="button"
                      className="btn-quiet btn-sm"
                      disabled={sheetBusy}
                      onClick={() => void handlePreviewSheet()}
                    >
                      {sheetBusy ? <LoaderCircle size={12} className="animate-spin" /> : <Grid size={12} />}
                      <span>合成拼图预览</span>
                    </button>
                  )}
                </div>
                <div className="md-extras-strip">
                  {recipe.extras.map(extra => (
                    <div key={extra.id} className="md-extra-chip" title={extra.name}>
                      <img
                        src={activeSlotThumbUrl(extra)}
                        alt={extra.name}
                        onClick={() => setLightbox({ src: activeSlotImageUrl(extra), title: extra.name })}
                      />
                      <button
                        type="button"
                        className="md-extra-remove"
                        aria-label={`移除 ${extra.name}`}
                        onClick={() => {
                          setRecipe(prev => ({ ...prev, extras: prev.extras.filter(x => x.id !== extra.id) }));
                          setManualPrompt(null);
                        }}
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                  {recipe.extras.length < MAX_EXTRA_REFS && (
                    <div className="md-extra-actions">
                      <button type="button" className="md-extra-add" onClick={() => triggerSlotUpload('extra')}>
                        <ImagePlus size={14} />
                        <span>上传商品图（支持 Ctrl+V）</span>
                      </button>
                      <button type="button" className="md-extra-add" onClick={() => setActiveTab('assets')}>
                        <PackagePlus size={14} />
                        <span>自有库</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* 03: Style Presets & Prompt */}
              <div className="md-section">
                <div className="md-section-head">
                  <h2 className="md-section-title">
                    <span className="md-section-index">03</span>
                    <span>画风预设与结构化提示词</span>
                  </h2>
                  {manualPrompt !== null ? (
                    <button
                      type="button"
                      className="btn-quiet btn-sm"
                      onClick={() => setManualPrompt(null)}
                    >
                      <RefreshCw size={12} />
                      <span>恢复自动拼装</span>
                    </button>
                  ) : (
                    <span className="md-auto-pill">自动联动</span>
                  )}
                </div>

                <div className="md-style-chips" role="group" aria-label="画风预设">
                  {MODEL_STYLE_PRESETS.map(preset => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`md-style-chip${stylePresetId === preset.id ? ' is-active' : ''}`}
                      onClick={() => {
                        setStylePresetId(preset.id);
                        setManualPrompt(null);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <input
                  className="input-field md-compact-input"
                  value={customNote}
                  onChange={e => {
                    setCustomNote(e.target.value);
                    setManualPrompt(null);
                  }}
                  placeholder="补充动作或商品细节（可选）：例如「右手轻握白色保温杯、窗边晨光」"
                />

                <textarea
                  aria-label="最终合成提示词"
                  className="md-prompt-textarea"
                  value={effectivePrompt}
                  onChange={e => setManualPrompt(e.target.value)}
                  placeholder="选择上方参考图后自动拼装结构化中文指令，也可直接编辑微调…"
                />

                <details className="md-advanced-details">
                  <summary>
                    <SlidersHorizontal size={13} aria-hidden="true" />
                    <span>高级选项（传入方式 · 输出格式 · 负向词）</span>
                  </summary>
                  <div className="md-advanced-body">
                    <div className="md-param-field">
                      <span className="md-param-label">参考图传入方式</span>
                      <div className="md-pass-mode" role="group" aria-label="参考图传入方式">
                        <button
                          type="button"
                          className={`md-pass-option${!sendStitchedSheet ? ' is-active' : ''}`}
                          onClick={() => { setSendStitchedSheet(false); setManualPrompt(null); }}
                        >
                          <span>多图分别传入（推荐）</span>
                        </button>
                        <button
                          type="button"
                          className={`md-pass-option${sendStitchedSheet ? ' is-active' : ''}`}
                          onClick={() => { setSendStitchedSheet(true); setManualPrompt(null); }}
                        >
                          <span>三合一拼图传入</span>
                        </button>
                      </div>
                    </div>

                    <div className="md-param-field">
                      <span className="md-param-label">图片编码格式</span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(['jpeg', 'png', 'webp'] as const).map(fmt => (
                          <button
                            key={fmt}
                            type="button"
                            className={`md-pass-option${outputFormat === fmt ? ' is-active' : ''}`}
                            onClick={() => setOutputFormat(fmt)}
                          >
                            {fmt.toUpperCase()}
                          </button>
                        ))}
                      </div>
                    </div>

                    <label className="md-param-field">
                      <span className="md-param-label">负向提示词</span>
                      <input
                        className="input-field md-compact-input"
                        value={negPrompt}
                        onChange={e => setNegPrompt(e.target.value)}
                        placeholder="排除不希望出现的元素…"
                        aria-label="负向提示词"
                      />
                    </label>
                  </div>
                </details>
              </div>
            </div>

            {/* STICKY EXECUTION DOCK: ALWAYS ACCESSIBLE */}
            <div className="md-studio-dock">
              {providersError ? (
                <div className="mb-2">
                  <CatalogStatusAlert
                    kind="error"
                    endpoint="GET /api/config/providers/image"
                    capability="商业模特生成"
                    detail={providersError}
                    retrying={providersLoading}
                    onRetry={() => loadProviders(true)}
                  />
                </div>
              ) : !providersLoading && !providers.length ? (
                <div className="mb-2">
                  <CatalogStatusAlert
                    kind="empty"
                    endpoint="GET /api/config/providers/image"
                    capability="商业模特生成"
                    detail={
                      rawProviderCount === 0
                        ? '接口正常，但管理后台尚未启用任何图片模型渠道。'
                        : '已检测到图片渠道，但渠道的模型列表为空；请在管理后台为渠道勾选生图模型。'
                    }
                    retrying={providersLoading}
                    onRetry={() => loadProviders(true)}
                  />
                </div>
              ) : null}

              <div className="md-dock-params">
                <select
                  className="md-dock-select"
                  aria-label="图像模型渠道"
                  value={selectedProvider}
                  onChange={e => setSelectedProvider(e.target.value)}
                  disabled={!providers.length}
                >
                  {!providers.length && (
                    <option value="">
                      {providersLoading ? '正在加载模型渠道…' : providersError ? '渠道加载失败' : '暂无可用渠道'}
                    </option>
                  )}
                  {providers.map(p => (
                    <option key={p.provider} value={p.provider}>{p.label}</option>
                  ))}
                </select>

                <select
                  className="md-dock-select"
                  aria-label="生图模型"
                  value={selectedModel}
                  onChange={e => setSelectedModel(e.target.value)}
                  disabled={!currentProviderObj?.models.length}
                >
                  {currentProviderObj?.models.map(m => (
                    <option key={m} value={m}>{providerModelLabel(currentProviderObj, m)}</option>
                  ))}
                </select>
              </div>

              <div className="md-dock-specs">
                <select
                  className="md-dock-select"
                  aria-label="画幅比例"
                  value={aspectRatio}
                  onChange={e => setAspectRatio(e.target.value as ImageAspectRatio)}
                >
                  {availableAspectRatios.map(r => (
                    <option key={r} value={r}>{r}{r === '3:4' ? ' 竖版' : r === '1:1' ? ' 方图' : ''}</option>
                  ))}
                </select>

                <select
                  className="md-dock-select"
                  aria-label="输出清晰度"
                  value={resolution && availableResolutions.includes(resolution) ? resolution : ''}
                  disabled={!availableResolutions.length}
                  onChange={e => setResolution((e.target.value || '') as ImageOutputResolution | '')}
                >
                  <option value="">模型默认</option>
                  {availableResolutions.map(r => (
                    <option key={r} value={r}>
                      {r === '1k' ? '1K 标准' : r === '2k' ? '2K 高清' : '4K 超清'}
                    </option>
                  ))}
                </select>

                <select
                  className="md-dock-select"
                  aria-label="生成张数"
                  value={count}
                  onChange={e => setCount(Number(e.target.value))}
                >
                  {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n} 张</option>)}
                </select>
              </div>

              <div className="md-submit-row">
                <button
                  type="button"
                  className="btn-primary md-generate-btn"
                  disabled={submitting || !providers.length || slotCount === 0}
                  onClick={() => void handleGenerate()}
                >
                  {submitting ? <LoaderCircle size={15} className="animate-spin" /> : <Wand2 size={15} />}
                  <span>
                    {submitting
                      ? '正在提交队列…'
                      : slotCount === 0
                        ? '请先选择至少 1 项参考图'
                        : `开始生成模特图${count > 1 ? ` (×${count})` : ''}`}
                  </span>
                </button>
              </div>
            </div>
          </section>

          {/* RIGHT STAGE: LIVE RESULTS & ATELIER SHOWCASE */}
          <section className="md-studio-right" data-backdrop={backdrop} aria-label="模特设计生成结果">
            <header className="md-results-header">
              <div className="md-results-heading">
                <h2>模特成图画板</h2>
                {slotCount > 0 ? (
                  <span className="md-active-recipe-note" title={recipeSummary}>{recipeSummary}</span>
                ) : (
                  <span className="md-active-recipe-note">支持结果一键保留画廊、转入自有库、蒙版精修或生成短视频</span>
                )}
              </div>
              <div className="md-results-header-actions">
                <OpticalBackdropSwitch value={backdrop} onChange={setBackdrop} compact />
                {slotCount > 0 && (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={sheetBusy}
                    onClick={() => void handlePreviewSheet()}
                  >
                    <Grid size={13} />
                    <span>参考拼图</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`md-sfw-btn${!sfw ? ' is-unlocked' : ''}`}
                  onClick={toggleSfw}
                  title={sfw ? '当前已开启 SFW 安全过滤，点击可解锁全部分类' : '当前已解锁全部分类，点击重新开启安全过滤'}
                >
                  {sfw ? <Shield size={13} aria-hidden="true" /> : <ShieldAlert size={13} aria-hidden="true" />}
                  <span>{sfw ? 'SFW 安全' : '全部分类'}</span>
                </button>
                <button
                  type="button"
                  className="md-upload-trigger"
                  onClick={() => {
                    setEditingAsset(null);
                    setPromoteGeneration(null);
                    setUploadInitialKind('portrait');
                    setUploadModalOpen(true);
                  }}
                >
                  <Upload size={13} aria-hidden="true" />
                  <span>上传素材</span>
                </button>
                {results.length > 0 && (
                  <span className="md-session-count">本会话 {results.length} 张</span>
                )}
              </div>
            </header>

            <div className="md-results-body">
              {results.length === 0 ? (
                <div className="md-empty-stage">
                  <div className="md-showcase-card">
                    <span className="md-showcase-badge">
                      <Sparkles size={12} />
                      <span>MODEL DESIGN ATELIER · 3+N 多参考融合</span>
                    </span>
                    <h3>像搭积木一样，定制专属商业模特图</h3>
                    <p>
                      分别指定模特的<strong>五官人像</strong>、<strong>服装穿搭</strong>与<strong>动作构图（白模/深度图）</strong>，
                      再附上你的商品实拍图，由全站图像队列稳定异步渲染成片。
                    </p>

                    <div className="md-workflow-cards">
                      <button type="button" className={`md-workflow-step${recipe.portrait ? ' is-done' : ''}`} onClick={() => setActiveTab('portraits')}>
                        <div className="md-workflow-step-top">
                          <span className="md-workflow-num">A · 人像</span>
                          {recipe.portrait && <CheckCircle2 size={14} className="text-[var(--status-success)]" />}
                        </div>
                        <strong>{recipe.portrait ? recipe.portrait.name : '挑选模特面孔'}</strong>
                        <small>{recipe.portrait ? recipe.portrait.subtitle : `${totalPortraits || '370+'} 款商业人像与自有模特`}</small>
                      </button>

                      <button type="button" className={`md-workflow-step${recipe.costume ? ' is-done' : ''}`} onClick={() => setActiveTab('costumes')}>
                        <div className="md-workflow-step-top">
                          <span className="md-workflow-num">B · 服装</span>
                          {recipe.costume && <CheckCircle2 size={14} className="text-[var(--status-success)]" />}
                        </div>
                        <strong>{recipe.costume ? recipe.costume.name : '搭配穿搭造型'}</strong>
                        <small>{recipe.costume ? recipe.costume.subtitle : `${totalCostumes || '2500+'} 套日常/时装/历代服饰`}</small>
                      </button>

                      <button type="button" className={`md-workflow-step${recipe.pose ? ' is-done' : ''}`} onClick={() => setActiveTab('poses')}>
                        <div className="md-workflow-step-top">
                          <span className="md-workflow-num">C · 姿势</span>
                          {recipe.pose && <CheckCircle2 size={14} className="text-[var(--status-success)]" />}
                        </div>
                        <strong>{recipe.pose ? recipe.pose.name : '锁定动作与视角'}</strong>
                        <small>{recipe.pose ? recipe.pose.subtitle : `${totalPoses || '3200+'} 组多视角素体与深度图`}</small>
                      </button>
                    </div>

                    <div className="md-showcase-actions">
                      <button type="button" className="btn-primary" disabled={shuffling} onClick={() => void handleRandomRecipe()}>
                        {shuffling ? <LoaderCircle size={14} className="animate-spin" /> : <Shuffle size={14} />}
                        <span>随机搭配一套灵感配方</span>
                      </button>
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => {
                          setEditingAsset(null);
                          setPromoteGeneration(null);
                          setUploadInitialKind('product');
                          setUploadModalOpen(true);
                        }}
                      >
                        <Upload size={14} />
                        <span>上传自有模特 / 商品</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="md-results-grid">
                  {results.map(slot => {
                    const stageRatio = slot.width && slot.height
                      ? `${slot.width} / ${slot.height}`
                      : slot.requestedRatio
                        ? slot.requestedRatio.replace(':', ' / ')
                        : undefined;
                    const downloadExt = slot.imageUrl.match(/\.(png|jpe?g|webp|gif|svg)(?:[?#]|$)/i)?.[1]?.toLowerCase() || outputFormat;
                    return (
                    <article key={slot.id} className="md-result-card">
                      <div className="md-result-stage" style={stageRatio ? { aspectRatio: stageRatio } : undefined}>
                        {slot.status === 'completed' && slot.imageUrl ? (
                          <>
                            <img
                              src={slot.thumbnailUrl || slot.imageUrl}
                              alt={slot.recipeSummary}
                              onLoad={event => {
                                if (slot.width && slot.height) return;
                                const el = event.currentTarget;
                                if (!slot.thumbnailUrl && el.naturalWidth > 0 && el.naturalHeight > 0) {
                                  setResults(prev => prev.map(item => (
                                    item.id === slot.id && !item.width && !item.height
                                      ? { ...item, width: el.naturalWidth, height: el.naturalHeight }
                                      : item
                                  )));
                                }
                              }}
                              onClick={() => setLightbox({ src: slot.imageUrl, title: slot.recipeSummary, subtitle: slot.prompt })}
                            />
                            <div className="md-result-overlay-top">
                              {slot.kept && <span className="md-badge is-kept">已保留画廊</span>}
                              <div className="md-result-quick-icons">
                                <button
                                  type="button"
                                  className="md-glass-icon-btn"
                                  title="放大查看"
                                  aria-label="放大查看"
                                  onClick={() => setLightbox({ src: slot.imageUrl, title: slot.recipeSummary, subtitle: slot.prompt })}
                                >
                                  <Eye size={13} />
                                </button>
                                <a
                                  href={slot.imageUrl}
                                  download={`tuhui-model-${slot.id.slice(0, 8)}.${downloadExt}`}
                                  className="md-glass-icon-btn"
                                  title="下载原图"
                                  aria-label="下载原图"
                                >
                                  <Download size={13} />
                                </a>
                              </div>
                            </div>
                          </>
                        ) : slot.status === 'failed' ? (
                          <div className="md-result-status-box">
                            <span className="text-xs font-semibold text-[var(--status-danger)]">生成失败</span>
                            <span className="text-xs text-[var(--fg-subtle)]">{slot.error || '上游模型返回错误'}</span>
                          </div>
                        ) : (
                          <div className="md-result-status-box">
                            <LoaderCircle size={24} className="animate-spin text-[var(--accent)]" />
                            <span>{phaseText(slot)}</span>
                            {slot.expectedMs ? (
                              <span className="text-[11px] text-[var(--fg-subtle)]">预计约 {Math.max(5, Math.round(slot.expectedMs / 1000))} 秒</span>
                            ) : null}
                          </div>
                        )}
                      </div>

                      <div className="md-result-body">
                        <div className="md-result-meta">
                          <span>{slot.model}</span>
                          {slot.width && slot.height ? <span className="tabular">{slot.width}×{slot.height}</span> : null}
                          {slot.duration ? <span>{(slot.duration / 1000).toFixed(1)}s</span> : null}
                        </div>
                        <p className="md-result-summary" title={slot.recipeSummary}>{slot.recipeSummary}</p>

                        {slot.status === 'completed' && slot.imageUrl && (
                          <>
                            <div className="md-result-actions">
                              <button
                                type="button"
                                className={slot.kept ? 'btn-primary btn-sm flex-1' : 'btn-ghost btn-sm flex-1'}
                                onClick={() => void handleToggleKeep(slot)}
                              >
                                {slot.kept ? <BookmarkCheck size={13} /> : <BookmarkPlus size={13} />}
                                <span>{slot.kept ? '已保留' : '保留画廊'}</span>
                              </button>
                              <button
                                type="button"
                                className="btn-ghost btn-sm flex-1"
                                onClick={() => {
                                  setEditingAsset(null);
                                  setUploadInitialKind('portrait');
                                  setPromoteGeneration({
                                    id: slot.id,
                                    previewUrl: slot.thumbnailUrl || slot.imageUrl,
                                    defaultName: slot.recipeSummary.slice(0, 48),
                                    defaultPrompt: slot.prompt,
                                  });
                                  setUploadModalOpen(true);
                                }}
                                title="收录到团队自有模特/服装/姿势库长期复用"
                              >
                                <FolderPlus size={13} />
                                <span>存自有库</span>
                              </button>
                            </div>
                            <AssetActions
                              imageUrl={slot.imageUrl}
                              prompt={slot.prompt}
                              model={slot.model}
                              width={slot.width ?? undefined}
                              height={slot.height ?? undefined}
                              sourceRef={{ page: '/model-design' }}
                            />
                          </>
                        )}
                      </div>
                    </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      ) : (
        <ModelLibraryBrowser
          tab={activeTab}
          sfw={sfw}
          onToggleSfw={toggleSfw}
          recipe={recipe}
          refreshVersion={refreshVersion}
          onBackToStudio={() => setActiveTab('studio')}
          onSelectPortrait={slot => {
            setRecipe(prev => ({ ...prev, portrait: slot }));
            setManualPrompt(null);
            toast.success(`已设为人像：${slot.name}`);
          }}
          onSelectCostume={slot => {
            setRecipe(prev => ({ ...prev, costume: slot }));
            setManualPrompt(null);
            toast.success(`已设为服装：${slot.name}`);
          }}
          onSelectPose={slot => {
            setRecipe(prev => ({ ...prev, pose: slot }));
            setManualPrompt(null);
            toast.success(`已设为姿势：${slot.name}${slot.useDepth ? '（深度图）' : ''}`);
          }}
          onAddExtra={slot => {
            setRecipe(prev => {
              if (prev.extras.some(x => x.id === slot.id)) {
                toast.success('该素材已在附加参考中');
                return prev;
              }
              if (prev.extras.length >= MAX_EXTRA_REFS) {
                toast.error(`附加/商品参考图最多添加 ${MAX_EXTRA_REFS} 张`);
                return prev;
              }
              toast.success(`已加入商品/附加参考：${slot.name}`);
              return { ...prev, extras: [...prev.extras, slot] };
            });
            setManualPrompt(null);
          }}
          onOpenLightbox={setLightbox}
          onOpenUpload={kind => {
            setEditingAsset(null);
            setPromoteGeneration(null);
            setUploadInitialKind(kind);
            setUploadModalOpen(true);
          }}
          onEditAsset={asset => {
            setPromoteGeneration(null);
            setEditingAsset(asset);
            setUploadModalOpen(true);
          }}
          onAssetMutated={() => {
            setRefreshVersion(v => v + 1);
            loadStatus();
          }}
        />
      )}

      {/* Upload / Edit / Promote to Own Asset Library Modal */}
      <UploadModelAssetModal
        open={uploadModalOpen}
        initialKind={uploadInitialKind}
        editingAsset={editingAsset}
        fromGeneration={promoteGeneration}
        onClose={() => setUploadModalOpen(false)}
        onSaved={() => {
          setRefreshVersion(v => v + 1);
          loadStatus();
        }}
      />

      {/* Contact Sheet Preview Modal */}
      <Dialog
        open={Boolean(sheetPreviewUrl)}
        onClose={() => setSheetPreviewUrl('')}
        title="模特参考拼图预览"
        size="lg"
      >
        {sheetPreviewUrl && (
          <div className="space-y-3 p-5">
            <p className="m-0 text-xs text-[var(--fg-subtle)]">
              可用于本地存档、分享给设计师，或在左侧高级选项中开启「三合一拼图传入」直接提交给生图模型。
            </p>
            <div className="max-h-[68vh] overflow-auto rounded-xl border border-[var(--line)] bg-[#0f1218] p-2">
              <img src={sheetPreviewUrl} alt="模特参考拼图" className="mx-auto max-h-[64vh] w-auto object-contain" />
            </div>
            <div className="flex items-center justify-end gap-2">
              <a href={sheetPreviewUrl} download={`tuhui-model-sheet-${Date.now()}.jpg`} className="btn-primary btn-sm">
                <Download size={14} />
                <span>下载高清拼图</span>
              </a>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setSheetPreviewUrl('')}>关闭</button>
            </div>
          </div>
        )}
      </Dialog>

      {/* Lightbox Modal */}
      <Dialog
        open={Boolean(lightbox)}
        onClose={() => setLightbox(null)}
        title={lightbox?.title || '参考图预览'}
        size="lg"
      >
        {lightbox && (
          <div className="space-y-3 p-5">
            {lightbox.subtitle && (
              <p className="m-0 text-xs leading-5 text-[var(--fg-subtle)]">{lightbox.subtitle}</p>
            )}
            <div className="flex max-h-[70vh] items-center justify-center overflow-auto rounded-xl border border-[var(--line)] bg-[var(--bg-media)] p-2">
              <img src={lightbox.src} alt={lightbox.title} className="max-h-[66vh] w-auto object-contain" />
            </div>
            <div className="flex items-center justify-end gap-2">
              {lightbox.onPick && (
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  onClick={() => {
                    lightbox.onPick?.();
                    setLightbox(null);
                  }}
                >
                  <Sparkles size={14} />
                  <span>{lightbox.pickLabel || '加入当前配方'}</span>
                </button>
              )}
              <a href={lightbox.src} download className="btn-ghost btn-sm">
                <Download size={14} />
                <span>下载原图</span>
              </a>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setLightbox(null)}>关闭</button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
