import { useState, useEffect, useCallback, useMemo, useRef, useId, useContext } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { UNSAFE_NavigationContext, useInRouterContext } from 'react-router-dom';
import {
  Search, Heart, X, Download, Grid3X3, LayoutGrid, Check, Copy, BookOpen, RotateCcw, SlidersHorizontal, ChevronDown, Info,
  FolderPlus, Folder, FolderOpen, ArrowLeft, ChevronRight, Pencil, Images, Trash2, Film, Play, LoaderCircle, Gem, Sparkles, Pin,
} from 'lucide-react';
import {
  createGalleryGroup,
  dissolveGalleryGroup,
  GalleryGroup,
  GalleryFolder,
  GalleryImage,
  GalleryStudy,
  GalleryVideo,
  getGalleryVideos,
  getGalleryFolders,
  getGallery,
  getMyAssets,
  getGalleryStudy,
  getGalleryGroups,
  toggleFavorite,
  updateGalleryGroup,
} from '../api';
import toast from 'react-hot-toast';
import { OverlayPortal } from '../components/common/OverlayPortal';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { MasterDownload } from '../components/common/MasterDownload';
import { ImageLightbox } from '../components/common/ImageLightbox';
import { PageToolbar } from '../components/layout/PageToolbar';
import { useApplicationProfile } from '../contexts/ApplicationProfile';
import { DIALOG_DURATION_SECONDS, EASE_OUT_STRONG, ENTER_DURATION_SECONDS } from '../utils/motion';
import { downloadGalleryMedia, type GalleryDownload } from '../services/galleryDownloads';
import { AssetActions } from '../components/workspace/AssetActions';
import { getGalleryFilterOptions, type GalleryModelOption, type GalleryProviderOption } from '../modules/gallery/filters';
import { useUserStore } from '../store';
import { handOffAsset } from '../services/assetHandoff';
import { useAssetTray } from '../services/assetTray';
import { toReferenceDataUrl } from '../services/referenceImages';

const GALLERY_MIN_ASPECT = 0.45;
const GALLERY_MAX_ASPECT = 2.4;

/** Clamps extreme panorama ratios (e.g. 1:8 / 8:1) so cards never crush action buttons or stretch excessively. */
export function galleryCardAspectRatio(width?: number, height?: number): string | undefined {
  if (!width || !height || width <= 0 || height <= 0) return undefined;
  const clamped = Math.min(GALLERY_MAX_ASPECT, Math.max(GALLERY_MIN_ASPECT, width / height));
  return String(Number(clamped.toFixed(4)));
}

