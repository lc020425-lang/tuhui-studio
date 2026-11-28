import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent,
} from 'react';
import { UNSAFE_NavigationContext, useInRouterContext } from 'react-router-dom';
import {
  Check,
  Download,
  Film,
  FolderOpen,
  Gem,
  ImagePlus,
  LayoutGrid,
  LoaderCircle,
  Maximize2,
  Minus,
  Package,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { getGallery, getGalleryVideos, type GalleryImage, type GalleryVideo } from '../../api';
import { useUserStore } from '../../store';
import { handOffAsset } from '../../services/assetHandoff';
import { subscribeTrayInject } from '../../services/assetTray';
import { toReferenceDataUrl } from '../../services/referenceImages';
import { ImageLightbox } from '../common/ImageLightbox';
import '../../styles/infinite-canvas.css';

export type BoardNoteTheme = 'amber' | 'mint' | 'sky' | 'rose';

export interface BoardCardItem {
  id: string;
  kind: 'image' | 'video' | 'note';
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  content?: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  videoUrl?: string;
  noteTheme?: BoardNoteTheme;
}

const ACCEPTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const MAX_LOCAL_IMAGE_BYTES = 8 * 1024 * 1024;
const NOTE_THEMES: BoardNoteTheme[] = ['amber', 'mint', 'sky', 'rose'];

function createBoardId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ic-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function storageKeyForUser(userId: string | null): string {
  return `tuhui:inspiration-board:v1:${userId || 'guest'}`;
}

function loadSavedBoard(userId: string | null): BoardCardItem[] {
  try {
    const raw = localStorage.getItem(storageKeyForUser(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is BoardCardItem =>
        Boolean(item && typeof item === 'object' && typeof (item as BoardCardItem).id === 'string'),
    );
  } catch {
    return [];
  }
}

function readLocalImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!ACCEPTED_IMAGE_MIMES.has(file.type)) {
      reject(new Error('仅支持 PNG、JPG 或 WebP 图片'));
      return;
    }
    if (file.size > MAX_LOCAL_IMAGE_BYTES) {
      reject(new Error('单张图片不超过 8MB'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('读取图片失败')));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function loadCanvasImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

export function NativeInspirationBoard() {
  const userId = useUserStore(state => state.userId);
  const inRouter = useInRouterContext();
  const navigation = useContext(UNSAFE_NavigationContext);

  const [cards, setCards] = useState<BoardCardItem[]>(() => loadSavedBoard(userId));
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pan, setPan] = useState({ x: 48, y: 68 });
  const [zoom, setZoom] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [lightboxCard, setLightboxCard] = useState<BoardCardItem | null>(null);

  // Gallery asset drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'image' | 'video'>('image');
  const [drawerSearch, setDrawerSearch] = useState('');
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [galleryImages, setGalleryImages] = useState<GalleryImage[]>([]);
  const [galleryVideos, setGalleryVideos] = useState<GalleryVideo[]>([]);

  const stageRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragInteractionRef = useRef<
    | { type: 'pan'; startClientX: number; startClientY: number; originPanX: number; originPanY: number }
    | { type: 'move'; id: string; startClientX: number; startClientY: number; originX: number; originY: number }
    | { type: 'resize'; id: string; startClientX: number; startClientY: number; originW: number; originH: number }
    | null
  >(null);

  const [prevUserId, setPrevUserId] = useState(userId);
  if (userId !== prevUserId) {
    setPrevUserId(userId);
    setCards(loadSavedBoard(userId));
    setSelectedIds([]);
  }

  useEffect(
    () =>
      subscribeTrayInject(injected => {
        setCards(current => [
          ...current,
          ...injected.map((entry, idx) => ({
            id: createBoardId(),
            kind: entry.kind,
            x: 84 + ((current.length + idx) % 3) * 268,
            y: 96 + Math.floor((current.length + idx) / 3) * 244,
            width: entry.kind === 'video' ? 280 : 240,
            height: entry.kind === 'video' ? 210 : 240,
            title: (entry.prompt || entry.sourceStudio || '托盘素材').slice(0, 26),
            content: entry.prompt,
            ...(entry.kind === 'image'
              ? { imageUrl: entry.url, thumbnailUrl: entry.thumbnailUrl || entry.url }
              : { videoUrl: entry.url }),
          })),
        ]);
      }),
    [],
  );

  useEffect(() => {
    try {
      localStorage.setItem(storageKeyForUser(userId), JSON.stringify(cards));
    } catch {
      // Ignore storage quota limit when large base64 images are placed on board
    }
  }, [cards, userId]);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const active = dragInteractionRef.current;
      if (!active) return;
      if (active.type === 'pan') {
        setPan({
          x: active.originPanX + (event.clientX - active.startClientX),
          y: active.originPanY + (event.clientY - active.startClientY),
        });
      } else if (active.type === 'move') {
        const dx = (event.clientX - active.startClientX) / zoom;
        const dy = (event.clientY - active.startClientY) / zoom;
        setCards(current =>
          current.map(card =>
            card.id === active.id
              ? { ...card, x: Math.round(active.originX + dx), y: Math.round(active.originY + dy) }
              : card,
          ),
        );
      } else if (active.type === 'resize') {
        const dw = (event.clientX - active.startClientX) / zoom;
        const dh = (event.clientY - active.startClientY) / zoom;
        setCards(current =>
          current.map(card =>
            card.id === active.id
              ? {
                  ...card,
                  width: Math.max(160, Math.round(active.originW + dw)),
                  height: Math.max(130, Math.round(active.originH + dh)),
                }
              : card,
          ),
        );
      }
    };
    const onUp = () => {
      if (dragInteractionRef.current?.type === 'pan') setIsPanning(false);
      dragInteractionRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [zoom]);

  const loadDrawerAssets = useCallback(async (tab: 'image' | 'video', keyword: string) => {
    setDrawerLoading(true);
    try {
      if (tab === 'image') {
        const res = await getGallery({ limit: 30, search: keyword.trim() || undefined });
        setGalleryImages(res.items);
      } else {
        const res = await getGalleryVideos({ limit: 24, search: keyword.trim() || undefined });
        setGalleryVideos(res.items);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '读取画廊素材失败');
    } finally {
      setDrawerLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadDrawerAssets(drawerTab, drawerSearch);
    });
    return () => { cancelled = true; };
  }, [drawerOpen, drawerTab, drawerSearch, loadDrawerAssets]);

  const nextSpawnPoint = useCallback(
    (offsetIndex = 0) => {
      const rect = stageRef.current?.getBoundingClientRect();
      const centerW = rect ? rect.width : 900;
      const centerH = rect ? rect.height : 560;
      const worldCenterX = (centerW * 0.36 - pan.x) / zoom;
      const worldCenterY = (centerH * 0.24 - pan.y) / zoom;
      const col = (cards.length + offsetIndex) % 3;
      const row = Math.floor((cards.length + offsetIndex) / 3) % 3;
      return {
        x: Math.round(worldCenterX + col * 260),
        y: Math.round(worldCenterY + row * 220),
      };
    },
    [cards.length, pan.x, pan.y, zoom],
  );

  const addNoteCard = useCallback(
    (preset?: { title: string; content: string; theme: BoardNoteTheme; x?: number; y?: number }) => {
      const pos = nextSpawnPoint();
      const theme = preset?.theme || NOTE_THEMES[cards.length % NOTE_THEMES.length];
      const next: BoardCardItem = {
        id: createBoardId(),
        kind: 'note',
        x: preset?.x ?? pos.x,
        y: preset?.y ?? pos.y,
        width: 240,
        height: 190,
        title: preset?.title || `分镜便签 #${cards.filter(c => c.kind === 'note').length + 1}`,
        content: preset?.content ?? '',
        noteTheme: theme,
      };
      setCards(current => [...current, next]);
    },
    [cards, nextSpawnPoint],
  );

  const seedStoryboardTemplate = () => {
    const baseX = Math.round((120 - pan.x) / zoom);
    const baseY = Math.round((110 - pan.y) / zoom);
    const beats: BoardCardItem[] = [
      {
        id: createBoardId(),
        kind: 'note',
        x: baseX,
        y: baseY,
        width: 250,
        height: 200,
        title: '镜头 #1 · 开场悬念特写',
        content: '微距低角度缓慢推近，柔和轮廓光勾勒商品剪影，轻雾弥漫，营造高级开箱仪式感。',
        noteTheme: 'amber',
      },
      {
        id: createBoardId(),
        kind: 'note',
        x: baseX + 276,
        y: baseY,
        width: 250,
        height: 200,
        title: '镜头 #2 · 核心卖点微距',
        content: '180° 环绕运镜展示材质纹理与高光切面，浅景深虚化背景，配合细腻环境音效。',
        noteTheme: 'mint',
      },
      {
        id: createBoardId(),
        kind: 'note',
        x: baseX + 552,
        y: baseY,
        width: 250,
        height: 200,
        title: '镜头 #3 · 全景品牌定格',
        content: '镜头平稳拉远呈现完整场景构图，光线温暖通透，主体居中定格收尾。',
        noteTheme: 'sky',
      },
    ];
    setCards(current => [...current, ...beats]);
    toast.success('已铺设三镜商业分镜模板，可继续拖入参考图搭配');
  };

  const addLocalFiles = useCallback(
    async (files: File[]) => {
      const valid = files.filter(f => ACCEPTED_IMAGE_MIMES.has(f.type)).slice(0, 12);
      if (!valid.length) return;
      const loaded = await Promise.allSettled(valid.map(readLocalImage));
      const newCards: BoardCardItem[] = [];
      loaded.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          const pos = nextSpawnPoint(idx);
          newCards.push({
            id: createBoardId(),
            kind: 'image',
            x: pos.x,
            y: pos.y,
            width: 240,
            height: 240,
            title: valid[idx].name.replace(/\.[^.]+$/, '') || `参考图 #${cards.length + idx + 1}`,
            imageUrl: res.value,
            thumbnailUrl: res.value,
          });
        } else {
          toast.error(res.reason instanceof Error ? res.reason.message : '图片读取失败');
        }
      });
      if (newCards.length) {
        setCards(current => [...current, ...newCards]);
        toast.success(`已添加 ${newCards.length} 张图片到灵感白板`);
      }
    },
    [cards.length, nextSpawnPoint],
  );

  const addGalleryImageToBoard = (img: GalleryImage) => {
    const pos = nextSpawnPoint();
    const ratio = img.width > 0 && img.height > 0 ? img.width / img.height : 1;
    const width = 240;
    const height = Math.max(160, Math.min(340, Math.round(width / ratio) + 34));
    setCards(current => [
      ...current,
      {
        id: createBoardId(),
        kind: 'image',
        x: pos.x,
        y: pos.y,
        width,
        height,
        title: img.prompt.slice(0, 28) || '画廊作品',
        content: img.prompt,
        imageUrl: img.imageUrl,
        thumbnailUrl: img.thumbnailUrl || img.imageUrl,
      },
    ]);
    toast.success('已放入灵感白板');
  };

  const addGalleryVideoToBoard = (vid: GalleryVideo) => {
    const pos = nextSpawnPoint();
    setCards(current => [
      ...current,
      {
        id: createBoardId(),
        kind: 'video',
        x: pos.x,
        y: pos.y,
        width: 280,
        height: 210,
        title: vid.prompt.slice(0, 28) || '视频成片',
        content: vid.prompt,
        videoUrl: vid.videoUrl,
      },
    ]);
    toast.success('视频成片已放入白板');
  };

  const autoArrangeGrid = () => {
    if (!cards.length) return;
    const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(cards.length))));
    const gap = 24;
    const startX = 60;
    const startY = 80;
    const colWidths = Array.from({ length: cols }, () => 260);
    setCards(current =>
      current.map((card, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        return {
          ...card,
          x: startX + col * (colWidths[col] + gap),
          y: startY + row * (240 + gap),
        };
      }),
    );
    setPan({ x: 48, y: 56 });
    setZoom(1);
    toast.success('已按分镜顺序整齐排列');
  };

  const toggleSelectCard = (id: string, additive: boolean) => {
    setSelectedIds(current => {
      if (additive) {
        return current.includes(id) ? current.filter(item => item !== id) : [...current, id];
      }
      return current.length === 1 && current[0] === id ? [] : [id];
    });
  };

  const removeCard = (id: string) => {
    setCards(current => current.filter(card => card.id !== id));
    setSelectedIds(current => current.filter(item => item !== id));
  };

  const selectedCards = useMemo(
    () =>
      selectedIds
        .map(id => cards.find(card => card.id === id))
        .filter((card): card is BoardCardItem => Boolean(card)),
    [cards, selectedIds],
  );
  const selectedImages = useMemo(
    () => selectedCards.filter(card => card.kind === 'image' && Boolean(card.imageUrl)),
    [selectedCards],
  );
  const selectedVideos = useMemo(
    () => selectedCards.filter(card => card.kind === 'video' && Boolean(card.videoUrl)),
    [selectedCards],
  );
  const selectedNotes = useMemo(
    () => selectedCards.filter(card => card.kind === 'note' && Boolean(card.content?.trim())),
    [selectedCards],
  );

  const combinedPrompt = useMemo(() => {
    const noteText = selectedNotes.map(note => note.content?.trim()).filter(Boolean).join('；');
    if (noteText) return noteText;
    return selectedCards.find(card => card.content?.trim())?.content?.trim() || selectedCards[0]?.title || '';
  }, [selectedCards, selectedNotes]);

  const handoffSelection = async (target: 'gemini-studio' | 'workspace' | 'video') => {
    if (!userId) {
      toast.error('请先登录后再跨工坊流转素材');
      return;
    }
    if (!inRouter || handoffBusy) return;

    if (target === 'video' && selectedImages.length === 0 && selectedVideos.length === 1) {
      const vid = selectedVideos[0];
      handOffAsset(userId, 'video', {
        imageDataUrl: '',
        videoUrl: vid.videoUrl,
        videoMode: 'extend',
        prompt: combinedPrompt || vid.title,
      });
      navigation?.navigator.push('/video', { assetSource: { prompt: combinedPrompt || vid.title } });
      return;
    }

    if (!selectedImages.length) {
      toast.error('请先在白板上选中至少 1 张图片卡片（可同时勾选分镜便签自动合并提示词）');
      return;
    }

    const limit = target === 'workspace' ? 16 : 14;
    const chosen = selectedImages.slice(0, limit);
    setHandoffBusy(true);
    try {
      const dataUrls = await Promise.all(chosen.map(card => toReferenceDataUrl(card.imageUrl!)));
      const videoMode = dataUrls.length === 1 ? 'image' : dataUrls.length === 2 ? 'first_last' : 'reference';
      handOffAsset(userId, target, {
        imageDataUrl: dataUrls[0],
        imageDataUrls: dataUrls,
        ...(target === 'video' ? { videoMode } : {}),
        prompt: combinedPrompt,
      });
      const dest = target === 'video' ? '/video' : target === 'gemini-studio' ? '/gemini-studio' : '/workspace';
      navigation?.navigator.push(dest, { assetSource: { prompt: combinedPrompt } });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '素材打包失败，请稍后重试');
    } finally {
      setHandoffBusy(false);
    }
  };

  const exportBoardPng = async () => {
    const targets = selectedCards.length > 0 ? selectedCards : cards;
    if (!targets.length || exporting) {
      toast.error('白板上还没有可导出的内容');
      return;
    }
    setExporting(true);
    try {
      const minX = Math.min(...targets.map(c => c.x));
      const minY = Math.min(...targets.map(c => c.y));
      const maxX = Math.max(...targets.map(c => c.x + c.width));
      const maxY = Math.max(...targets.map(c => c.y + c.height));
      const pad = 40;
      const canvasW = Math.min(4096, Math.max(640, maxX - minX + pad * 2));
      const canvasH = Math.min(4096, Math.max(420, maxY - minY + pad * 2));

      const canvas = document.createElement('canvas');
      canvas.width = canvasW;
      canvas.height = canvasH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法初始化导出画布');

      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, canvasW, canvasH);

      for (let idx = 0; idx < targets.length; idx += 1) {
        const card = targets[idx];
        const rx = card.x - minX + pad;
        const ry = card.y - minY + pad;
        ctx.fillStyle = card.kind === 'note' ? '#fef3c7' : '#ffffff';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(rx, ry, card.width, card.height, 12);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#0f172a';
        ctx.font = '600 13px sans-serif';
        ctx.fillText(`#${idx + 1} ${card.title}`.slice(0, 26), rx + 12, ry + 22);

        if (card.kind === 'image' && card.imageUrl) {
          try {
            const safeUrl = card.imageUrl.startsWith('data:') ? card.imageUrl : await toReferenceDataUrl(card.imageUrl);
            const img = await loadCanvasImage(safeUrl);
            ctx.drawImage(img, rx + 8, ry + 32, card.width - 16, card.height - 40);
          } catch {
            ctx.fillStyle = '#64748b';
            ctx.fillText('[图片素材]', rx + 12, ry + 60);
          }
        } else if (card.kind === 'note' && card.content) {
          ctx.fillStyle = '#334155';
          ctx.font = '12px sans-serif';
          const text = card.content;
          const lineLen = Math.max(12, Math.floor((card.width - 24) / 13));
          for (let line = 0; line < 7 && line * lineLen < text.length; line += 1) {
            ctx.fillText(text.slice(line * lineLen, (line + 1) * lineLen), rx + 12, ry + 48 + line * 18);
          }
        }
      }

      const url = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = url;
      link.download = `tuhui-storyboard-${Date.now()}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      toast.success('已导出分镜灵感拼盘 PNG');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导出 PNG 失败');
    } finally {
      setExporting(false);
    }
  };

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget && !(event.target as HTMLElement).classList.contains('ic-world')) {
      return;
    }
    setSelectedIds([]);
    setIsPanning(true);
    dragInteractionRef.current = {
      type: 'pan',
      startClientX: event.clientX,
      startClientY: event.clientY,
      originPanX: pan.x,
      originPanY: pan.y,
    };
  };

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.1 : -0.1;
      setZoom(current => Math.max(0.35, Math.min(2.2, Number((current + delta).toFixed(2)))));
    } else {
      setPan(current => ({ x: current.x - event.deltaX, y: current.y - event.deltaY }));
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const tag = (event.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const files = Array.from(event.clipboardData?.files || []).filter(f => ACCEPTED_IMAGE_MIMES.has(f.type));
    if (files.length) {
      event.preventDefault();
      void addLocalFiles(files);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropActive(false);
    const files = Array.from(event.dataTransfer?.files || []).filter(f => ACCEPTED_IMAGE_MIMES.has(f.type));
    if (files.length) void addLocalFiles(files);
  };

  return (
    <div className="ic-board-root" onPaste={handlePaste} tabIndex={0} aria-label="图绘原生灵感白板">
      <div
        ref={stageRef}
        className={`ic-stage-wrap${isPanning ? ' is-panning' : ''}${dropActive ? ' is-drop-active' : ''}`}
        onPointerDown={handleStagePointerDown}
        onWheel={handleWheel}
        onDragOver={event => {
          event.preventDefault();
          setDropActive(true);
        }}
        onDragLeave={() => setDropActive(false)}
        onDrop={handleDrop}
      >
        {/* Top-left floating creation toolbar */}
        <div className="ic-floating-toolbar" role="toolbar" aria-label="白板创作工具栏">
          <button type="button" className="btn-primary btn-sm" onClick={() => setDrawerOpen(v => !v)}>
            <FolderOpen size={13.5} />
            <span>从画廊导入</span>
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={() => fileInputRef.current?.click()}>
            <ImagePlus size={13.5} />
            <span>上传参考图</span>
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={() => addNoteCard()}>
            <StickyNote size={13.5} />
            <span>添加分镜便签</span>
          </button>
          <span className="ic-toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn-quiet btn-sm"
            disabled={!cards.length}
            onClick={autoArrangeGrid}
            title="将白板上的卡片按分镜网格整齐排列"
          >
            <LayoutGrid size={13.5} />
            <span>一键排版</span>
          </button>
          <button
            type="button"
            className="btn-quiet btn-sm"
            disabled={!cards.length || exporting}
            onClick={() => void exportBoardPng()}
            title="将当前分镜拼盘导出为高清 PNG"
          >
            {exporting ? <LoaderCircle size={13.5} className="animate-spin" /> : <Download size={13.5} />}
            <span>导出拼盘</span>
          </button>
          {cards.length > 0 && (
            <button
              type="button"
              className="btn-quiet btn-sm text-[var(--status-danger)]"
              onClick={() => {
                setCards([]);
                setSelectedIds([]);
                toast.success('已清空灵感白板');
              }}
            >
              <Trash2 size={13} />
              <span>清空</span>
            </button>
          )}
        </div>

        {/* Infinite World Container */}
        <div
          className="ic-world"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
          {cards.map((card, index) => {
            const selectionIndex = selectedIds.indexOf(card.id);
            const isSelected = selectionIndex !== -1;
            const badgeText = isSelected ? `#${selectionIndex + 1}` : `${index + 1}`;
            return (
              <article
                key={card.id}
                style={{
                  left: `${card.x}px`,
                  top: `${card.y}px`,
                  width: `${card.width}px`,
                  height: `${card.height}px`,
                }}
                className={
                  'ic-card'
                  + (card.kind === 'note' ? ` is-note theme-${card.noteTheme || 'amber'}` : '')
                  + (isSelected ? ' is-selected' : '')
                }
                aria-label={`白板卡片 ${card.title}`}
                onPointerDown={event => {
                  if ((event.target as HTMLElement).closest('button, input, textarea, video')) return;
                  if (event.shiftKey || event.metaKey || event.ctrlKey) {
                    toggleSelectCard(card.id, true);
                  } else if (!isSelected) {
                    setSelectedIds([card.id]);
                  }
                }}
              >
                <div
                  className="ic-card-head"
                  onPointerDown={event => {
                    if ((event.target as HTMLElement).closest('button, input')) return;
                    event.stopPropagation();
                    if (!isSelected && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
                      setSelectedIds([card.id]);
                    }
                    dragInteractionRef.current = {
                      type: 'move',
                      id: card.id,
                      startClientX: event.clientX,
                      startClientY: event.clientY,
                      originX: card.x,
                      originY: card.y,
                    };
                  }}
                >
                  <button
                    type="button"
                    className={`ic-select-pill${isSelected ? ' is-on' : ''}`}
                    onClick={() => toggleSelectCard(card.id, true)}
                    aria-pressed={isSelected}
                    aria-label={`多选标记 ${card.title}`}
                    title="点击按顺序多选（#1 首帧 → #2 尾帧）"
                  >
                    {isSelected ? badgeText : <Check size={10} />}
                  </button>
                  <input
                    className="ic-card-title-input"
                    value={card.title}
                    aria-label={`卡片标题 ${card.title}`}
                    onChange={event =>
                      setCards(current =>
                        current.map(c => (c.id === card.id ? { ...c, title: event.target.value } : c)),
                      )
                    }
                  />
                  {card.kind === 'note' && (
                    <span className="ic-note-swatches" aria-label="便签配色">
                      {NOTE_THEMES.map(theme => (
                        <button
                          key={theme}
                          type="button"
                          className={`ic-swatch ${theme}`}
                          aria-label={`切换${theme}配色`}
                          onClick={() =>
                            setCards(current =>
                              current.map(c => (c.id === card.id ? { ...c, noteTheme: theme } : c)),
                            )
                          }
                        />
                      ))}
                    </span>
                  )}
                  {card.kind === 'image' && card.imageUrl && (
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      aria-label={`放大查看 ${card.title}`}
                      onClick={() => setLightboxCard(card)}
                    >
                      <Maximize2 size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    aria-label={`移除卡片 ${card.title}`}
                    onClick={() => removeCard(card.id)}
                  >
                    <X size={12.5} />
                  </button>
                </div>

                {card.kind === 'image' && card.imageUrl && (
                  <div className="ic-card-media" onDoubleClick={() => setLightboxCard(card)}>
                    <img src={card.thumbnailUrl || card.imageUrl} alt={card.title} draggable={false} />
                  </div>
                )}

                {card.kind === 'video' && card.videoUrl && (
                  <div className="ic-card-media">
                    <video src={card.videoUrl} controls muted loop playsInline preload="metadata" />
                  </div>
                )}

                {card.kind === 'note' && (
                  <textarea
                    className="ic-note-textarea"
                    placeholder="记录分镜运镜、画面卖点或脚本台词（与参考图一起多选时会自动合并为生图/生视频提示词）…"
                    value={card.content || ''}
                    aria-label={`便签内容 ${card.title}`}
                    onChange={event =>
                      setCards(current =>
                        current.map(c => (c.id === card.id ? { ...c, content: event.target.value } : c)),
                      )
                    }
                  />
                )}

                <div
                  className="ic-resize-handle"
                  aria-hidden="true"
                  onPointerDown={event => {
                    event.stopPropagation();
                    dragInteractionRef.current = {
                      type: 'resize',
                      id: card.id,
                      startClientX: event.clientX,
                      startClientY: event.clientY,
                      originW: card.width,
                      originH: card.height,
                    };
                  }}
                />
              </article>
            );
          })}
        </div>

        {/* Empty Starter Guide */}
        {cards.length === 0 && (
          <div className="ic-empty-guide">
            <div className="ic-empty-card">
              <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
                <Sparkles size={20} />
              </div>
              <h2 className="text-base font-semibold text-[var(--fg)]">图绘灵感白板 · 跨工坊分镜拼盘</h2>
              <p className="mt-1.5 text-xs leading-5 text-[var(--fg-muted)]">
                自由汇集画廊图片、视频成片与分镜便签；按顺序勾选卡片即可一键送入
                <strong> Gemini 14 图融合</strong>、<strong>视频首尾帧过渡</strong> 或 <strong>GPT 电商精修</strong>。
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button type="button" className="btn-primary btn-sm" onClick={() => setDrawerOpen(true)}>
                  <FolderOpen size={14} />从画廊导入作品
                </button>
                <button type="button" className="btn-ghost btn-sm" onClick={() => fileInputRef.current?.click()}>
                  <ImagePlus size={14} />上传本地图片
                </button>
                <button type="button" className="btn-ghost btn-sm" onClick={seedStoryboardTemplate}>
                  <StickyNote size={14} />生成三镜分镜模板
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Multi-Studio Selection Action Dock */}
        {selectedCards.length > 0 && (
          <div className="ic-selection-dock" role="region" aria-label="已选卡片跨工坊操作栏">
            <span className="ic-selection-count tabular">
              已按序选 {selectedCards.length} 项
              {selectedImages.length === 2 ? '（#1 首帧 → #2 尾帧）' : ''}
            </span>
            {inRouter && selectedImages.length > 0 && (
              <>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={handoffBusy}
                  onClick={() => void handoffSelection('video')}
                >
                  <Film size={13.5} />
                  <span>
                    {selectedImages.length === 2
                      ? '首尾帧生视频'
                      : selectedImages.length > 2
                        ? '多图参考生视频'
                        : '图生视频'}
                  </span>
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={handoffBusy}
                  onClick={() => void handoffSelection('gemini-studio')}
                >
                  <Gem size={13.5} />
                  <span>{selectedImages.length > 1 ? '送 Gemini 多图融合' : '送 Gemini 4K 精修'}</span>
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={handoffBusy}
                  onClick={() => void handoffSelection('workspace')}
                >
                  <Package size={13.5} />
                  <span>送 GPT 工坊</span>
                </button>
              </>
            )}
            {inRouter && selectedImages.length === 0 && selectedVideos.length === 1 && (
              <button
                type="button"
                className="btn-primary btn-sm"
                onClick={() => void handoffSelection('video')}
              >
                <Film size={13.5} />
                <span>送视频工坊无缝续写</span>
              </button>
            )}
            <button type="button" className="btn-quiet btn-sm" onClick={() => setSelectedIds([])}>
              取消选择
            </button>
          </div>
        )}

        {/* Zoom Controls */}
        <div className="ic-zoom-hud" aria-label="画布缩放控制">
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="缩小画布"
            onClick={() => setZoom(z => Math.max(0.35, Number((z - 0.15).toFixed(2))))}
          >
            <Minus size={13} />
          </button>
          <span className="min-w-[44px] text-center font-medium tabular">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="放大画布"
            onClick={() => setZoom(z => Math.min(2.2, Number((z + 0.15).toFixed(2))))}
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="重置画布视角"
            title="重置视角"
            onClick={() => {
              setPan({ x: 48, y: 68 });
              setZoom(1);
            }}
          >
            <RotateCcw size={12.5} />
          </button>
        </div>

        {/* Slide-over Gallery Asset Picker */}
        {drawerOpen && (
          <aside className="ic-drawer" aria-label="画廊素材导入抽屉">
            <div className="flex items-center justify-between border-b border-[var(--line-subtle)] px-3.5 py-2.5">
              <strong className="text-xs font-semibold text-[var(--fg)]">导入画廊作品到白板</strong>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label="关闭画廊抽屉"
                onClick={() => setDrawerOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="flex items-center gap-2 border-b border-[var(--line-subtle)] px-3 py-2">
              <div className="segmented segmented-sm" role="group" aria-label="素材类型">
                <button
                  type="button"
                  aria-pressed={drawerTab === 'image'}
                  onClick={() => setDrawerTab('image')}
                >
                  图片作品
                </button>
                <button
                  type="button"
                  aria-pressed={drawerTab === 'video'}
                  onClick={() => setDrawerTab('video')}
                >
                  视频成片
                </button>
              </div>
              <div className="relative flex-1">
                <Search
                  size={13}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[var(--fg-subtle)]"
                />
                <input
                  value={drawerSearch}
                  onChange={event => setDrawerSearch(event.target.value)}
                  placeholder="搜索提示词…"
                  aria-label="搜索画廊素材"
                  className="input-field h-7 pl-7 text-xs"
                />
              </div>
            </div>
            {drawerLoading ? (
              <div className="flex flex-1 items-center justify-center text-xs text-[var(--fg-muted)]">
                <LoaderCircle size={15} className="mr-1.5 animate-spin" />
                正在读取画廊…
              </div>
            ) : drawerTab === 'image' ? (
              galleryImages.length > 0 ? (
                <div className="ic-drawer-grid">
                  {galleryImages.map(img => (
                    <button
                      key={img.id}
                      type="button"
                      className="ic-drawer-item"
                      onClick={() => addGalleryImageToBoard(img)}
                      title={`点击放入白板：${img.prompt}`}
                    >
                      <img src={img.thumbnailUrl || img.imageUrl} alt={img.prompt} loading="lazy" />
                      <span className="ic-drawer-caption">{img.prompt || '未命名图片'}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-[var(--fg-muted)]">
                  暂无匹配的图片作品，可先在生图工坊创作或直接上传本地图片
                </div>
              )
            ) : galleryVideos.length > 0 ? (
              <div className="ic-drawer-grid">
                {galleryVideos.map(vid => (
                  <button
                    key={vid.id}
                    type="button"
                    className="ic-drawer-item"
                    onClick={() => addGalleryVideoToBoard(vid)}
                    title={`点击放入白板：${vid.prompt}`}
                  >
                    <video src={vid.videoUrl} muted preload="metadata" />
                    <span className="ic-drawer-caption">{vid.prompt || '未命名视频'}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-[var(--fg-muted)]">
                暂无匹配的视频成片
              </div>
            )}
          </aside>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        className="hidden"
        onChange={event => {
          const files = Array.from(event.target.files || []);
          if (files.length) void addLocalFiles(files);
          event.target.value = '';
        }}
      />

      <ImageLightbox
        src={lightboxCard?.imageUrl}
        alt={lightboxCard?.title}
        title={lightboxCard?.content || lightboxCard?.title}
        onClose={() => setLightboxCard(null)}
      />
    </div>
  );
}
