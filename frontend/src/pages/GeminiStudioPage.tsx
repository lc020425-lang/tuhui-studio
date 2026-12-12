import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Bookmark,
  BookmarkCheck,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Download,
  ExternalLink,
  Film,
  Gem,
  GitBranch,
  Globe,
  ImagePlus,
  Layers,
  LoaderCircle,
  Package,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Unlink2,
  X,
  ZoomIn,
} from 'lucide-react';
import { Link, UNSAFE_LocationContext, UNSAFE_NavigationContext, useInRouterContext } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useStudioPanels } from '../features/studio/useStudioPanels';
import { PageToolbar } from '../components/layout/PageToolbar';
import { ImageLightbox } from '../components/common/ImageLightbox';
import { ImageCompareModal } from '../components/common/ImageCompareModal';
import { AssetActions } from '../components/workspace/AssetActions';
import { getCurrentUser, keepGeneratedImage } from '../api';
import { useUserStore } from '../store';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { handOffAsset, takeAssetDraft } from '../services/assetHandoff';
import { subscribeTrayInject } from '../services/assetTray';
import { OpticalBackdropSwitch, useOpticalBackdrop } from '../components/common/OpticalBackdropSwitch';
import { toReferenceDataUrl } from '../services/referenceImages';
import {
  createGeminiStudioSession,
  deleteGeminiStudioSession,
  getGeminiStudioModels,
  getGeminiStudioSession,
  getGeminiStudioTurn,
  listGeminiStudioSessions,
  stageGeminiStudioReference,
  submitGeminiStudioTurn,
  updateGeminiStudioSession,
} from '../modules/gemini-studio/api';
import {
  GEMINI_RATIO_DESCRIPTORS,
  GEMINI_STUDIO_TEMPLATES,
  REFERENCE_ROLE_LABEL_MAP,
  REFERENCE_ROLE_OPTIONS,
  SYSTEM_INSTRUCTION_PRESETS,
  THINKING_LEVEL_OPTIONS,
  type GeminiStudioStarterTemplate,
} from '../modules/gemini-studio/presets';
import type {
  GeminiAspectRatio,
  GeminiImageSize,
  GeminiReferenceRole,
  GeminiStudioModelOption,
  GeminiStudioSessionView,
  GeminiStudioTurnView,
  GeminiThinkingLevel,
  LocalStudioReference,
} from '../modules/gemini-studio/types';
import '../styles/gemini-studio.css';

const ACCEPTED_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
const POLL_INTERVAL_MS = 1800;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!ACCEPTED_MIME.has(file.type)) {
      reject(new Error('仅支持 PNG、JPG 或 WebP 图片'));
      return;
    }
    if (file.size > MAX_REFERENCE_BYTES) {
      reject(new Error(`图片 ${file.name || ''} 超过 10 MB 限制`));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('图片读取失败'));
    };
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

function createClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `gs-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatDuration(ms: number | null): string {
  if (!ms || ms <= 0) return '';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function phaseLabel(turn: GeminiStudioTurnView): string {
  if (turn.status === 'pending') return '已入队，等待 Worker 调度…';
  if (turn.phase === 'download') return '模型已返回，正在原图无损落盘…';
  if (turn.phase === 'generate') {
    return turn.thinkingLevel === 'high'
      ? 'Gemini 正在深度思考构图并绘制原图…'
      : 'Gemini 正在思考与绘制原图…';
  }
  return '正在连接 Gemini 上游通道…';
}

function thinkingLevelLabel(level: GeminiThinkingLevel | null): string {
  return THINKING_LEVEL_OPTIONS.find(item => item.value === level)?.label ?? '';
}

function GptStudioShortcut() {
  const inRouter = useInRouterContext();
  if (!inRouter) return null;
  return (
    <Link to="/workspace" className="studio-switch-link" title="透明底免抠、高保真锁商品、16 图融合与 1–8 张批量并发">
      <Package size={14} aria-hidden="true" />
      <span>GPT 电商工坊</span>
    </Link>
  );
}

function formatShortTime(iso: string): string {
  try {
    const date = new Date(iso);
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    return sameDay
      ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
  } catch {
    return '';
  }
}

export function GeminiStudioPage() {
  const token = useUserStore(state => state.token);
  const applyProfile = useUserStore(state => state.applyProfile);

  const [models, setModels] = useState<GeminiStudioModelOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState('');

  const [sessions, setSessions] = useState<GeminiStudioSessionView[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<GeminiStudioSessionView | null>(null);
  const [turns, setTurns] = useState<GeminiStudioTurnView[]>([]);
  const [sessionLoading, setSessionLoading] = useState(false);

  // Selected model & native Gemini parameters
  const [selectedModelKey, setSelectedModelKey] = useState('');
  const [aspectRatio, setAspectRatio] = useState<GeminiAspectRatio>('1:1');
  const [imageSize, setImageSize] = useState<GeminiImageSize>('2K');
  const [thinkingLevel, setThinkingLevel] = useState<GeminiThinkingLevel>('high');
  const [includeThoughts, setIncludeThoughts] = useState(true);
  const [googleSearch, setGoogleSearch] = useState(false);
  const [systemInstruction, setSystemInstruction] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [seedInput, setSeedInput] = useState('');

  // Composer & multi-turn branch context
  const [prompt, setPrompt] = useState('');
  const [references, setReferences] = useState<LocalStudioReference[]>([]);
  const [parentTurnId, setParentTurnId] = useState<string | null>(null);
  const [detachedRoot, setDetachedRoot] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dragging, setDragging] = useState(false);

  const inRouter = useInRouterContext();
  const navigation = useContext(UNSAFE_NavigationContext);
  const location = useContext(UNSAFE_LocationContext)?.location;
  const [handoffTurnId, setHandoffTurnId] = useState<string | null>(null);
  const [keepingTurnId, setKeepingTurnId] = useState<string | null>(null);
  const [backdrop, setBackdrop] = useOpticalBackdrop();

  // UI overlays & side panels
  const { leftOpen, rightOpen, toggle, onDismissDrawer } = useStudioPanels();
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [lightboxTurn, setLightboxTurn] = useState<GeminiStudioTurnView | null>(null);
  const [compareState, setCompareState] = useState<{
    beforeUrl: string;
    afterUrl: string;
    beforeLabel: string;
    afterLabel: string;
    title: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);

  const selectedModel = useMemo(() => {
    if (!models.length) return null;
    if (selectedModelKey) {
      const matched = models.find(item => `${item.provider}|${item.model}` === selectedModelKey);
      if (matched) return matched;
    }
    return models[0];
  }, [models, selectedModelKey]);

  const activeModelName = activeSession?.model || selectedModel?.model;

  const handoffFirstLastToVideo = useCallback(
    async (beforeTurn: GeminiStudioTurnView, afterTurn: GeminiStudioTurnView) => {
      const owner = useUserStore.getState().userId;
      if (!owner || !inRouter || handoffTurnId || !beforeTurn.imageUrl || !afterTurn.imageUrl) return;
      setHandoffTurnId(afterTurn.id);
      try {
        const [firstDataUrl, lastDataUrl] = await Promise.all([
          toReferenceDataUrl(beforeTurn.imageUrl),
          toReferenceDataUrl(afterTurn.imageUrl),
        ]);
        handOffAsset(owner, 'video', {
          imageDataUrl: firstDataUrl,
          imageDataUrls: [firstDataUrl, lastDataUrl],
          videoMode: 'first_last',
          prompt: afterTurn.userText,
          model: activeModelName,
          width: afterTurn.outputWidth ?? undefined,
          height: afterTurn.outputHeight ?? undefined,
        });
        navigation?.navigator.push('/video', {
          assetSource: {
            prompt: afterTurn.userText,
            width: afterTurn.outputWidth ?? undefined,
            height: afterTurn.outputHeight ?? undefined,
          },
        });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '准备首尾帧失败，请稍后重试');
      } finally {
        setHandoffTurnId(null);
      }
    },
    [activeModelName, handoffTurnId, inRouter, navigation],
  );

  const toggleKeepTurn = useCallback(
    async (turn: GeminiStudioTurnView) => {
      if (!turn.generationId || keepingTurnId === turn.id) return;
      const nextKept = !turn.kept;
      setKeepingTurnId(turn.id);
      try {
        const saved = await keepGeneratedImage(turn.generationId, nextKept);
        setTurns(current =>
          current.map(entry => (entry.id === turn.id ? { ...entry, kept: saved.kept } : entry)),
        );
        toast.success(saved.kept ? '已永久保留至作品画廊（不受 7 天清理影响）' : '已取消永久保留');
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '更新保留状态失败');
      } finally {
        setKeepingTurnId(null);
      }
    },
    [keepingTurnId],
  );

  const effectiveRatio = useMemo<GeminiAspectRatio>(() => {
    if (!selectedModel) return aspectRatio;
    return selectedModel.supportedRatios.includes(aspectRatio)
      ? aspectRatio
      : selectedModel.supportedRatios[0];
  }, [selectedModel, aspectRatio]);

  const effectiveSize = useMemo<GeminiImageSize>(() => {
    if (!selectedModel) return imageSize;
    if (selectedModel.supportedSizes.includes(imageSize)) return imageSize;
    return selectedModel.supportedSizes.includes('2K') ? '2K' : selectedModel.supportedSizes[0];
  }, [selectedModel, imageSize]);

  const turnsById = useMemo(() => new Map(turns.map(turn => [turn.id, turn])), [turns]);

  const effectiveParentTurn = useMemo(() => {
    if (detachedRoot) return null;
    if (parentTurnId) {
      const explicit = turnsById.get(parentTurnId);
      if (explicit && explicit.status === 'completed') return explicit;
    }
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      if (turns[index].status === 'completed') return turns[index];
    }
    return null;
  }, [detachedRoot, parentTurnId, turns, turnsById]);

  const refreshQuota = useCallback(() => {
    const activeToken = useUserStore.getState().token;
    if (!activeToken) return;
    void getCurrentUser()
      .then(profile => {
        applyProfile(activeToken, {
          id: profile.id,
          username: profile.username,
          permissions: profile.permissions,
          quota: profile.quota,
        });
      })
      .catch(() => undefined);
  }, [applyProfile]);

  const loadModels = useCallback(async (showSpinner = false) => {
    if (showSpinner) setModelsLoading(true);
    setModelsError('');
    try {
      const list = await getGeminiStudioModels();
      setModels(list);
      setSelectedModelKey(current => {
        if (current && list.some(item => `${item.provider}|${item.model}` === current)) return current;
        return list[0] ? `${list[0].provider}|${list[0].model}` : '';
      });
    } catch (error) {
      setModelsError(error instanceof Error ? error.message : '加载 Gemini 模型目录失败');
    } finally {
      setModelsLoading(false);
    }
  }, []);

  const loadSessionDetail = useCallback(async (sessionId: string) => {
    setSessionLoading(true);
    try {
      const detail = await getGeminiStudioSession(sessionId);
      setActiveSessionId(detail.session.id);
      setActiveSession(detail.session);
      setTurns(detail.turns);
      setSelectedModelKey(`${detail.session.provider}|${detail.session.model}`);
      setAspectRatio(detail.session.aspectRatio);
      setImageSize(detail.session.imageSize);
      setDetachedRoot(false);
      const lastCompleted = [...detail.turns].reverse().find(turn => turn.status === 'completed');
      setParentTurnId(lastCompleted?.id ?? null);
      const latestTurn = detail.turns[detail.turns.length - 1];
      if (latestTurn) {
        if (latestTurn.thinkingLevel) setThinkingLevel(latestTurn.thinkingLevel);
        setIncludeThoughts(latestTurn.includeThoughts || latestTurn.thoughtText.length > 0);
        setGoogleSearch(latestTurn.googleSearch);
        setSystemInstruction(latestTurn.systemInstruction);
        setNegativePrompt(latestTurn.negativePrompt);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '加载会话详情失败');
    } finally {
      setSessionLoading(false);
    }
  }, []);

  const loadSessions = useCallback(async (autoOpenFirst = false, showSpinner = false) => {
    if (showSpinner) setSessionsLoading(true);
    try {
      const list = await listGeminiStudioSessions();
      setSessions(list);
      if (autoOpenFirst && list.length > 0) {
        await loadSessionDetail(list[0].id);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '加载会话列表失败');
    } finally {
      setSessionsLoading(false);
    }
  }, [loadSessionDetail]);

  const deepLinkSessionId = useMemo(() => {
    const querySession = new URLSearchParams(location?.search || '').get('session')?.trim();
    const stateRef = (location?.state as { sourceTask?: { sourceRef?: { sessionId?: string } } } | null)?.sourceTask?.sourceRef;
    return querySession || stateRef?.sessionId || null;
  }, [location?.search, location?.state]);

  const deepLinkTurnId = useMemo(() => {
    const stateRef = (location?.state as { sourceTask?: { sourceRef?: { messageId?: string } } } | null)?.sourceTask?.sourceRef;
    return stateRef?.messageId || null;
  }, [location?.state]);

  useEffect(() => {
    let active = true;
    const owner = useUserStore.getState().userId;
    const incoming = owner ? takeAssetDraft(owner, 'gemini-studio') : null;
    void (async () => {
      if (!active) return;
      if (incoming) {
        await Promise.all([loadModels(false), loadSessions(false, false)]);
      } else if (deepLinkSessionId) {
        await Promise.all([
          loadModels(false),
          loadSessions(false, false),
          loadSessionDetail(deepLinkSessionId),
        ]);
        return;
      } else {
        await Promise.all([loadModels(false), loadSessions(true, false)]);
        return;
      }
      if (!active) return;
      const incomingUrls = (incoming.imageDataUrls?.length ? incoming.imageDataUrls : [incoming.imageDataUrl])
        .filter(Boolean)
        .slice(0, 14);
      if (!incomingUrls.length) return;
      setActiveSessionId(null);
      setActiveSession(null);
      setTurns([]);
      setParentTurnId(null);
      setDetachedRoot(false);
      if (incoming.prompt?.trim()) setPrompt(incoming.prompt.trim());
      const firstRole = incoming.preferredGeminiRole || 'subject';
      const firstLabel =
        firstRole === 'character'
          ? '锁定模特人像'
          : firstRole === 'style'
            ? '风格参考'
            : firstRole === 'scene'
              ? '场景参考'
              : '主产品参考';
      const stagedItems: LocalStudioReference[] = incomingUrls.map((url, index) => ({
        localId: createClientId(),
        name: incomingUrls.length > 1 ? `跨工坊接力图 #${index + 1}` : '跨工坊接力参考图',
        previewUrl: url,
        dataUrl: url,
        uploading: true,
        role: index === 0 ? firstRole : 'scene',
        label: index === 0 ? firstLabel : `接力参考 #${index + 1}`,
      }));
      setReferences(stagedItems);
      toast.success(
        stagedItems.length > 1
          ? `已接收 ${stagedItems.length} 张参考图，可设置角色后做 Gemini 原生多图融合`
          : firstRole === 'character'
            ? '已接收模特人像并自动设为「角色一致」，可在 Gemini 工坊继续多场景换装/4K 延展'
            : '已接收参考图，可在 Gemini 创意工坊继续 4K 延展或多轮精修',
      );
      await Promise.allSettled(
        stagedItems.map(async item => {
          try {
            const staged = await stageGeminiStudioReference(item.dataUrl);
            if (!active) return;
            setReferences(current =>
              current.map(entry => (entry.localId === item.localId ? { ...entry, referenceId: staged.id, uploading: false } : entry)),
            );
          } catch {
            if (!active) return;
            setReferences(current => current.filter(entry => entry.localId !== item.localId));
            toast.error(`${item.name}暂存失败，请手动重新上传`);
          }
        }),
      );
    })();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadModels, loadSessions, loadSessionDetail]);

  useEffect(() => {
    if (!deepLinkSessionId || deepLinkSessionId === activeSessionId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadSessionDetail(deepLinkSessionId);
    });
    return () => { cancelled = true; };
  }, [activeSessionId, deepLinkSessionId, loadSessionDetail]);

  useEffect(() => {
    if (!deepLinkTurnId || sessionLoading) return;
    document.getElementById(`gs-turn-${deepLinkTurnId}`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [deepLinkTurnId, sessionLoading, turns.length]);

  useEffect(() => subscribeProviderCatalogUpdates(() => {
    void loadModels();
  }), [loadModels]);

  useEffect(
    () =>
      subscribeTrayInject(injected => {
        const imgs = injected.filter(item => item.kind === 'image');
        if (!imgs.length) return;
        const maxRefs = selectedModel?.maxReferences ?? 14;
        void (async () => {
          const dataUrls = await Promise.all(imgs.slice(0, maxRefs).map(item => toReferenceDataUrl(item.url)));
          const added: LocalStudioReference[] = dataUrls.map((url, idx) => ({
            localId: createClientId(),
            name: `托盘素材 #${idx + 1}`,
            previewUrl: url,
            dataUrl: url,
            uploading: true,
            role: idx === 0 ? 'subject' : 'scene',
            label: (imgs[idx].prompt || '').slice(0, 14) || `托盘图 #${idx + 1}`,
          }));
          setReferences(current => [...current, ...added].slice(0, maxRefs));
          await Promise.allSettled(
            added.map(async entry => {
              const staged = await stageGeminiStudioReference(entry.dataUrl);
              setReferences(current =>
                current.map(item => (item.localId === entry.localId ? { ...item, referenceId: staged.id, uploading: false } : item)),
              );
            }),
          );
        })();
      }),
    [selectedModel?.maxReferences],
  );

  // Poll pending / running turns cleanly
  const activePollingIds = useMemo(
    () => turns.filter(turn => turn.status === 'pending' || turn.status === 'running').map(turn => turn.id),
    [turns],
  );
  const pollingKey = activePollingIds.join(',');

  useEffect(() => {
    if (!activeSessionId || !pollingKey) return undefined;
    let cancelled = false;
    const ids = pollingKey.split(',').filter(Boolean);

    const pollOnce = async () => {
      const updates = await Promise.all(
        ids.map(id => getGeminiStudioTurn(activeSessionId, id).catch(() => null)),
      );
      if (cancelled) return;
      const valid = updates.filter((item): item is GeminiStudioTurnView => Boolean(item));
      if (!valid.length) return;
      const byId = new Map(valid.map(item => [item.id, item]));
      let finishedAny = false;
      let newlyCompletedId: string | null = null;
      setTurns(current => current.map(turn => {
        const next = byId.get(turn.id);
        if (!next) return turn;
        if ((turn.status === 'pending' || turn.status === 'running') && (next.status === 'completed' || next.status === 'failed')) {
          finishedAny = true;
          if (next.status === 'completed') newlyCompletedId = next.id;
        }
        return next;
      }));
      if (newlyCompletedId) {
        setParentTurnId(newlyCompletedId);
        setDetachedRoot(false);
      }
      if (finishedAny) {
        refreshQuota();
        void listGeminiStudioSessions().then(setSessions).catch(() => undefined);
      }
    };

    const timer = window.setInterval(() => { void pollOnce(); }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeSessionId, pollingKey, refreshQuota]);

  const handleNewSession = () => {
    setActiveSessionId(null);
    setActiveSession(null);
    setTurns([]);
    setParentTurnId(null);
    setDetachedRoot(false);
    setPrompt('');
    setReferences([]);
    promptInputRef.current?.focus();
  };

  const handleModelSelect = async (nextKey: string) => {
    setSelectedModelKey(nextKey);
    const nextModel = models.find(item => `${item.provider}|${item.model}` === nextKey);
    if (!nextModel) return;
    const nextRatio = nextModel.supportedRatios.includes(aspectRatio) ? aspectRatio : nextModel.supportedRatios[0];
    const nextSize = nextModel.supportedSizes.includes(imageSize)
      ? imageSize
      : nextModel.supportedSizes.includes('2K') ? '2K' : nextModel.supportedSizes[0];
    setAspectRatio(nextRatio);
    setImageSize(nextSize);
    if (activeSessionId) {
      try {
        const updated = await updateGeminiStudioSession(activeSessionId, {
          provider: nextModel.provider,
          model: nextModel.model,
          aspectRatio: nextRatio,
          imageSize: nextSize,
        });
        setActiveSession(updated);
        setSessions(current => current.map(item => (item.id === updated.id ? updated : item)));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '切换会话模型失败');
      }
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (!window.confirm('确定删除该 Gemini 创作会话？已生成的主图仍会保留在「浏览画廊」中。')) return;
    try {
      await deleteGeminiStudioSession(sessionId);
      setSessions(current => current.filter(item => item.id !== sessionId));
      if (activeSessionId === sessionId) {
        handleNewSession();
      }
      toast.success('会话已删除');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除会话失败');
    }
  };

  const addReferenceFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    const maxRefs = selectedModel?.maxReferences ?? 14;
    const available = maxRefs - references.length;
    if (available <= 0) {
      toast.error(`当前模型单轮最多支持 ${maxRefs} 张参考图`);
      return;
    }
    const slice = files.slice(0, available);
    if (files.length > available) {
      toast(`已保留前 ${available} 张，当前模型最多支持 ${maxRefs} 张参考图`);
    }

    for (const file of slice) {
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const localId = createClientId();
        const entry: LocalStudioReference = {
          localId,
          name: file.name || '参考图',
          previewUrl: dataUrl,
          dataUrl,
          uploading: true,
          role: 'reference',
          label: '',
        };
        setReferences(current => [...current, entry]);
        void stageGeminiStudioReference(dataUrl)
          .then(staged => {
            setReferences(current => current.map(item => (
              item.localId === localId ? { ...item, referenceId: staged.id, uploading: false } : item
            )));
          })
          .catch(() => {
            setReferences(current => current.map(item => (
              item.localId === localId ? { ...item, uploading: false } : item
            )));
          });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '读取参考图失败');
      }
    }
  }, [references.length, selectedModel?.maxReferences]);

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items ? Array.from(event.clipboardData.items) : [];
    const imageFiles = items
      .filter(item => item.type.startsWith('image/'))
      .map(item => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (imageFiles.length > 0) {
      event.preventDefault();
      void addReferenceFiles(imageFiles);
    }
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
    const imageFiles = files.filter(file => ACCEPTED_MIME.has(file.type));
    if (imageFiles.length > 0) {
      void addReferenceFiles(imageFiles);
    }
  };

  const applyTemplate = (template: GeminiStudioStarterTemplate) => {
    setPrompt(template.prompt);
    let fallbackRatio: GeminiAspectRatio | null = null;
    if (!selectedModel || selectedModel.supportedRatios.includes(template.aspectRatio)) {
      setAspectRatio(template.aspectRatio);
    } else if (selectedModel.supportedRatios.length > 0) {
      const [tw, th] = template.aspectRatio.split(':').map(Number);
      const preferred: GeminiAspectRatio = tw > th ? '16:9' : th > tw ? '9:16' : '1:1';
      fallbackRatio = selectedModel.supportedRatios.includes(preferred)
        ? preferred
        : selectedModel.supportedRatios[0];
      setAspectRatio(fallbackRatio);
    }
    if (selectedModel?.supportedSizes.includes(template.imageSize)) {
      setImageSize(template.imageSize);
    }
    setThinkingLevel(template.thinkingLevel);
    setIncludeThoughts(template.includeThoughts);
    setGoogleSearch(template.googleSearch);
    setSystemInstruction(template.systemInstruction);
    promptInputRef.current?.focus();
    toast.success(
      fallbackRatio
        ? `已套用「${template.title}」（当前模型不支持 ${template.aspectRatio}，已自动切换为 ${fallbackRatio}）`
        : `已套用「${template.title}」原生参数组合`,
    );
  };

  const submitTurn = async (override?: {
    text?: string;
    parentTurnId?: string | null;
    ignoreReferences?: boolean;
  }) => {
    if (submitting) return;
    const text = (override?.text ?? prompt).trim();
    if (!text) {
      toast.error('请输入提示词或改图指令');
      return;
    }
    if (!selectedModel) {
      toast.error('尚未配置可用的 Gemini 原生生图模型，请先在管理员后台启用 Gemini 协议通道');
      return;
    }

    const parsedSeed = seedInput.trim() === ''
      ? undefined
      : Number(seedInput.trim());
    if (parsedSeed !== undefined && (!Number.isInteger(parsedSeed) || parsedSeed < 0 || parsedSeed > 2_147_483_647)) {
      toast.error('随机种子必须是 0 到 2147483647 之间的整数');
      return;
    }

    setSubmitting(true);
    try {
      let targetSessionId = activeSessionId;
      if (!targetSessionId) {
        const created = await createGeminiStudioSession({
          provider: selectedModel.provider,
          model: selectedModel.model,
          aspectRatio: effectiveRatio,
          imageSize: effectiveSize,
          title: text.slice(0, 40),
        });
        targetSessionId = created.id;
        setActiveSessionId(created.id);
        setActiveSession(created);
        setSessions(current => [created, ...current]);
      }

      const targetParentId = override && 'parentTurnId' in override
        ? override.parentTurnId
        : detachedRoot
          ? null
          : effectiveParentTurn?.id ?? null;

      const refsPayload = override?.ignoreReferences
        ? []
        : references.map(item => ({
          ...(item.referenceId ? { referenceId: item.referenceId } : { dataUrl: item.dataUrl }),
          role: item.role,
          ...(item.label.trim() ? { label: item.label.trim() } : {}),
        }));

      const turn = await submitGeminiStudioTurn(targetSessionId, {
        text,
        negativePrompt: negativePrompt.trim() || undefined,
        systemInstruction: systemInstruction.trim() || undefined,
        parentTurnId: targetParentId,
        references: refsPayload.length ? refsPayload : undefined,
        aspectRatio: effectiveRatio,
        imageSize: effectiveSize,
        thinkingLevel: selectedModel.supportsThinking ? thinkingLevel : undefined,
        includeThoughts: selectedModel.supportsThinking ? includeThoughts : undefined,
        googleSearch: selectedModel.supportsGoogleSearch ? googleSearch : undefined,
        seed: parsedSeed,
        idempotencyKey: createClientId(),
      });

      setTurns(current => (current.some(item => item.id === turn.id) ? current : [...current, turn]));
      if (!override?.text) setPrompt('');
      if (!override?.ignoreReferences) setReferences([]);
      refreshQuota();
      void listGeminiStudioSessions().then(setSessions).catch(() => undefined);
      window.setTimeout(() => threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 80);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '提交生成失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === 'Enter'
      && !event.shiftKey
      && !event.nativeEvent.isComposing
      && event.nativeEvent.keyCode !== 229
    ) {
      event.preventDefault();
      if (!submitting && prompt.trim() && selectedModel && token) {
        void submitTurn();
      }
    }
  };

  const handleDownload = (url: string, filename: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const standardRatios = useMemo(
    () => GEMINI_RATIO_DESCRIPTORS.filter(item => item.group === 'standard' && (!selectedModel || selectedModel.supportedRatios.includes(item.value))),
    [selectedModel],
  );
  const panoramicRatios = useMemo(
    () => GEMINI_RATIO_DESCRIPTORS.filter(item => item.group === 'panoramic' && (!selectedModel || selectedModel.supportedRatios.includes(item.value))),
    [selectedModel],
  );
  const visibleTemplates = useMemo(
    () => GEMINI_STUDIO_TEMPLATES.filter(template => {
      const descriptor = GEMINI_RATIO_DESCRIPTORS.find(item => item.value === template.aspectRatio);
      return descriptor?.group !== 'panoramic' || !selectedModel || panoramicRatios.length > 0;
    }),
    [panoramicRatios.length, selectedModel],
  );

  const openCompareForTurn = (turn: GeminiStudioTurnView) => {
    if (!turn.imageUrl || !turn.parentTurnId) return;
    const parent = turnsById.get(turn.parentTurnId);
    if (!parent?.imageUrl) return;
    setCompareState({
      beforeUrl: parent.imageUrl,
      afterUrl: turn.imageUrl,
      beforeLabel: `第 #${parent.position} 轮`,
      afterLabel: `第 #${turn.position} 轮`,
      title: `连续精修对比（#${parent.position} → #${turn.position}）`,
    });
  };

  return (
    <div
      className={`gemini-studio-page${dragging ? ' is-dragging' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={event => event.preventDefault()}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <PageToolbar>
        <div className="studio-topbar">
          <button
            type="button"
            className={`studio-topbar-icon-btn${leftOpen ? ' is-active' : ''}`}
            aria-label="切换会话列表"
            aria-expanded={leftOpen}
            title="会话历史与分支"
            onClick={() => toggle('left')}
          >
            <PanelLeft size={15} />
          </button>

          <div className="studio-topbar-actions">
            <span className="hidden lg:inline-flex">
              <OpticalBackdropSwitch value={backdrop} onChange={setBackdrop} compact />
            </span>
            <GptStudioShortcut />
            <button type="button" className="studio-primary-btn" onClick={() => { onDismissDrawer?.(); handleNewSession(); }}>
              <Plus size={14} aria-hidden="true" />
              <span>新建会话</span>
            </button>
            <button
              type="button"
              className={`studio-topbar-icon-btn${rightOpen ? ' is-active' : ''}`}
              aria-label="切换参数面板"
            aria-expanded={rightOpen}
              title="Gemini 原生参数面板"
              onClick={() => toggle('right')}
            >
              <PanelRight size={15} />
            </button>
          </div>
        </div>
      </PageToolbar>

      {selectedModel?.deprecated && (
        <div className="gs-banner-warn" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>
            当前所选模型 <code>{selectedModel.model}</code> 属于旧版模型，建议切换至{' '}
            <strong>{selectedModel.recommendedReplacement || 'gemini-nano-banana-2.1'}</strong> 获得完整 14 图融合、4K 与超宽画幅能力。
          </span>
        </div>
      )}

      {modelsError && (
        <div className="gs-banner-error" role="alert">
          <span>{modelsError}</span>
          <button type="button" className="btn-quiet btn-sm" onClick={() => void loadModels(true)}>
            <RefreshCw size={13} />重试
          </button>
        </div>
      )}

      <div className="gs-body">
        {onDismissDrawer && <button type="button" className="studio-panel-scrim" aria-label="收起侧栏" onClick={onDismissDrawer} />}
        {/* Left Sidebar: Sessions & Branch Timeline */}
        {leftOpen && (
          <aside className="gs-sidebar" aria-label="创作会话列表">
            <div className="studio-panel-head">
              <span className="studio-panel-title">创作会话</span>
              <span className="studio-count-badge">{sessions.length}</span>
            </div>

            <div className="gs-session-list">
              {sessionsLoading && sessions.length === 0 ? (
                <div className="gs-empty-hint"><LoaderCircle size={15} className="animate-spin" /> 加载会话…</div>
              ) : sessions.length === 0 ? (
                <div className="gs-empty-hint">还没有 Gemini 多轮创作会话，发送第一条提示词即可自动创建。</div>
              ) : (
                sessions.map(session => (
                  <div
                    key={session.id}
                    className={`gs-session-item${session.id === activeSessionId ? ' is-active' : ''}`}
                  >
                    <button
                      type="button"
                      className="gs-session-main"
                      onClick={() => { onDismissDrawer?.(); void loadSessionDetail(session.id); }}
                    >
                      <div className="gs-session-thumb">
                        {session.coverUrl ? (
                          <img src={session.coverUrl} alt="" loading="lazy" />
                        ) : (
                          <Gem size={15} aria-hidden="true" />
                        )}
                      </div>
                      <div className="gs-session-meta">
                        <strong className="gs-session-title">{session.title || '未命名创作会话'}</strong>
                        <span className="gs-session-sub">
                          {session.modelBadge} · {session.turnCount} 轮 · {formatShortTime(session.updatedAt)}
                        </span>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="gs-session-del"
                      aria-label={`删除会话 ${session.title || session.id}`}
                      title="删除会话"
                      onClick={() => void handleDeleteSession(session.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))
              )}
            </div>

            {turns.length > 0 && (
              <div className="gs-branch-box">
                <div className="studio-panel-head">
                  <span className="studio-panel-title"><GitBranch size={13} aria-hidden="true" /> 当前会话节点</span>
                  <span className="studio-count-badge">{turns.length}</span>
                </div>
                <div className="gs-branch-list">
                  {turns.map(turn => {
                    const isActiveParent = !detachedRoot && effectiveParentTurn?.id === turn.id;
                    const parentTurn = turn.parentTurnId ? turnsById.get(turn.parentTurnId) : null;
                    return (
                      <button
                        key={turn.id}
                        type="button"
                        disabled={turn.status !== 'completed'}
                        className={`gs-branch-node${isActiveParent ? ' is-selected' : ''}`}
                        onClick={() => {
                          setParentTurnId(turn.id);
                          setDetachedRoot(false);
                          toast.success(`已锁定第 #${turn.position} 轮作为下一轮连续改图起点`);
                        }}
                      >
                        <span className="gs-branch-idx">#{turn.position}</span>
                        {turn.imageUrl && (
                          <img
                            src={turn.imageUrl}
                            alt=""
                            loading="lazy"
                            className="h-6 w-6 shrink-0 rounded border border-[var(--line)] object-cover"
                          />
                        )}
                        <span className="gs-branch-copy">
                          <span className="gs-branch-text">{turn.userText}</span>
                          <span className="gs-branch-sub">
                            {parentTurn ? `承接 #${parentTurn.position}` : '首轮新图'} · {turn.aspectRatio} · {turn.imageSize}
                          </span>
                        </span>
                        {isActiveParent && <Check size={13} className="gs-branch-check" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </aside>
        )}

        {/* Center Stage: Conversation Thread + Multimodal Composer */}
        <main className="gs-stage" data-backdrop={backdrop}>
          <div className="gs-thread">
            {sessionLoading ? (
              <div className="gs-stage-empty">
                <LoaderCircle size={22} className="animate-spin" />
                <span>正在加载多轮创作历史…</span>
              </div>
            ) : !modelsLoading && models.length === 0 ? (
              <div className="gs-stage-empty">
                <Gem size={32} className="gs-hero-icon" />
                <h2>未检测到可用的 Gemini 原生生图通道</h2>
                <p>请先在管理员后台启用协议为 <code>gemini</code> 的通道并配置如 <code>gemini-nano-banana-2.1</code> 或 <code>gemini-3-pro-image</code>。</p>
              </div>
            ) : turns.length === 0 ? (
              <div className="studio-hero">
                <div className="studio-overview">
                  <div className="studio-overview-head">
                    <span className="studio-overview-icon" aria-hidden="true"><Gem size={15} /></span>
                    <h1>Gemini 创意工坊</h1>
                    {selectedModel && <span className="studio-engine-tag">{selectedModel.badge}</span>}
                  </div>
                  <div className="studio-feature-list" aria-label="当前模型原生能力">
                    <span className="studio-feature-item">{selectedModel?.maxReferences ?? 14} 图融合</span>
                    {(!selectedModel || selectedModel.supportedSizes.includes('4K')) && <span className="studio-feature-item">原生 4K</span>}
                    {(!selectedModel || panoramicRatios.length > 0) && <span className="studio-feature-item">4:1 / 1:4 超宽长图</span>}
                    {(!selectedModel || selectedModel.supportsThinking) && <span className="studio-feature-item">深度思考</span>}
                    {(!selectedModel || selectedModel.supportsGoogleSearch) && <span className="studio-feature-item">联网检索</span>}
                    <span className="studio-feature-item">多轮连续改图</span>
                  </div>
                </div>

                <div className="studio-shortcuts">
                  <div className="studio-shortcuts-head">
                    <span>快捷场景</span>
                    <small>点击一键填入参数与模板</small>
                  </div>
                  <div className="studio-hero-grid">
                    {visibleTemplates.map(template => (
                      <button
                        key={template.id}
                        type="button"
                        className="studio-hero-card"
                        onClick={() => applyTemplate(template)}
                      >
                        <div className="studio-hero-card-top">
                          <strong>{template.title}</strong>
                          <span className="studio-hero-tag">{template.tag}</span>
                        </div>
                        <p>{template.description}</p>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="gs-turn-list">
                {turns.map(turn => {
                  const parentTurn = turn.parentTurnId ? turnsById.get(turn.parentTurnId) : null;
                  const isActiveParent = !detachedRoot && effectiveParentTurn?.id === turn.id;
                  const thoughtExpanded = expandedThoughts[turn.id] ?? false;

                  return (
                    <article key={turn.id} id={`gs-turn-${turn.id}`} className="gs-turn-card">
                      {/* User turn */}
                      <div className="gs-turn-user">
                        <div className="gs-turn-head">
                          <span className="gs-turn-index">第 #{turn.position} 轮</span>
                          <span className="gs-turn-lineage">
                            {parentTurn ? `承接第 #${parentTurn.position} 轮上下文` : '独立新起一图'}
                          </span>
                          <div className="gs-turn-chips">
                            <span className="gs-chip">{turn.aspectRatio}</span>
                            <span className="gs-chip">{turn.imageSize}</span>
                            {turn.thinkingLevel && (
                              <span className="gs-chip is-thought">
                                <Brain size={11} />{thinkingLevelLabel(turn.thinkingLevel)}
                              </span>
                            )}
                            {turn.googleSearch && (
                              <span className="gs-chip is-search">
                                <Globe size={11} />联网检索
                              </span>
                            )}
                            {turn.seed !== null && <span className="gs-chip">Seed {turn.seed}</span>}
                          </div>
                        </div>

                        <p className="gs-turn-prompt">{turn.userText}</p>

                        {turn.negativePrompt && (
                          <p className="gs-turn-neg">排除：{turn.negativePrompt}</p>
                        )}

                        {turn.references.length > 0 && (
                          <div className="gs-turn-refs">
                            {turn.references.map((ref, refIndex) => (
                              <div key={`${turn.id}-ref-${refIndex}`} className="gs-turn-ref-item">
                                <img src={ref.url} alt={ref.label || `参考图 ${refIndex + 1}`} loading="lazy" />
                                <span className="gs-turn-ref-tag">
                                  #{refIndex + 1} {REFERENCE_ROLE_LABEL_MAP[ref.role]}{ref.label ? ` · ${ref.label}` : ''}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Model response */}
                      <div className="gs-turn-model">
                        {(turn.status === 'pending' || turn.status === 'running') && (
                          <div className="gs-turn-progress" role="status">
                            <LoaderCircle size={18} className="animate-spin" />
                            <div>
                              <strong>{phaseLabel(turn)}</strong>
                              <span>正在保持原生分辨率与上下文签名处理本轮请求</span>
                            </div>
                          </div>
                        )}

                        {turn.status === 'failed' && (
                          <div className="gs-turn-error" role="alert">
                            <AlertTriangle size={16} />
                            <div className="gs-turn-error-body">
                              <strong>本轮生成失败</strong>
                              <p>{turn.error || '上游返回错误，请重试'}</p>
                            </div>
                            <button
                              type="button"
                              className="btn-quiet btn-sm"
                              onClick={() => void submitTurn({
                                text: turn.userText,
                                parentTurnId: turn.parentTurnId,
                                ignoreReferences: true,
                              })}
                            >
                              <RefreshCw size={13} />重试本轮
                            </button>
                          </div>
                        )}

                        {turn.thoughtText && (
                          <div className="gs-thought-box">
                            <button
                              type="button"
                              className="gs-thought-toggle"
                              aria-expanded={thoughtExpanded}
                              onClick={() => setExpandedThoughts(current => ({ ...current, [turn.id]: !thoughtExpanded }))}
                            >
                              {thoughtExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              <Brain size={14} />
                              <span>Gemini 思考过程</span>
                              {turn.usage?.thoughtsTokenCount ? (
                                <span className="gs-token-badge">{turn.usage.thoughtsTokenCount} thoughts tokens</span>
                              ) : null}
                            </button>
                            {thoughtExpanded && (
                              <pre className="gs-thought-body">{turn.thoughtText}</pre>
                            )}
                          </div>
                        )}

                        {turn.grounding && (turn.grounding.webSearchQueries.length > 0 || turn.grounding.sources.length > 0) && (
                          <div className="gs-grounding-box">
                            <div className="gs-grounding-head">
                              <Globe size={13} />
                              <span>Google 联网检索依据</span>
                            </div>
                            {turn.grounding.webSearchQueries.length > 0 && (
                              <div className="gs-grounding-queries">
                                {turn.grounding.webSearchQueries.map((queryText, idx) => (
                                  <span key={`${turn.id}-q-${idx}`} className="gs-query-chip">{queryText}</span>
                                ))}
                              </div>
                            )}
                            {turn.grounding.sources.length > 0 && (
                              <div className="gs-grounding-sources">
                                {turn.grounding.sources.map((source, idx) => (
                                  <a
                                    key={`${turn.id}-src-${idx}`}
                                    href={source.uri}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="gs-source-link"
                                  >
                                    <span>{source.title}</span>
                                    <ExternalLink size={11} />
                                  </a>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {turn.modelText && (
                          <p className="gs-model-text">{turn.modelText}</p>
                        )}

                        {turn.status === 'completed' && turn.imageUrl && (
                          <div className="gs-result-block">
                            <div className="gs-result-media-wrap">
                              <img
                                src={turn.imageUrl}
                                alt={turn.userText}
                                className="gs-result-image"
                                onClick={() => setLightboxTurn(turn)}
                              />
                              <div className="gs-result-badges">
                                {turn.outputWidth && turn.outputHeight && (
                                  <span className="gs-pixel-badge">
                                    {turn.outputWidth} × {turn.outputHeight} · 原图无损
                                  </span>
                                )}
                                {turn.durationMs ? (
                                  <span className="gs-pixel-badge">{formatDuration(turn.durationMs)}</span>
                                ) : null}
                              </div>
                            </div>

                            <div className="gs-result-toolbar">
                              <button
                                type="button"
                                className={`gs-action-btn${isActiveParent ? ' is-locked' : ''}`}
                                onClick={() => {
                                  setParentTurnId(turn.id);
                                  setDetachedRoot(false);
                                  promptInputRef.current?.focus();
                                  toast.success(`后续输入将基于第 #${turn.position} 轮连续精修`);
                                }}
                              >
                                <Sparkles size={13} />
                                <span>{isActiveParent ? '当前精修基准' : '基于此图继续改'}</span>
                              </button>

                              <button
                                type="button"
                                className="gs-action-btn"
                                disabled={submitting}
                                onClick={() => void submitTurn({
                                  text: turn.userText,
                                  parentTurnId: turn.parentTurnId,
                                  ignoreReferences: true,
                                })}
                              >
                                <GitBranch size={13} />
                                <span>分支再出一版</span>
                              </button>

                              {parentTurn?.imageUrl && (
                                <>
                                  <button
                                    type="button"
                                    className="gs-action-btn"
                                    onClick={() => openCompareForTurn(turn)}
                                  >
                                    <Columns2 size={13} />
                                    <span>前后对比</span>
                                  </button>
                                  {inRouter && (
                                    <button
                                      type="button"
                                      className="gs-action-btn"
                                      disabled={handoffTurnId === turn.id}
                                      onClick={() => void handoffFirstLastToVideo(parentTurn, turn)}
                                      title="将上一轮与本轮精修结果作为首尾帧送入视频工坊，一键生成平滑商业过渡视频"
                                    >
                                      {handoffTurnId === turn.id ? <LoaderCircle size={13} className="animate-spin" /> : <Film size={13} />}
                                      <span>首尾帧生视频</span>
                                    </button>
                                  )}
                                </>
                              )}

                              <button
                                type="button"
                                className="gs-action-btn"
                                onClick={() => setLightboxTurn(turn)}
                              >
                                <ZoomIn size={13} />
                                <span>高清预览</span>
                              </button>

                              <button
                                type="button"
                                className="gs-action-btn"
                                onClick={() => handleDownload(turn.imageUrl!, `gemini-studio-${turn.position}.png`)}
                              >
                                <Download size={13} />
                                <span>下载原图</span>
                              </button>

                              {turn.generationId && (
                                <button
                                  type="button"
                                  className={`gs-action-btn${turn.kept ? ' is-locked' : ''}`}
                                  disabled={keepingTurnId === turn.id}
                                  onClick={() => void toggleKeepTurn(turn)}
                                  title={turn.kept ? '已永久保留在作品画廊，点击取消保留' : '永久保留至作品画廊（避免 7 天自动清理）'}
                                >
                                  {keepingTurnId === turn.id ? (
                                    <LoaderCircle size={13} className="animate-spin" />
                                  ) : turn.kept ? (
                                    <BookmarkCheck size={13} />
                                  ) : (
                                    <Bookmark size={13} />
                                  )}
                                  <span>{turn.kept ? '已存画廊' : '保存作品'}</span>
                                </button>
                              )}

                              <AssetActions
                                imageUrl={turn.imageUrl}
                                prompt={turn.userText}
                                model={activeSession?.model || selectedModel?.model}
                                width={turn.outputWidth ?? undefined}
                                height={turn.outputHeight ?? undefined}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
                <div ref={threadEndRef} />
              </div>
            )}
          </div>

          {/* Bottom Composer */}
          <footer className="gs-composer">
            <div className="gs-composer-context">
              {effectiveParentTurn ? (
                <div className="gs-context-pill is-linked">
                  <Sparkles size={13} />
                  <span>
                    连续精修模式：承接第 <strong>#{effectiveParentTurn.position}</strong> 轮图像与思考签名（保持主体/光影/文字一致）
                  </span>
                  <button
                    type="button"
                    className="gs-context-clear"
                    onClick={() => {
                      setDetachedRoot(true);
                      setParentTurnId(null);
                    }}
                  >
                    <Unlink2 size={12} />脱离上文新起一图
                  </button>
                </div>
              ) : (
                <div className="gs-context-pill">
                  <Layers size={13} />
                  <span>
                    {turns.length > 0
                      ? '独立新图模式：本轮将作为同会话的新分支起点，不继承历史图像'
                      : `就绪：最多可附带 ${selectedModel?.maxReferences ?? 14} 张参考图，支持粘贴与拖拽上传`}
                  </span>
                  {turns.some(item => item.status === 'completed') && detachedRoot && (
                    <button
                      type="button"
                      className="gs-context-clear"
                      onClick={() => setDetachedRoot(false)}
                    >
                      恢复连续精修
                    </button>
                  )}
                </div>
              )}
            </div>

            {references.length > 0 && (
              <div className="gs-ref-tray" aria-label="已添加的参考图">
                {references.map((item, idx) => (
                  <div key={item.localId} className="gs-ref-card">
                    <div className="gs-ref-thumb">
                      <img src={item.previewUrl} alt={item.name} />
                      <span className="gs-ref-num">#{idx + 1}</span>
                      {item.uploading && (
                        <span className="gs-ref-uploading" title="上传暂存中">
                          <LoaderCircle size={12} className="animate-spin" />
                        </span>
                      )}
                      <button
                        type="button"
                        className="gs-ref-remove"
                        aria-label={`移除参考图 ${idx + 1}`}
                        onClick={() => setReferences(current => current.filter(ref => ref.localId !== item.localId))}
                      >
                        <X size={11} />
                      </button>
                    </div>
                    <select
                      aria-label={`参考图 ${idx + 1} 角色`}
                      className="gs-ref-role"
                      value={item.role}
                      onChange={event => {
                        const nextRole = event.target.value as GeminiReferenceRole;
                        setReferences(current => current.map(ref => (
                          ref.localId === item.localId ? { ...ref, role: nextRole } : ref
                        )));
                      }}
                    >
                      {REFERENCE_ROLE_OPTIONS.map(opt => (
                        <option key={opt.value} value={opt.value}>{opt.shortLabel}</option>
                      ))}
                    </select>
                    <input
                      type="text"
                      aria-label={`参考图 ${idx + 1} 备注`}
                      className="gs-ref-note"
                      placeholder="标注说明…"
                      maxLength={60}
                      value={item.label}
                      onChange={event => {
                        const value = event.target.value;
                        setReferences(current => current.map(ref => (
                          ref.localId === item.localId ? { ...ref, label: value } : ref
                        )));
                      }}
                    />
                  </div>
                ))}
              </div>
            )}

            <div className="gs-composer-row">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                hidden
                onChange={event => {
                  const files = event.target.files ? Array.from(event.target.files) : [];
                  event.target.value = '';
                  void addReferenceFiles(files);
                }}
              />
              <button
                type="button"
                className="gs-attach-btn"
                title={`添加参考图（最多 ${selectedModel?.maxReferences ?? 14} 张，单张 ≤ 10MB）`}
                aria-label="添加参考图"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={17} />
                <span className="gs-attach-count">{references.length}/{selectedModel?.maxReferences ?? 14}</span>
              </button>

              <textarea
                ref={promptInputRef}
                className="gs-prompt-input"
                rows={2}
                placeholder={effectiveParentTurn
                  ? `描述如何修改第 #${effectiveParentTurn.position} 轮的画面（Enter 发送，Shift+Enter 换行）…`
                  : '输入你的画面描述或电商视觉需求（支持粘贴截图 / 拖拽最多 14 张参考图，Enter 发送，Shift+Enter 换行）…'}
                value={prompt}
                onChange={event => setPrompt(event.target.value)}
                onPaste={handlePaste}
                onKeyDown={handleKeyDown}
              />

              <button
                type="button"
                className="gs-send-btn"
                disabled={submitting || !prompt.trim() || !selectedModel || !token}
                aria-label="发送生成"
                onClick={() => void submitTurn()}
              >
                {submitting ? <LoaderCircle size={16} className="animate-spin" /> : <ArrowUp size={17} />}
              </button>
            </div>
          </footer>
        </main>

        {/* Right Panel: Native Gemini Controls */}
        {rightOpen && (
          <aside className="gs-inspector" aria-label="Gemini 原生参数面板">
            <div className="studio-panel-head">
              <span className="studio-panel-title">
                <SlidersHorizontal size={14} aria-hidden="true" />
                <span>Gemini 原生参数</span>
              </span>
              <span className="studio-count-badge is-accent">{effectiveRatio} · {effectiveSize}</span>
            </div>

            <div className="gs-inspector-scroll">
              {/* Model Selector */}
              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span><Gem size={13} /> 图片模型</span>
                  {selectedModel && <span className="gs-param-hint">{selectedModel.providerLabel}</span>}
                </div>
                <span className="select-wrap is-block">
                  <select
                    aria-label="Gemini 生图模型"
                    disabled={modelsLoading || !models.length}
                    value={selectedModel ? `${selectedModel.provider}|${selectedModel.model}` : ''}
                    onChange={event => void handleModelSelect(event.target.value)}
                  >
                    {models.length === 0 ? (
                      <option value="">{modelsLoading ? '加载 Gemini 模型…' : '暂无可用 Gemini 原生模型'}</option>
                    ) : (
                      models.map(item => (
                        <option key={`${item.provider}|${item.model}`} value={`${item.provider}|${item.model}`}>
                          {item.model}{item.deprecated ? ' (旧版)' : ''}
                        </option>
                      ))
                    )}
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </span>
              </section>

              {/* Native Resolution */}
              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span>原生分辨率 (imageSize)</span>
                  <span className="gs-param-hint">原图无损落盘</span>
                </div>
                <div className="gs-size-row">
                  {(['1K', '2K', '4K'] as const).map(size => {
                    const supported = !selectedModel || selectedModel.supportedSizes.includes(size);
                    return (
                      <button
                        key={size}
                        type="button"
                        disabled={!supported}
                        aria-pressed={effectiveSize === size}
                        className={`gs-pill-btn${effectiveSize === size ? ' is-active' : ''}`}
                        onClick={() => setImageSize(size)}
                      >
                        <strong>{size}</strong>
                        <span>{size === '1K' ? '快速' : size === '2K' ? '高清推荐' : '超清原生'}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Aspect Ratios */}
              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span>常用画幅比例</span>
                  <span className="gs-param-hint">{effectiveRatio}</span>
                </div>
                <div className="gs-ratio-grid">
                  {standardRatios.map(item => (
                    <button
                      key={item.value}
                      type="button"
                      aria-pressed={effectiveRatio === item.value}
                      className={`gs-ratio-btn${effectiveRatio === item.value ? ' is-active' : ''}`}
                      title={item.hint}
                      onClick={() => setAspectRatio(item.value)}
                    >
                      <span
                        className="gs-ratio-box"
                        style={{
                          width: `${Math.max(9, Math.round((item.w / Math.max(item.w, item.h)) * 18))}px`,
                          height: `${Math.max(9, Math.round((item.h / Math.max(item.w, item.h)) * 18))}px`,
                        }}
                      />
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>

                {panoramicRatios.length > 0 && (
                  <>
                    <div className="gs-param-label gs-sub-label">
                      <span>2.1 专属超宽 / 详情长图</span>
                      <span className="gs-param-hint">Banner / 长卷</span>
                    </div>
                    <div className="gs-ratio-grid is-wide">
                      {panoramicRatios.map(item => (
                        <button
                          key={item.value}
                          type="button"
                          aria-pressed={effectiveRatio === item.value}
                          className={`gs-ratio-btn${effectiveRatio === item.value ? ' is-active' : ''}`}
                          title={item.hint}
                          onClick={() => setAspectRatio(item.value)}
                        >
                          <strong>{item.label}</strong>
                          <small>{item.hint}</small>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </section>

              {/* Thinking Engine */}
              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span><Brain size={13} /> 思考深度 (thinkingConfig)</span>
                  <span className="gs-param-hint">{selectedModel?.supportsThinking ? '已支持' : '当前模型不支持'}</span>
                </div>
                <div className="gs-thinking-grid">
                  {THINKING_LEVEL_OPTIONS.map(option => (
                    <button
                      key={option.value}
                      type="button"
                      disabled={selectedModel ? !selectedModel.supportsThinking : false}
                      aria-pressed={thinkingLevel === option.value}
                      className={`gs-thinking-btn${thinkingLevel === option.value ? ' is-active' : ''}`}
                      title={option.desc}
                      onClick={() => setThinkingLevel(option.value)}
                    >
                      <strong>{option.label}</strong>
                      <span>{option.value}</span>
                    </button>
                  ))}
                </div>
                <label className="gs-switch-row">
                  <input
                    type="checkbox"
                    disabled={selectedModel ? !selectedModel.supportsThinking : false}
                    checked={includeThoughts}
                    onChange={event => setIncludeThoughts(event.target.checked)}
                  />
                  <span>展示 Gemini 思考与构图自检过程</span>
                </label>
              </section>

              {/* Google Search Grounding */}
              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span><Globe size={13} /> Google 联网检索生图</span>
                  <span className="gs-param-hint">Grounding</span>
                </div>
                <label className="gs-switch-row is-card">
                  <input
                    type="checkbox"
                    disabled={selectedModel ? !selectedModel.supportsGoogleSearch : false}
                    checked={googleSearch}
                    onChange={event => setGoogleSearch(event.target.checked)}
                  />
                  <div className="gs-switch-copy">
                    <strong>启用实时联网参考 (googleSearch)</strong>
                    <span>生成真实地标、产品百科、节日热点或信息图时先检索再绘制</span>
                  </div>
                </label>
              </section>

              {/* System Instruction */}
              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span>系统级视觉指令 (systemInstruction)</span>
                  {systemInstruction && (
                    <button type="button" className="gs-link-clear" onClick={() => setSystemInstruction('')}>清空</button>
                  )}
                </div>
                <div className="gs-preset-chips">
                  {SYSTEM_INSTRUCTION_PRESETS.map(preset => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`gs-preset-chip${systemInstruction === preset.instruction ? ' is-active' : ''}`}
                      onClick={() => setSystemInstruction(preset.instruction)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <textarea
                  aria-label="系统级视觉指令"
                  className="gs-textarea"
                  rows={3}
                  maxLength={2000}
                  placeholder="可选：设定贯穿多轮的摄影风格、品牌色调、字体排版规范或保真约束…"
                  value={systemInstruction}
                  onChange={event => setSystemInstruction(event.target.value)}
                />
              </section>

              {/* Negative prompt & Seed */}
              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span>排除元素 (Negative Prompt)</span>
                </div>
                <input
                  type="text"
                  aria-label="排除元素"
                  className="gs-input"
                  maxLength={2000}
                  placeholder="如：杂乱水印、畸形手指、低清晰度、错别字…"
                  value={negativePrompt}
                  onChange={event => setNegativePrompt(event.target.value)}
                />
              </section>

              <section className="gs-param-group">
                <div className="gs-param-label">
                  <span>随机种子 (Seed)</span>
                  <span className="gs-param-hint">留空自动随机</span>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="随机种子"
                  className="gs-input"
                  placeholder="0 - 2147483647（留空每次随机）"
                  value={seedInput}
                  onChange={event => setSeedInput(event.target.value.replace(/[^\d]/g, '').slice(0, 10))}
                />
              </section>
            </div>
          </aside>
        )}
      </div>

      {/* Drag Overlay */}
      {dragging && (
        <div className="gs-drop-overlay" aria-hidden="true">
          <div className="gs-drop-card">
            <ImagePlus size={28} />
            <strong>松开即可添加为 Gemini 原生参考图</strong>
            <span>支持 PNG / JPG / WebP，单轮最多 {selectedModel?.maxReferences ?? 14} 张</span>
          </div>
        </div>
      )}

      {/* High-res Lightbox */}
      <ImageLightbox
        src={lightboxTurn?.imageUrl}
        alt={lightboxTurn?.userText}
        title={lightboxTurn ? `第 #${lightboxTurn.position} 轮 · ${lightboxTurn.aspectRatio} · ${lightboxTurn.imageSize}` : ''}
        downloadName={lightboxTurn ? `gemini-studio-${lightboxTurn.position}.png` : undefined}
        onClose={() => setLightboxTurn(null)}
      >
        {lightboxTurn && (
          <div className="gs-lightbox-meta">
            <h4>本轮提示词</h4>
            <p>{lightboxTurn.userText}</p>
            {lightboxTurn.outputWidth && lightboxTurn.outputHeight && (
              <p className="gs-lightbox-kv">原图尺寸：{lightboxTurn.outputWidth} × {lightboxTurn.outputHeight}</p>
            )}
            {lightboxTurn.modelText && (
              <>
                <h4>模型说明</h4>
                <p>{lightboxTurn.modelText}</p>
              </>
            )}
            {lightboxTurn.thoughtText && (
              <>
                <h4>思考过程</h4>
                <pre className="gs-thought-body">{lightboxTurn.thoughtText}</pre>
              </>
            )}
          </div>
        )}
      </ImageLightbox>

      {/* Parent vs Child Interactive Compare */}
      <ImageCompareModal
        open={Boolean(compareState)}
        beforeUrl={compareState?.beforeUrl || ''}
        afterUrl={compareState?.afterUrl || ''}
        beforeLabel={compareState?.beforeLabel}
        afterLabel={compareState?.afterLabel}
        title={compareState?.title}
        onClose={() => setCompareState(null)}
      />
    </div>
  );
}