function localDateKey(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function dateSectionLabel(key: string, now = new Date()): string {
  const today = localDateKey(now);
  const yesterdayDate = new Date(now);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = localDateKey(yesterdayDate);
  if (key === today) return '今天';
  if (key === yesterday) return '昨天';
  const [, month, day] = key.split('-');
  return `${Number(month)}月${Number(day)}日`;
}

type GroupEditor =
  | { kind: 'create'; images: GalleryImage[] }
  | { kind: 'edit'; group: GalleryGroup };

function groupImages(editor: GroupEditor): GalleryImage[] {
  return editor.kind === 'create' ? editor.images : editor.group.images;
}

function GalleryVideoTile({
  video,
  selected,
  selectionMode,
  downloading,
  onToggle,
  onPreview,
  onDownload,
}: {
  video: GalleryVideo;
  selected: boolean;
  selectionMode: boolean;
  downloading: boolean;
  onToggle: (id: string) => void;
  onPreview: (video: GalleryVideo) => void;
  onDownload: (media: GalleryDownload[]) => void;
}) {
  return (
    <div
      className={'gallery-card gallery-video-card' + (selected ? ' is-selected' : '') + (selectionMode ? ' is-selecting' : '')}
      role="button"
      tabIndex={0}
      aria-label={`${selectionMode ? '选择' : '查看'}视频 ${video.prompt}`}
      aria-pressed={selectionMode ? selected : undefined}
      onClick={() => (selectionMode ? onToggle(video.id) : onPreview(video))}
      onKeyDown={event => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          if (selectionMode) onToggle(video.id);
          else onPreview(video);
        }
      }}
    >
      <video src={video.videoUrl} muted playsInline preload="metadata" aria-label={video.prompt} />
      <span className="gallery-video-play" aria-hidden="true"><Play size={22} /></span>
      <div className="gallery-video-caption">
        <p>{video.prompt}</p>
        <span>{video.ownerName} · {video.width} × {video.height}</span>
      </div>
      {selectionMode ? (
        <span className="gallery-card-check" aria-hidden="true"><Check size={13} /></span>
      ) : (
        <div className="gallery-card-actions">
          <button
            type="button"
            className="gallery-card-action"
            aria-label={`下载视频 ${video.prompt}`}
            title="下载视频"
            disabled={downloading}
            onClick={event => {
              event.stopPropagation();
              onDownload([{ id: video.id, url: video.videoUrl, kind: 'video' }]);
            }}
          >
            <Download size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

export function GalleryPage() {
  const personal = useApplicationProfile()?.edition === 'personal';
  const [folders, setFolders] = useState<GalleryFolder[]>([]);
  const [folderTotal, setFolderTotal] = useState(0);
  const [activeFolder, setActiveFolder] = useState<GalleryFolder | null>(null);
  const [foldersLoading, setFoldersLoading] = useState(true);
  const [foldersError, setFoldersError] = useState('');
  const [imagesError, setImagesError] = useState('');
  const [groupsError, setGroupsError] = useState('');
  const [groupsLoading, setGroupsLoading] = useState(false);
  const folderRequestVersion = useRef(0);
  const activeOwnerId = activeFolder ? activeFolder.ownerId ?? 'unassigned' : undefined;
  const [mediaType, setMediaType] = useState<'image' | 'video'>('image');
  const isVideo = mediaType === 'video';
  const [videos, setVideos] = useState<GalleryVideo[]>([]);
  const [videoPreview, setVideoPreview] = useState<GalleryVideo | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState('');
  const downloadController = useRef<AbortController | null>(null);
  const downloadVersion = useRef(0);
  const [items, setItems] = useState<GalleryImage[]>([]);
  const [groups, setGroups] = useState<GalleryGroup[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const [search, setSearch] = useState('');
  const [mineOnly, setMineOnly] = useState(false);
  const [favOnly, setFavOnly] = useState(false);
  const [assetsOnly, setAssetsOnly] = useState(false);
  const [tag, setTag] = useState('');
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [providerOptions, setProviderOptions] = useState<GalleryProviderOption[]>([]);
  const filterOptionsRequestVersion = useRef(0);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [lifecycle, setLifecycle] = useState<'active' | 'discarded' | ''>('');
  const [loading, setLoading] = useState(false);
  const [lightbox, setLightbox] = useState<GalleryImage | null>(null);
  const [referencePreview, setReferencePreview] = useState('');
  const [studyOpen, setStudyOpen] = useState(false);
  const [study, setStudy] = useState<GalleryStudy | null>(null);
  const [studyError, setStudyError] = useState('');
  const [studyLoading, setStudyLoading] = useState(false);
  const [expandedGroup, setExpandedGroup] = useState<GalleryGroup | null>(null);
  const [groupEditor, setGroupEditor] = useState<GroupEditor | null>(null);
  const [groupName, setGroupName] = useState('');
  const [coverImageId, setCoverImageId] = useState('');
  const [savingGroup, setSavingGroup] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [cols, setCols] = useState<4 | 8>(4);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const inRouter = useInRouterContext();
  const navigation = useContext(UNSAFE_NavigationContext);
  const userId = useUserStore(state => state.userId);
  const canUseWorkspace = useUserStore(state => Boolean(state.permissions?.canUseWorkspace));
  const { pin: pinToTray, unpin: unpinFromTray, isPinned: isInTray } = useAssetTray();
  const openLightbox = useCallback((image: GalleryImage) => {
    setReferencePreview('');
    setStudyOpen(false);
    setStudy(null);
    setStudyError('');
    setLightbox(image);
  }, []);

  const loadStudy = useCallback(async () => {
    if (!lightbox) return;
    setStudyOpen(true);
    setStudyLoading(true);
    setStudyError('');
    try { setStudy(await getGalleryStudy(lightbox.id)); }
    catch { setStudy(null); setStudyError('学习资料暂时无法读取'); }
    finally { setStudyLoading(false); }
  }, [lightbox]);

  const copyStudyPrompt = useCallback(async () => {
    if (!study?.prompt) return;
    try { await navigator.clipboard.writeText(study.prompt); toast.success('提示词已复制'); }
    catch { toast.error('复制失败，请手动选择提示词'); }
  }, [study]);

  const advancedFilterCount = [provider, model.trim(), tag.trim(), dateFrom, dateTo, !isVideo && lifecycle].filter(Boolean).length;
  const filterCount = [searchInput.trim() || search, mineOnly, favOnly, provider, model.trim(), tag.trim(), dateFrom, dateTo, !isVideo && lifecycle].filter(Boolean).length;
  const resetFilters = () => {
    setSearchInput('');
    setSearch('');
    setMineOnly(false);
    setFavOnly(false);
    setTag('');
    setProvider('');
    setModel('');
    setDateFrom('');
    setDateTo('');
    setLifecycle('');
  };

  const providerLabelMap = useMemo(
    () => new Map(providerOptions.map(item => [item.provider, item.providerLabel])),
    [providerOptions],
  );

  const availableModels = useMemo<GalleryModelOption[]>(() => {
    if (provider) {
      return providerOptions.find(item => item.provider === provider)?.models ?? [];
    }
    const merged = new Map<string, number>();
    for (const item of providerOptions) {
      for (const entry of item.models) {
        merged.set(entry.model, (merged.get(entry.model) || 0) + entry.count);
      }
    }
    return [...merged.entries()]
      .map(([name, count]) => ({ model: name, count }))
      .sort((a, b) => b.count - a.count || a.model.localeCompare(b.model));
  }, [provider, providerOptions]);

  const handleProviderChange = (nextProvider: string) => {
    setProvider(nextProvider);
    if (nextProvider && model) {
      const nextModels = providerOptions.find(item => item.provider === nextProvider)?.models ?? [];
      if (!nextModels.some(entry => entry.model === model)) {
        setModel('');
      }
    }
  };

  const viewVersion = useRef(0);
  const requestVersion = useRef(0);
  const groupRequestVersion = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const galleryQuery = useMemo(() => ({
    search: search || undefined,
    favorite: !isVideo && favOnly || undefined,
    mine: mineOnly || undefined,
    ownerId: assetsOnly ? undefined : activeOwnerId,
    tag: tag.trim() || undefined,
    provider: provider || undefined,
    model: model.trim() || undefined,
    prompt: search || undefined,
    createdFrom: dateFrom || undefined,
    createdTo: dateTo || undefined,
    lifecycle: !isVideo && lifecycle || undefined,
  }), [search, favOnly, mineOnly, activeOwnerId, isVideo, tag, provider, model, dateFrom, dateTo, assetsOnly, lifecycle]);

  const filterOptionsQuery = useMemo(() => ({
    mediaType,
    assetsOnly: assetsOnly || undefined,
    search: search || undefined,
    favorite: !isVideo && favOnly || undefined,
    mine: mineOnly || undefined,
    ownerId: assetsOnly ? undefined : activeOwnerId,
    tag: tag.trim() || undefined,
    prompt: search || undefined,
    createdFrom: dateFrom || undefined,
    createdTo: dateTo || undefined,
    lifecycle: !isVideo && lifecycle || undefined,
  }), [mediaType, assetsOnly, search, favOnly, mineOnly, activeOwnerId, isVideo, tag, dateFrom, dateTo, lifecycle]);

  useEffect(() => {
    const requestId = ++filterOptionsRequestVersion.current;
    void getGalleryFilterOptions(filterOptionsQuery)
      .then(data => {
        if (requestId === filterOptionsRequestVersion.current) {
          setProviderOptions(Array.isArray(data?.providers) ? data.providers : []);
        }
      })
      .catch(() => {
        if (requestId === filterOptionsRequestVersion.current) {
          setProviderOptions([]);
        }
      });
    return () => {
      filterOptionsRequestVersion.current += 1;
    };
  }, [filterOptionsQuery]);

  const runFoldersFetch = useCallback(async () => {
    const requestId = ++folderRequestVersion.current;
    try {
      const data = await getGalleryFolders({ ...galleryQuery, ownerId: undefined, mediaType });
      if (requestId !== folderRequestVersion.current) return;
      setFolders(data.folders);
      setFolderTotal(data.total);
      setFoldersError('');
    } catch (error: unknown) {
      if (requestId === folderRequestVersion.current) setFoldersError(error instanceof Error ? error.message : '加载用户文件夹失败');
    } finally {
      if (requestId === folderRequestVersion.current) setFoldersLoading(false);
    }
  }, [galleryQuery, mediaType]);

  const loadFolders = useCallback(async () => {
    setFoldersLoading(true);
    setFoldersError('');
    await runFoldersFetch();
  }, [runFoldersFetch]);

  const runGroupsFetch = useCallback(async () => {
    if (!activeOwnerId || isVideo || assetsOnly) return;
    const requestId = ++groupRequestVersion.current;
    try {
      const data = await getGalleryGroups(galleryQuery);
      if (requestId === groupRequestVersion.current) {
        setGroups(data);
        setGroupsError('');
      }
    } catch (error: unknown) {
      if (requestId === groupRequestVersion.current) {
        setGroupsError(error instanceof Error ? error.message : '加载图组失败');
      }
    } finally {
      if (requestId === groupRequestVersion.current) setGroupsLoading(false);
    }
  }, [galleryQuery, activeOwnerId, isVideo, assetsOnly]);

  const loadGroups = useCallback(async () => {
    if (!activeOwnerId || isVideo || assetsOnly) return;
    setGroupsLoading(true);
    setGroupsError('');
    await runGroupsFetch();
  }, [activeOwnerId, isVideo, assetsOnly, runGroupsFetch]);

  const runItemsFetch = useCallback(async (reset = false, nextCursor?: string | null) => {
    if (!activeOwnerId && !assetsOnly) return;
    const requestId = ++requestVersion.current;
    try {
      const query = {
        limit: 20,
        ...galleryQuery,
        favorite: !isVideo && favOnly || undefined,
        cursor: reset ? undefined : (nextCursor ?? undefined),
      };
      if (isVideo) {
        const data = await getGalleryVideos(query);
        if (requestId !== requestVersion.current) return;
        setVideos(previous => reset ? data.items : [...new Map([...previous, ...data.items].map(item => [item.id, item])).values()]);
        setTotal(data.total);
        setCursor(data.nextCursor);
        setImagesError('');
      } else {
        const data = await (assetsOnly ? getMyAssets(query) : getGallery(query));
        if (requestId !== requestVersion.current) return;
        setItems(previous => reset ? data.items : [...new Map([...previous, ...data.items].map(item => [item.id, item])).values()]);
        setTotal(data.total);
        setCursor(data.nextCursor);
        setImagesError('');
      }
    } catch (error: unknown) {
      if (requestId === requestVersion.current) {
        setImagesError(error instanceof Error ? error.message : '加载画廊失败');
      }
    } finally {
      if (requestId === requestVersion.current) setLoading(false);
    }
  }, [galleryQuery, activeOwnerId, isVideo, favOnly, assetsOnly]);

  const load = useCallback(async (reset = false, nextCursor?: string | null) => {
    if (!activeOwnerId && !assetsOnly) return;
    setImagesError('');
    setLoading(true);
    await runItemsFetch(reset, nextCursor);
  }, [activeOwnerId, assetsOnly, runItemsFetch]);

  const refreshGallery = useCallback(async () => {
    setCursor(null);
    setSelectedIds(new Set());
    await Promise.all([loadFolders(), load(true), loadGroups()]);
  }, [load, loadGroups, loadFolders]);

  const galleryViewKey = useMemo(
    () => JSON.stringify([galleryQuery, activeOwnerId, isVideo, favOnly, assetsOnly]),
    [galleryQuery, activeOwnerId, isVideo, favOnly, assetsOnly],
  );
  const [prevGalleryViewKey, setPrevGalleryViewKey] = useState(galleryViewKey);
  if (galleryViewKey !== prevGalleryViewKey) {
    setPrevGalleryViewKey(galleryViewKey);
    setDownloading(false);
    setDownloadProgress('');
    setItems([]);
    setVideos([]);
    setGroups([]);
    setFoldersLoading(true);
    setLoading(Boolean(activeOwnerId || assetsOnly));
    setGroupsLoading(Boolean(activeOwnerId && !isVideo && !assetsOnly));
    setTotal(0);
    setCursor(null);
    setSelectionMode(false);
    setSelectedIds(new Set());
    setImagesError('');
    setGroupsError('');
    setFoldersError('');
    setExpandedGroup(null);
    setLightbox(null);
    setVideoPreview(null);
    setGroupEditor(null);
    setSavingGroup(false);
  }

  useEffect(() => {
    viewVersion.current += 1;
    downloadVersion.current += 1;
    downloadController.current?.abort();

    const folderReqId = ++folderRequestVersion.current;
    void getGalleryFolders({ ...galleryQuery, ownerId: undefined, mediaType })
      .then(data => {
        if (folderReqId !== folderRequestVersion.current) return;
        setFolders(data.folders);
        setFolderTotal(data.total);
        setFoldersError('');
      })
      .catch((error: unknown) => {
        if (folderReqId === folderRequestVersion.current) {
          setFoldersError(error instanceof Error ? error.message : '加载用户文件夹失败');
        }
      })
      .finally(() => {
        if (folderReqId === folderRequestVersion.current) setFoldersLoading(false);
      });

    if (activeOwnerId || assetsOnly) {
      const itemReqId = ++requestVersion.current;
      const query = {
        limit: 20,
        ...galleryQuery,
        favorite: !isVideo && favOnly || undefined,
        cursor: undefined,
      };
      if (isVideo) {
        void getGalleryVideos(query)
          .then(data => {
            if (itemReqId !== requestVersion.current) return;
            setVideos(data.items);
            setTotal(data.total);
            setCursor(data.nextCursor);
            setImagesError('');
          })
          .catch((error: unknown) => {
            if (itemReqId === requestVersion.current) {
              setImagesError(error instanceof Error ? error.message : '加载画廊失败');
            }
          })
          .finally(() => {
            if (itemReqId === requestVersion.current) setLoading(false);
          });
      } else {
        void (assetsOnly ? getMyAssets(query) : getGallery(query))
          .then(data => {
            if (itemReqId !== requestVersion.current) return;
            setItems(data.items);
            setTotal(data.total);
            setCursor(data.nextCursor);
            setImagesError('');
          })
          .catch((error: unknown) => {
            if (itemReqId === requestVersion.current) {
              setImagesError(error instanceof Error ? error.message : '加载画廊失败');
            }
          })
          .finally(() => {
            if (itemReqId === requestVersion.current) setLoading(false);
          });
      }
    }

    if (activeOwnerId && !isVideo && !assetsOnly) {
      const groupReqId = ++groupRequestVersion.current;
      void getGalleryGroups(galleryQuery)
        .then(data => {
          if (groupReqId === groupRequestVersion.current) {
            setGroups(data);
            setGroupsError('');
          }
        })
        .catch((error: unknown) => {
          if (groupReqId === groupRequestVersion.current) {
            setGroupsError(error instanceof Error ? error.message : '加载图组失败');
          }
        })
        .finally(() => {
          if (groupReqId === groupRequestVersion.current) setGroupsLoading(false);
        });
    }

    return () => {
      viewVersion.current += 1;
      requestVersion.current += 1;
      groupRequestVersion.current += 1;
      folderRequestVersion.current += 1;
    };
  }, [galleryQuery, mediaType, activeOwnerId, isVideo, favOnly, assetsOnly]);

  useEffect(() => () => {
    downloadVersion.current += 1;
    downloadController.current?.abort();
    requestVersion.current += 1;
    groupRequestVersion.current += 1;
    folderRequestVersion.current += 1;
  }, []);

  const patchFavorite = (imageId: string, isFavorite: boolean) => {
    setItems(current => current
      .map(image => image.id === imageId ? { ...image, isFavorite } : image)
      .filter(image => !favOnly || image.isFavorite));
    const patchGroup = (group: GalleryGroup): GalleryGroup | null => {
      const images = group.images
        .map(image => image.id === imageId ? { ...image, isFavorite } : image)
        .filter(image => !favOnly || image.isFavorite);
      if (!images.length) return null;
      const cover = images.find(image => image.id === group.coverImageId) || images[0];
      return { ...group, images, imageCount: images.length, cover, coverImageId: cover.id };
    };
    setGroups(current => current.map(patchGroup).filter((group): group is GalleryGroup => group !== null));
    setExpandedGroup(current => current ? patchGroup(current) : null);
    if (lightbox?.id === imageId) setLightbox(current => current && (!favOnly || isFavorite) ? { ...current, isFavorite } : null);
  };

  const handleFav = async (id: string, event?: React.MouseEvent) => {
    event?.stopPropagation();
    const view = viewVersion.current;
    try {
      const { isFavorite } = await toggleFavorite(id);
      if (view !== viewVersion.current) return;
      patchFavorite(id, isFavorite);
      if (favOnly && !isFavorite) void refreshGallery();
    } catch (error: unknown) {
      if (view === viewVersion.current) toast.error(error instanceof Error ? error.message : '收藏操作失败');
    }
  };

  const toggleSelection = (id: string, event?: React.MouseEvent) => {
    event?.stopPropagation();
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openCreateGroup = () => {
    const selectedImages = items.filter(image => selectedIds.has(image.id) && image.isMine && !image.galleryGroupId);
    if (selectedImages.length < 2) {
      toast.error('请先选择至少两张图片');
      return;
    }
    setGroupEditor({ kind: 'create', images: selectedImages });
    setGroupName('新图组');
    setCoverImageId(selectedImages[0].id);
  };

  const openGroupEditor = (group: GalleryGroup, event: React.MouseEvent) => {
    event.stopPropagation();
    setGroupEditor({ kind: 'edit', group });
    setGroupName(group.name);
    setCoverImageId(group.coverImageId);
  };

  const closeGroupEditor = (force = false) => {
    if (savingGroup && !force) return;
    setGroupEditor(null);
    setGroupName('');
    setCoverImageId('');
  };

  const saveGroup = async () => {
    if (!groupEditor) return;
    const view = viewVersion.current;
    const name = groupName.trim();
    if (!name) {
      toast.error('请输入图组名称');
      return;
    }
    setSavingGroup(true);
    try {
      if (groupEditor.kind === 'create') {
        await createGalleryGroup({
          name,
          imageIds: groupEditor.images.map(image => image.id),
          coverImageId,
        });
        if (view !== viewVersion.current) return;
        toast.success('图组已创建');
        setSelectionMode(false);
      } else {
        await updateGalleryGroup(groupEditor.group.id, { name, coverImageId });
        if (view !== viewVersion.current) return;
        toast.success('图组已保存');
      }
      closeGroupEditor(true);
      await refreshGallery();
    } catch (error: unknown) {
      if (view === viewVersion.current) toast.error(error instanceof Error ? error.message : '保存图组失败');
    } finally {
      if (view === viewVersion.current) setSavingGroup(false);
    }
  };

  const dissolveGroup = async () => {
    if (!groupEditor || groupEditor.kind !== 'edit') return;
    const view = viewVersion.current;
    if (!confirm(`确定解散“${groupEditor.group.name}”？图片会保留在未分组作品中。`)) return;
    setSavingGroup(true);
    try {
      await dissolveGalleryGroup(groupEditor.group.id);
      if (view !== viewVersion.current) return;
      closeGroupEditor(true);
      await refreshGallery();
      if (view === viewVersion.current) toast.success('图组已解散');
    } catch (error: unknown) {
      if (view === viewVersion.current) toast.error(error instanceof Error ? error.message : '解散图组失败');
    } finally {
      if (view === viewVersion.current) setSavingGroup(false);
    }
  };

  const videoDialogRef = useDialogFocus<HTMLDivElement>(Boolean(videoPreview), () => setVideoPreview(null));
  const groupDialogRef = useDialogFocus<HTMLDivElement>(Boolean(groupEditor), () => closeGroupEditor());
  const expandedGroupDialogRef = useDialogFocus<HTMLDivElement>(
    Boolean(expandedGroup && !groupEditor && !lightbox),
    () => setExpandedGroup(null),
  );

  const datedItems = useMemo(() => {
    const sections: Array<{ key: string; label: string; items: GalleryImage[] }> = [];
    for (const item of items) {
      const key = localDateKey(item.createdAt);
      const last = sections[sections.length - 1];
      if (last?.key === key) last.items.push(item);
      else sections.push({ key, label: dateSectionLabel(key), items: [item] });
    }
    return sections;
  }, [items]);

  const visibleImages = useMemo(() => [...new Map([...items, ...groups.flatMap(group => group.images)].map(image => [image.id, image])).values()], [items, groups]);
  const selectableMedia: GalleryDownload[] = isVideo
    ? videos.map(video => ({ id: video.id, url: video.videoUrl, kind: 'video' }))
    : visibleImages.map(image => ({ id: image.id, url: image.imageUrl, kind: 'image' }));
  const selectedMedia = selectableMedia.filter(item => selectedIds.has(item.id));
  const allSelected = selectableMedia.length > 0 && selectedMedia.length === selectableMedia.length;
  const canCreateGroup = !isVideo && selectedMedia.length >= 2 && selectedMedia.length <= 50
    && items.filter(image => selectedIds.has(image.id) && image.isMine && !image.galleryGroupId).length === selectedMedia.length;

  const handoffSelectedImages = useCallback(async (target: 'gemini-studio' | 'video') => {
    if (!userId || !inRouter || handoffBusy) return;
    const selectedImages = visibleImages.filter(img => selectedIds.has(img.id)).slice(0, 14);
    if (!selectedImages.length) {
      toast.error('请先选择至少 1 张作品');
      return;
    }
    setHandoffBusy(true);
    try {
      const dataUrls = await Promise.all(selectedImages.map(img => toReferenceDataUrl(img.imageUrl)));
      const first = selectedImages[0];
      const videoMode = dataUrls.length === 1 ? 'image' : dataUrls.length === 2 ? 'first_last' : 'reference';
      handOffAsset(userId, target, {
        imageDataUrl: dataUrls[0],
        imageDataUrls: dataUrls,
        ...(target === 'video' ? { videoMode } : {}),
        prompt: first.prompt,
        model: first.model || undefined,
        width: first.width,
        height: first.height,
        sourceRef: { page: '/gallery', messageId: first.id },
      });
      navigation?.navigator.push(target === 'video' ? '/video' : '/gemini-studio', {
        assetSource: { prompt: first.prompt, width: first.width, height: first.height },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '作品准备失败，请重试');
    } finally {
      setHandoffBusy(false);
    }
  }, [handoffBusy, inRouter, navigation, selectedIds, userId, visibleImages]);

  const handoffVideoToStudio = useCallback((video: GalleryVideo, videoMode: 'edit' | 'extend') => {
    if (!userId || !inRouter) return;
    handOffAsset(userId, 'video', {
      imageDataUrl: '',
      videoUrl: video.videoUrl,
      videoMode,
      prompt: video.prompt,
      model: video.model || undefined,
      width: video.width,
      height: video.height,
      sourceRef: { page: '/gallery', messageId: video.id },
    });
    setVideoPreview(null);
    navigation?.navigator.push('/video', {
      assetSource: { prompt: video.prompt, width: video.width, height: video.height },
    });
  }, [inRouter, navigation, userId]);
  const handleDownload = async (media: GalleryDownload[]) => {
    if (downloadController.current && !downloadController.current.signal.aborted) return;
    const version = ++downloadVersion.current;
    const controller = new AbortController();
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; controller.abort(); }, 300_000);
    downloadController.current = controller;
    setDownloading(true);
    setDownloadProgress(`准备下载 ${media.length} 个作品…`);
    try {
      await downloadGalleryMedia(media, {
        signal: controller.signal,
        onProgress: (done, count) => {
          if (version === downloadVersion.current) setDownloadProgress(`正在下载 ${done}/${count}`);
        },
      });
      if (version === downloadVersion.current) toast.success(media.length > 1 ? '已开始下载选中作品 ZIP' : '已开始下载');
    } catch (error: unknown) {
      if (version === downloadVersion.current && (!controller.signal.aborted || timedOut)) toast.error(timedOut ? '下载超时，请重试' : error instanceof Error ? error.message : '下载失败，请重试');
    } finally {
      clearTimeout(deadline);
      if (version === downloadVersion.current) {
        downloadController.current = null;
        setDownloading(false);
        setDownloadProgress('');
      }
    }
  };
  const videoSections = useMemo(() => {
    const sections: Array<{ key: string; label: string; items: GalleryVideo[] }> = [];
    for (const item of videos) {
      const key = localDateKey(item.createdAt);
      const last = sections[sections.length - 1];
      if (last?.key === key) last.items.push(item);
      else sections.push({ key, label: dateSectionLabel(key), items: [item] });
    }
    return sections;
  }, [videos]);
  const hasContent = isVideo ? videos.length > 0 : groups.length > 0 || items.length > 0;
  const currentFolder = assetsOnly ? { ownerId: 'self', ownerName: '本人保留资产', imageCount: total, isMine: true } : activeFolder ? folders.find(folder => folder.ownerId === activeFolder.ownerId) || activeFolder : null;
  const folderImageCount = currentFolder ? total + groups.reduce((sum, group) => sum + group.imageCount, 0) : folderTotal;
  const dense = cols === 8;
  const gridClass = 'gallery-grid' + (dense ? ' is-dense' : '');

  const imageCard = (item: GalleryImage, index: number) => {
    const selected = selectedIds.has(item.id);
    return (
      <motion.div
        key={item.id}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: ENTER_DURATION_SECONDS, ease: EASE_OUT_STRONG, delay: Math.min(index * 0.02, 0.16) }}
        className={'gallery-card' + (selected ? ' is-selected' : '') + (selectionMode ? ' is-selecting' : '')}
        onClick={event => selectionMode ? toggleSelection(item.id, event) : openLightbox(item)}
        onKeyDown={event => {
          if (event.currentTarget !== event.target) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            if (selectionMode) toggleSelection(item.id); else openLightbox(item);
          }
        }}
        role="button"
        tabIndex={0}
        aria-pressed={selectionMode ? selected : undefined}
        aria-label={selectionMode ? `选择图片 ${item.prompt}` : `查看图片 ${item.prompt}`}
      >
        <img src={item.thumbnailUrl || item.imageUrl} alt={item.prompt} style={dense ? undefined : { aspectRatio: galleryCardAspectRatio(item.width, item.height) }} loading="lazy" />
        {!dense && !selectionMode && (
          <div className="gallery-card-overlay">
            <p>{item.prompt}</p>
            <span>{item.ownerName || '未知用户'}{item.isMine ? ' · 我的' : ''}</span>
          </div>
        )}
        {item.kept && !selectionMode && <span className="badge badge-on-media is-kept gallery-card-badge"><Check size={11} />已保存</span>}
        {selectionMode ? (
          <span className="gallery-card-check" aria-hidden="true"><Check size={13} /></span>
        ) : (
          <div className="gallery-card-actions">
            <button
              type="button"
              onClick={event => {
                event.stopPropagation();
                if (isInTray(item.imageUrl)) {
                  unpinFromTray(item.imageUrl);
                  toast('已移出跨工坊托盘');
                } else {
                  pinToTray({
                    kind: 'image',
                    url: item.imageUrl,
                    thumbnailUrl: item.thumbnailUrl || item.imageUrl,
                    prompt: item.prompt,
                    sourceStudio: '画廊',
                    width: item.width,
                    height: item.height,
                  });
                  toast.success('已收入右侧跨工坊中转托盘');
                }
              }}
              className={'gallery-card-action' + (isInTray(item.imageUrl) ? ' is-active' : '')}
              aria-label={isInTray(item.imageUrl) ? '移出托盘' : '收入跨工坊托盘'}
              title={isInTray(item.imageUrl) ? '移出托盘' : '收入右侧跨工坊托盘'}
            >
              <Pin size={14} />
            </button>
            <button type="button" onClick={event => { event.stopPropagation(); void handleDownload([{ id: item.id, url: item.imageUrl, kind: 'image' }]); }} disabled={downloading} className="gallery-card-action" aria-label={`下载图片 ${item.prompt}`} title="下载原图">
              <Download size={14} />
            </button>
            <button type="button" onClick={event => handleFav(item.id, event)} className={'gallery-card-action' + (item.isFavorite ? ' is-active' : '')} aria-label={item.isFavorite ? '取消收藏' : '收藏'} title={item.isFavorite ? '取消收藏' : '收藏'}>
              <Heart size={14} className={item.isFavorite ? 'fill-current' : ''} />
            </button>
          </div>
        )}
      </motion.div>
    );
  };

  return (
    <div className="page gallery-page">
      <PageToolbar>
        <span className="toolbar-note">{assetsOnly ? '本人保留资产' : '公共近 7 天'} {folderImageCount} {isVideo ? '个视频' : '张图片'}{currentFolder ? ' · ' + currentFolder.ownerName : personal ? ' · 个人画廊' : ' · ' + folders.length + ' 个用户'}</span>
      </PageToolbar>
      <div className="gallery-intro">
        <span className="gallery-intro-icon" aria-hidden="true"><Info size={15} /></span>
        <p>{isVideo ? '视频仅本人可见，展示近 7 天已完成作品。' : '公共画廊仅展示近 7 天作品。已保存的图片可在「本人保留」中查看，不受 7 天限制。'}</p>
      </div>
      {personal && !assetsOnly && <p className="gallery-privacy-note">这里仅展示你的近 7 天作品。个人版新作品默认不进入团队公开画廊；带访问凭据的图片链接仍可供持有链接者查看，请谨慎分享。</p>}

      {currentFolder && (
        <nav className="gallery-folder-breadcrumb" aria-label="画廊位置">
          <button type="button" className="btn-quiet btn-sm" onClick={() => { setActiveFolder(null); setAssetsOnly(false); }}><ArrowLeft size={15} />{personal ? '我的文件夹' : '全部用户'}</button>
          <ChevronRight size={14} aria-hidden="true" />
          <FolderOpen size={17} aria-hidden="true" />
          <h1 title={currentFolder.ownerName}>{currentFolder.ownerName}</h1>
          {currentFolder.isMine && <span className="badge">我</span>}
        </nav>
      )}
      <div className="gallery-controls">
        <div className="gallery-filters">
          <div className="segmented segmented-sm" role="group" aria-label="作品类型">
            <button type="button" aria-pressed={!isVideo} onClick={() => { setMediaType('image'); setAssetsOnly(false); setActiveFolder(null); setProvider(''); setModel(''); }}><Images size={15} />图片</button>
            <button type="button" aria-pressed={isVideo} onClick={() => { setMediaType('video'); setAssetsOnly(false); setFavOnly(false); setActiveFolder(null); setProvider(''); setModel(''); }}><Film size={15} />视频</button>
          </div>
          <div className="gallery-search">
            <Search size={16} aria-hidden="true" />
            <input className="input-field" placeholder="搜索作品提示词…" aria-label="搜索提示词" value={searchInput} onChange={event => setSearchInput(event.target.value)} />
            {searchInput && <button type="button" className="gallery-search-clear" aria-label="清除搜索" onClick={() => { setSearchInput(''); setSearch(''); }}><X size={15} /></button>}
          </div>
          <button type="button" className="gallery-filter-toggle" aria-expanded={filtersOpen} aria-controls={filtersId} onClick={() => setFiltersOpen(value => !value)}>
            <SlidersHorizontal size={15} aria-hidden="true" /><span>筛选</span>{advancedFilterCount > 0 && <span className="gallery-filter-count" aria-label={advancedFilterCount + ' 项高级筛选'}>{advancedFilterCount}</span>}<ChevronDown size={14} className="gallery-filter-chevron" aria-hidden="true" />
          </button>
          {currentFolder && <div className="segmented segmented-sm gallery-density" role="group" aria-label="网格密度">
            <button type="button" onClick={() => setCols(4)} aria-pressed={cols === 4} aria-label="四列并排" title="宽松"><LayoutGrid size={15} /></button>
            <button type="button" onClick={() => setCols(8)} aria-pressed={cols === 8} aria-label="八列并排" title="紧凑"><Grid3X3 size={15} /></button>
          </div>}
        </div>
        <div className="gallery-scope-row">
          <div className="gallery-filter-chips">
            {!isVideo && <button type="button" className="chip" aria-pressed={assetsOnly} onClick={() => { setAssetsOnly(value => !value); setActiveFolder(null); }}><BookOpen size={13} aria-hidden="true" />本人保留</button>}
            {!personal && !isVideo && <button type="button" className="chip" aria-pressed={mineOnly} onClick={() => setMineOnly(value => !value)}>仅看我的</button>}
            {!isVideo && <button type="button" className="chip" aria-pressed={favOnly} onClick={() => setFavOnly(value => !value)}><Heart size={13} aria-hidden="true" className={favOnly ? 'fill-current' : ''} />仅看收藏</button>}
            {currentFolder && <button type="button" className="chip" aria-pressed={selectionMode} onClick={() => { setSelectionMode(value => !value); setSelectedIds(new Set()); }}><Check size={13} />{selectionMode ? '结束选择' : '选择作品'}</button>}
          </div>
          {filterCount > 0 && <div className="gallery-applied-filters"><span role="status" aria-live="polite">已应用 {filterCount} 项筛选</span><button type="button" className="gallery-reset" onClick={resetFilters}><RotateCcw size={13} aria-hidden="true" />清除筛选</button></div>}
        </div>
        <div className="gallery-advanced" id={filtersId} hidden={!filtersOpen} aria-label="资产组合筛选">
          <label className="field">
            <span className="field-label">渠道</span>
            <select
              className="input-field"
              aria-label="渠道筛选"
              value={provider}
              onChange={event => handleProviderChange(event.target.value)}
            >
              <option value="">全部渠道</option>
              {provider && !providerOptions.some(item => item.provider === provider) && (
                <option value={provider}>{provider}</option>
              )}
              {providerOptions.map(item => (
                <option key={item.provider} value={item.provider}>
                  {item.providerLabel} ({item.count})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">对应模型</span>
            <select
              className="input-field"
              aria-label="模型筛选"
              value={model}
              onChange={event => setModel(event.target.value)}
            >
              <option value="">{provider ? '该渠道全部模型' : '全部模型'}</option>
              {model && !availableModels.some(item => item.model === model) && (
                <option value={model}>{model}</option>
              )}
              {availableModels.map(item => (
                <option key={item.model} value={item.model}>
                  {item.model} ({item.count})
                </option>
              ))}
            </select>
          </label>
          <label className="field"><span className="field-label">标签</span><input className="input-field" aria-label="标签筛选" value={tag} onChange={event => setTag(event.target.value)} maxLength={100} placeholder="输入标签" /></label>
          <label className="field"><span className="field-label">开始日期</span><input type="date" className="input-field" aria-label="开始日期" value={dateFrom} max={dateTo || undefined} onChange={event => setDateFrom(event.target.value)} /></label>
          <label className="field"><span className="field-label">结束日期</span><input type="date" className="input-field" aria-label="结束日期" value={dateTo} min={dateFrom || undefined} onChange={event => setDateTo(event.target.value)} /></label>
          {!isVideo && <label className="field"><span className="field-label">资产状态</span><select className="input-field" aria-label="资产状态" value={lifecycle} onChange={event => setLifecycle(event.target.value as typeof lifecycle)}><option value="">全部可见状态</option><option value="active">有效</option><option value="discarded">已丢弃</option></select></label>}
        </div>
      </div>
      {downloading && <div className="gallery-download-status" role="status"><LoaderCircle size={14} className="animate-spin" /><span>{downloadProgress}</span><button type="button" className="btn-quiet btn-sm" onClick={() => downloadController.current?.abort()}>取消下载</button></div>}
      {!currentFolder && (
        <section aria-label="用户文件夹">
          <div className="section-heading"><h1 className="page-section-title">{personal ? '我的文件夹' : '用户文件夹'}</h1><span className="badge tabular">{folders.length}</span>{!personal && <span className="ml-auto text-xs text-[var(--fg-subtle)]">按用户名排列</span>}</div>
          {foldersError ? <div className="empty-state py-12"><p role="alert" className="field-error">{foldersError}</p><button type="button" className="btn-ghost" onClick={() => void loadFolders()}>重试加载文件夹</button></div>
            : foldersLoading ? <div className="gallery-folder-grid" role="status" aria-label="正在加载用户文件夹">{Array.from({ length: 6 }, (_, index) => <div key={index} className="skeleton h-24 rounded-[var(--radius-lg)]" />)}</div>
              : folders.length ? <div className="gallery-folder-grid">{folders.map(folder => (
                <button key={folder.ownerId ?? 'unassigned'} type="button" className="gallery-owner-folder" onClick={() => setActiveFolder(folder)} aria-label={'打开用户文件夹 ' + folder.ownerName}>
                  <span className="gallery-folder-icon"><Folder size={28} strokeWidth={1.5} /></span>
                  <span className="gallery-folder-info"><strong title={folder.ownerName}>{folder.ownerName}</strong><span className="tabular">{folder.imageCount} {isVideo ? '个视频' : '张图片'}</span></span>
                  {folder.isMine && <span className="badge">我</span>}<ChevronRight size={16} className="gallery-folder-chevron" aria-hidden="true" />
                </button>
              ))}</div>
                : <div className="empty-state gallery-empty-panel py-16"><span className="empty-state-icon"><Folder size={24} /></span><h2 className="empty-state-title">暂无用户作品</h2><p className="empty-state-text">{filterCount ? '试试减少筛选条件，查看其他作品。' : '近 7 天还没有可查看的作品。'}</p>{filterCount > 0 && <button type="button" className="btn-ghost btn-sm" onClick={resetFilters}>清除筛选并重试</button>}</div>}
        </section>
      )}

      {currentFolder && <>
      {imagesError && <div className="mb-4 flex flex-wrap items-center gap-3"><p role="alert" className="field-error">{imagesError}</p><button type="button" className="btn-ghost btn-sm" onClick={() => void load(!hasContent, cursor)}>重试加载图片</button></div>}
      {groupsError && <div className="mb-4 flex flex-wrap items-center gap-3"><p role="alert" className="field-error">{groupsError}</p><button type="button" className="btn-ghost btn-sm" onClick={() => void loadGroups()}>重试加载图组</button></div>}
      {selectionMode && (
        <div className="selection-bar" role="status">
          <span>已选择 <strong className="tabular">{selectedMedia.length}</strong> 个作品<span className="ml-2 text-xs text-[var(--fg-muted)]">多选打包 ZIP · 每次最多 50 个 / 200 MB</span></span>
          <div className="gallery-selection-actions">
            <button type="button" className="btn-ghost btn-sm" disabled={!selectableMedia.length} onClick={() => setSelectedIds(allSelected ? new Set() : new Set(selectableMedia.map(item => item.id)))}>{allSelected ? '取消全选' : '全选已加载作品'}</button>
            {!isVideo && inRouter && canUseWorkspace && (
              <>
                <button type="button" className="btn-ghost btn-sm" disabled={!selectedMedia.length || selectedMedia.length > 14 || handoffBusy} onClick={() => void handoffSelectedImages('gemini-studio')} title="最多选 14 张图片送入 Gemini 创意工坊多图融合"><Gem size={14} />送 Gemini{selectedMedia.length > 1 ? ' 融合' : ''}</button>
                <button type="button" className="btn-ghost btn-sm" disabled={!selectedMedia.length || selectedMedia.length > 14 || handoffBusy} onClick={() => void handoffSelectedImages('video')} title="2 张自动组首尾帧，3–14 张自动进多图参考视频"><Film size={14} />{selectedMedia.length === 2 ? '首尾帧生视频' : selectedMedia.length > 2 ? '多图参考视频' : '转视频'}</button>
              </>
            )}
            {!isVideo && !assetsOnly && currentFolder.isMine && <button type="button" onClick={openCreateGroup} disabled={!canCreateGroup} className="btn-ghost btn-sm" title="选择 2 至 50 张本人未分组图片"><FolderPlus size={14} />创建图组</button>}
            <button type="button" className="btn-primary btn-sm" disabled={!selectedMedia.length || downloading} onClick={() => void handleDownload(selectedMedia)}><Download size={14} />{downloading ? '下载中…' : `下载选中（${selectedMedia.length}）`}</button>
          </div>
        </div>
      )}

      {!hasContent && !loading && !groupsLoading && !imagesError && !groupsError ? (
        <div className="empty-state gallery-empty-panel py-20">
          <span className="empty-state-icon"><Images size={20} /></span>
          <p className="empty-state-title">暂无作品</p>
          <p className="empty-state-text">{isVideo ? '当前筛选条件下还没有已完成的视频' : '当前筛选条件下还没有公开或收藏的作品'}</p>
          {filterCount > 0 && <button type="button" className="btn-ghost btn-sm" onClick={resetFilters}>清除筛选并重试</button>}
        </div>
      ) : (
        <div className="grid gap-8">
          {groups.length > 0 && (
            <section>
              <div className="section-heading"><FolderPlus size={15} className="text-[var(--fg-subtle)]" /><h2 className="page-section-title">图组</h2><span className="badge tabular">{groups.length}</span></div>
              <div className="gallery-group-grid">
                {groups.map((group, index) => (
                  <motion.div
                    key={group.id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: ENTER_DURATION_SECONDS, ease: EASE_OUT_STRONG, delay: Math.min(index * 0.03, 0.21) }}
                    className="gallery-group"
                    onClick={() => setExpandedGroup(group)}
                    onKeyDown={event => {
                      if (event.currentTarget !== event.target) return;
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setExpandedGroup(group);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                    aria-label={`展开图组 ${group.name}`}
                  >
                    <div className="gallery-group-cover">
                      <img src={group.cover.thumbnailUrl || group.cover.imageUrl} alt={group.name} loading="lazy" />
                      <span className="badge badge-on-media gallery-card-badge"><Images size={11} />{group.imageCount} 张</span>
                    </div>
                    <div className="gallery-group-meta">
                      <div className="min-w-0">
                        <p className="gallery-group-name" title={group.name}>{group.name}</p>
                        <p className="gallery-group-sub">{group.isMine ? '我的图组' : '团队图组'}</p>
                      </div>
                      {group.isMine && <button type="button" onClick={event => openGroupEditor(group, event)} className="icon-btn icon-btn-sm" aria-label={`编辑图组 ${group.name}`} title="编辑图组"><Pencil size={14} /></button>}
                    </div>
                  </motion.div>
                ))}
              </div>
            </section>
          )}

          <section className="grid gap-8">
            {isVideo && videoSections.map(section => (
              <div key={section.key}>
                <div className="section-heading"><h2 className="page-section-title">{section.label}</h2><span className="badge tabular">{section.items.length} 个视频</span></div>
                <div className={gridClass}>
                  {section.items.map(video => (
                    <GalleryVideoTile
                      key={video.id}
                      video={video}
                      selected={selectedIds.has(video.id)}
                      selectionMode={selectionMode}
                      downloading={downloading}
                      onToggle={toggleSelection}
                      onPreview={setVideoPreview}
                      onDownload={media => { void handleDownload(media); }}
                    />
                  ))}
                </div>
              </div>
            ))}
            {!isVideo && datedItems.map(section => (
              <div key={section.key}>
                <div className="section-heading">
                  <h2 className="page-section-title">{groups.length > 0 && section === datedItems[0] ? '未分组作品 · ' : ''}{section.label}</h2>
                  <span className="badge tabular">{section.items.length} 张</span>
                </div>
                <div className={gridClass}>
                  {section.items.map(imageCard)}
                </div>
              </div>
            ))}
            {(loading || groupsLoading) && (
              <div className="gallery-grid is-dense">
                {Array.from({ length: 8 }).map((_, index) => <div key={index} className="skeleton aspect-square rounded-[var(--radius-lg)]" />)}
              </div>
            )}
          </section>
        </div>
      )}

      {cursor !== null && (
        <div className="mt-8 flex justify-center"><button type="button" onClick={() => void load(false, cursor)} disabled={loading} className="btn-ghost px-8">{loading ? '加载中…' : '加载更多'}</button></div>
      )}

      </>}

      <AnimatePresence>
        {groupEditor && (
          <OverlayPortal>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: DIALOG_DURATION_SECONDS, ease: EASE_OUT_STRONG }} className="dialog-overlay is-sheet" onClick={() => closeGroupEditor()}>
              <motion.div ref={groupDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={groupEditor.kind === 'create' ? '创建图组' : '编辑图组'} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.97 }} transition={{ duration: DIALOG_DURATION_SECONDS, ease: EASE_OUT_STRONG }} className="dialog w-full max-w-2xl" onClick={event => event.stopPropagation()}>
                <div className="dialog-header"><h3 className="dialog-title">{groupEditor.kind === 'create' ? '创建图组' : '编辑图组'}</h3><button type="button" onClick={() => closeGroupEditor()} className="icon-btn" aria-label="关闭"><X size={18} /></button></div>
                <div className="dialog-body grid gap-5 p-5">
                  <label className="field"><span className="field-label">图组名称</span><input value={groupName} onChange={event => setGroupName(event.target.value)} className="input-field" maxLength={80} autoFocus /></label>
                  <div className="field">
                    <span className="field-label">选择展示封面</span>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">{groupImages(groupEditor).map(image => <button key={image.id} type="button" onClick={() => setCoverImageId(image.id)} aria-pressed={coverImageId === image.id} className={'cover-option' + (coverImageId === image.id ? ' is-active' : '')}><img src={image.thumbnailUrl || image.imageUrl} alt={image.prompt} />{coverImageId === image.id && <span className="cover-option-check"><Check size={12} /></span>}</button>)}</div>
                  </div>
                </div>
                <div className="dialog-footer justify-between">
                  {groupEditor.kind === 'edit' ? <button type="button" onClick={() => void dissolveGroup()} disabled={savingGroup} className="btn-danger btn-sm"><Trash2 size={14} />解散图组</button> : <span />}
                  <button type="button" onClick={() => void saveGroup()} disabled={savingGroup} className="btn-primary">{savingGroup ? '保存中…' : '保存'}</button>
                </div>
              </motion.div>
            </motion.div>
          </OverlayPortal>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {expandedGroup && (
          <OverlayPortal>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: DIALOG_DURATION_SECONDS, ease: EASE_OUT_STRONG }} className="dialog-overlay" onClick={() => setExpandedGroup(null)}>
              <motion.div ref={expandedGroupDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`图组 ${expandedGroup.name}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} transition={{ duration: DIALOG_DURATION_SECONDS, ease: EASE_OUT_STRONG }} className="dialog w-full max-w-6xl" onClick={event => event.stopPropagation()}>
                <div className="dialog-header"><div className="min-w-0"><h3 className="dialog-title truncate">{expandedGroup.name}</h3><p className="dialog-subtitle">{expandedGroup.imageCount} 张图片</p></div><button type="button" className="btn-primary btn-sm" disabled={downloading} onClick={() => void handleDownload(expandedGroup.images.map(image => ({ id: image.id, url: image.imageUrl, kind: 'image' })))}><Download size={14} />下载图组</button><button type="button" onClick={() => setExpandedGroup(null)} className="icon-btn" aria-label="关闭"><X size={18} /></button></div>
                <div className="dialog-body p-5">
                  <div className="gallery-grid">{expandedGroup.images.map(imageCard)}</div>
                </div>
              </motion.div>
            </motion.div>
          </OverlayPortal>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {videoPreview && <OverlayPortal>
          <motion.div className="dialog-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setVideoPreview(null)}>
            <div ref={videoDialogRef} role="dialog" aria-modal="true" aria-label="视频预览" tabIndex={-1} className="dialog w-full max-w-5xl" onClick={event => event.stopPropagation()}>
              <div className="dialog-header"><h3 className="dialog-title">视频预览</h3><button type="button" className="icon-btn" aria-label="关闭视频预览" onClick={() => setVideoPreview(null)}><X size={18} /></button></div>
              <div className="dialog-body p-5"><video className="gallery-video-player" src={videoPreview.videoUrl} controls autoPlay playsInline /><p className="mt-4 text-sm">{videoPreview.prompt}</p><p className="mt-2 text-xs text-[var(--fg-muted)]">{videoPreview.ownerName} · {providerLabelMap.get(videoPreview.provider) || videoPreview.provider}{videoPreview.model ? ` / ${videoPreview.model}` : ''} · {videoPreview.width} × {videoPreview.height} · {new Date(videoPreview.createdAt).toLocaleString()}</p></div>
              <div className="dialog-footer flex-wrap gap-2">
                {inRouter && canUseWorkspace && (
                  <>
                    <button type="button" className="btn-ghost" onClick={() => handoffVideoToStudio(videoPreview, 'extend')}><Film size={15} />去视频工坊续写</button>
                    <button type="button" className="btn-ghost" onClick={() => handoffVideoToStudio(videoPreview, 'edit')}><Sparkles size={15} />去视频工坊编辑</button>
                  </>
                )}
                <button type="button" className="btn-primary" disabled={downloading} onClick={() => void handleDownload([{ id: videoPreview.id, url: videoPreview.videoUrl, kind: 'video' }])}><Download size={15} />{downloading ? '下载中…' : '下载视频'}</button>
              </div>
            </div>
          </motion.div>
        </OverlayPortal>}
      </AnimatePresence>
      <ImageLightbox
        src={lightbox?.imageUrl}
        alt={lightbox?.prompt}
        title={lightbox?.prompt}
        width={lightbox?.width}
        height={lightbox?.height}
        actions={lightbox && <button type="button" className="lightbox-btn" aria-label="下载图片" title="下载成品" disabled={downloading} onClick={() => void handleDownload([{ id: lightbox.id, url: lightbox.imageUrl, kind: 'image' }])}><Download size={17} /></button>}
        onClose={() => { setLightbox(null); setStudyOpen(false); setReferencePreview(''); }}
      >
        {lightbox && (
          <div className="image-details">
            <section>
              <h3 className="section-title">提示词</h3>
              <p className="image-details-prompt">{lightbox.prompt}</p>
            </section>
            <section className="study-panel">
              <button type="button" className="btn-ghost study-toggle" aria-expanded={studyOpen} onClick={() => studyOpen ? setStudyOpen(false) : void loadStudy()}>
                <span><BookOpen size={15} />参考与提示词</span><ChevronRight size={15} />
              </button>
              {studyOpen && (studyLoading ? <p className="study-note">正在读取学习资料…</p> : studyError ? <p className="study-note">{studyError}</p> : study && (
                <>
                  <div className="study-prompt"><p className="image-details-prompt">{study.prompt}</p><button type="button" className="icon-btn" aria-label="复制提示词" onClick={() => void copyStudyPrompt()}><Copy size={15} /></button></div>
                  {study.negPrompt && <p className="study-note">负向词：{study.negPrompt}</p>}
                  {study.referenceUrl ? <button type="button" className="study-reference" aria-label="查看参考图" onClick={() => setReferencePreview(study.referenceUrl)}><img src={study.referenceUrl} alt="参考图" /></button> : <p className="study-note">{study.mode === 'img2img' ? '参考图未保留' : '纯文字生成'}</p>}
                  <p className="study-note">{study.provider}{study.model ? ` · ${study.model}` : ''} · {study.width} × {study.height}{study.quality ? ` · ${study.quality}` : ''}</p>
                  {!study.retained && <p className="study-note">这是较早的生成记录，只保留了当时的提示词。</p>}
                </>
              ))}
            </section>
            {lightbox.isMine && <AssetActions imageUrl={lightbox.imageUrl} prompt={lightbox.prompt} width={lightbox.width} height={lightbox.height} sourceRef={{ page: '/gallery', messageId: lightbox.id }} />}
            <dl className="account-facts">
              <div><dt>保留状态</dt><dd>{lightbox.kept ? '本人已保存' : lightbox.lifecycle === 'discarded' ? '已丢弃' : lightbox.lifecycle === 'active' ? '有效' : '状态待确认'}</dd></div>
              <div><dt>作者</dt><dd>{lightbox.ownerName || '未知用户'}{lightbox.isMine ? '（我）' : ''}</dd></div>
              {(lightbox.provider || lightbox.model) && (
                <div><dt>渠道 / 模型</dt><dd>{providerLabelMap.get(lightbox.provider) || lightbox.provider}{lightbox.model ? ` · ${lightbox.model}` : ''}</dd></div>
              )}
              <div><dt>尺寸</dt><dd className="tabular">{lightbox.width} × {lightbox.height}</dd></div>
              <div><dt>创建时间</dt><dd>{new Date(lightbox.createdAt).toLocaleString()}</dd></div>
              {lightbox.kept && <div><dt>作者已保存</dt><dd>{lightbox.keptAt ? new Date(lightbox.keptAt).toLocaleString() : '是'}</dd></div>}
            </dl>
            {lightbox.masterAvailable && <MasterDownload id={lightbox.id} />}
            <div className="image-details-actions">
              <button type="button" onClick={event => handleFav(lightbox.id, event)} className={lightbox.isFavorite ? 'btn-ghost text-[var(--status-favorite)]' : 'btn-ghost'} aria-pressed={lightbox.isFavorite}>
                <Heart size={15} className={lightbox.isFavorite ? 'fill-current' : ''} />{lightbox.isFavorite ? '已收藏' : '收藏'}
              </button>
              <button type="button" className="btn-primary" aria-label="下载" disabled={downloading} onClick={() => void handleDownload([{ id: lightbox.id, url: lightbox.imageUrl, kind: 'image' }])}><Download size={15} />{downloading ? '下载中…' : lightbox.masterAvailable ? '下载成品' : '下载原图'}</button>
            </div>
          </div>
        )}
      </ImageLightbox>
      <ImageLightbox src={referencePreview} alt="参考图" label="参考图" onClose={() => setReferencePreview('')} />
    </div>
  );
}
