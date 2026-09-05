import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Search, Heart, X, Download, Grid3X3, LayoutGrid, Check,
  FolderPlus, Pencil, Images, Trash2,
} from 'lucide-react';
import {
  createGalleryGroup,
  dissolveGalleryGroup,
  GalleryGroup,
  GalleryImage,
  getGallery,
  getGalleryGroups,
  toggleFavorite,
  updateGalleryGroup,
} from '../api';
import toast from 'react-hot-toast';
import { OverlayPortal } from '../components/common/OverlayPortal';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { usePreviewImageZoom } from '../hooks/usePreviewImageZoom';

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

export function GalleryPage() {
  const [items, setItems] = useState<GalleryImage[]>([]);
  const [groups, setGroups] = useState<GalleryGroup[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [mineOnly, setMineOnly] = useState(false);
  const [favOnly, setFavOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lightbox, setLightbox] = useState<GalleryImage | null>(null);
  const [expandedGroup, setExpandedGroup] = useState<GalleryGroup | null>(null);
  const [groupEditor, setGroupEditor] = useState<GroupEditor | null>(null);
  const [groupName, setGroupName] = useState('');
  const [coverImageId, setCoverImageId] = useState('');
  const [savingGroup, setSavingGroup] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [cols, setCols] = useState<4 | 8>(4);
  const requestVersion = useRef(0);
  const groupRequestVersion = useRef(0);
  const galleryGridClass = cols === 8
    ? 'grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8'
    : 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const galleryQuery = {
    search: search || undefined,
    favorite: favOnly || undefined,
    mine: mineOnly || undefined,
  };

  const loadGroups = useCallback(async () => {
    const requestId = ++groupRequestVersion.current;
    try {
      const data = await getGalleryGroups(galleryQuery);
      if (requestId === groupRequestVersion.current) setGroups(data);
    } catch (error: unknown) {
      if (requestId === groupRequestVersion.current) {
        toast.error(error instanceof Error ? error.message : '加载图组失败');
      }
    }
  }, [mineOnly, search, favOnly]);

  const load = useCallback(async (reset = false) => {
    const requestId = ++requestVersion.current;
    setLoading(true);
    try {
      const data = await getGallery({
        limit: 20,
        ...galleryQuery,
        cursor: reset ? undefined : (cursor ?? undefined),
      });
      if (requestId !== requestVersion.current) return;
      setItems(previous => reset ? data.items : [...previous, ...data.items]);
      setTotal(data.total);
      setCursor(data.nextCursor);
    } catch (error: unknown) {
      if (requestId === requestVersion.current) {
        toast.error(error instanceof Error ? error.message : '加载画廊失败');
      }
    } finally {
      if (requestId === requestVersion.current) setLoading(false);
    }
  }, [cursor, mineOnly, search, favOnly]);

  const refreshGallery = useCallback(async () => {
    setCursor(null);
    setSelectedIds(new Set());
    await Promise.all([load(true), loadGroups()]);
  }, [load, loadGroups]);

  useEffect(() => {
    void refreshGallery();
  }, [search, mineOnly, favOnly]);

  useEffect(() => () => {
    requestVersion.current += 1;
    groupRequestVersion.current += 1;
  }, []);

  const patchFavorite = (imageId: string, isFavorite: boolean) => {
    setItems(current => current
      .map(image => image.id === imageId ? { ...image, isFavorite } : image)
      .filter(image => !favOnly || image.isFavorite));
    setGroups(current => current
      .map(group => ({
        ...group,
        cover: group.cover.id === imageId ? { ...group.cover, isFavorite } : group.cover,
        images: group.images
          .map(image => image.id === imageId ? { ...image, isFavorite } : image)
          .filter(image => !favOnly || image.isFavorite),
      }))
      .filter(group => group.images.length > 0));
    if (lightbox?.id === imageId) setLightbox(current => current ? { ...current, isFavorite } : null);
  };

  const handleFav = async (id: string, event?: React.MouseEvent) => {
    event?.stopPropagation();
    try {
      const { isFavorite } = await toggleFavorite(id);
      patchFavorite(id, isFavorite);
      if (favOnly && !isFavorite) void refreshGallery();
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '收藏操作失败');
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
    const selectedImages = items.filter(image => selectedIds.has(image.id));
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
        toast.success('图组已创建');
        setSelectionMode(false);
      } else {
        await updateGalleryGroup(groupEditor.group.id, { name, coverImageId });
        toast.success('图组已保存');
      }
      closeGroupEditor(true);
      await refreshGallery();
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '保存图组失败');
    } finally {
      setSavingGroup(false);
    }
  };

  const dissolveGroup = async () => {
    if (!groupEditor || groupEditor.kind !== 'edit') return;
    if (!confirm(`确定解散“${groupEditor.group.name}”？图片会保留在未分组作品中。`)) return;
    setSavingGroup(true);
    try {
      await dissolveGalleryGroup(groupEditor.group.id);
      closeGroupEditor(true);
      await refreshGallery();
      toast.success('图组已解散');
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '解散图组失败');
    } finally {
      setSavingGroup(false);
    }
  };

  const groupDialogRef = useDialogFocus<HTMLDivElement>(Boolean(groupEditor), () => closeGroupEditor());
  const expandedGroupDialogRef = useDialogFocus<HTMLDivElement>(
    Boolean(expandedGroup && !groupEditor && !lightbox),
    () => setExpandedGroup(null),
  );
  const lightboxDialogRef = useDialogFocus<HTMLDivElement>(
    Boolean(lightbox && !groupEditor),
    () => setLightbox(null),
  );
  const {
    viewportRef: lightboxZoomRef,
    scale: lightboxScale,
    position: lightboxPosition,
    dragging: lightboxDragging,
    resetZoom: resetLightboxZoom,
    viewportHandlers: lightboxPanHandlers,
  } = usePreviewImageZoom(Boolean(lightbox));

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

  const hasContent = groups.length > 0 || items.length > 0;

  return (
    <div className="product-surface gallery-surface min-h-screen p-4 sm:p-6 lg:p-8">
      <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="mb-2 text-3xl font-bold neon-text">共享画廊</h2>
          <p className="text-sm" style={{ color: 'var(--theme-primary-soft)' }}>近 7 天 {total} 张作品 · {groups.length} 个图组</p>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-surface-border bg-surface-card p-1">
          <button type="button" onClick={() => setCols(4)} aria-label="四列并排" title="四列并排" className={`p-1.5 ${cols === 4 ? 'text-white' : ''}`} style={cols === 4 ? { background: 'var(--theme-primary)' } : { color: 'var(--theme-text-muted)' }}><LayoutGrid size={15} /></button>
          <button type="button" onClick={() => setCols(8)} aria-label="八列并排" title="八列并排" className={`p-1.5 ${cols === 8 ? 'text-white' : ''}`} style={cols === 8 ? { background: 'var(--theme-primary)' } : { color: 'var(--theme-text-muted)' }}><Grid3X3 size={15} /></button>
        </div>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="relative min-w-60 flex-1 max-w-sm">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-primary-soft)' }} />
          <input className="input-field py-2.5 pl-9 text-sm" placeholder="搜索提示词..." value={searchInput} onChange={event => setSearchInput(event.target.value)} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setMineOnly(value => !value)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${mineOnly ? 'text-white' : 'border border-surface-border bg-surface-card hover:border-primary'}`}
            style={mineOnly ? { background: 'var(--theme-primary)' } : { color: 'var(--theme-text-muted)' }}
          >仅看我的</button>
          <button
            type="button"
            onClick={() => setFavOnly(value => !value)}
            className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${favOnly ? 'border-pink-500/60 bg-pink-600/20' : 'border-surface-border bg-surface-card'}`}
            style={{ color: favOnly ? 'var(--status-favorite)' : 'var(--theme-text-muted)' }}
          >
            <Heart size={13} className={favOnly ? 'fill-current' : ''} />仅看收藏
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectionMode(value => !value);
              setSelectedIds(new Set());
            }}
            className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${selectionMode ? 'text-white' : 'border-surface-border bg-surface-card'}`}
            style={selectionMode ? { background: 'var(--theme-primary)', borderColor: 'var(--theme-primary)' } : { color: 'var(--theme-text-muted)' }}
          >
            <Check size={13} />{selectionMode ? '结束选择' : '选择图片'}
          </button>
        </div>
      </div>

      {selectionMode && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border border-surface-border bg-surface-card px-4 py-3">
          <span className="text-sm" style={{ color: 'var(--theme-text-soft)' }}>已选择 {selectedIds.size} 张图片</span>
          <button type="button" onClick={openCreateGroup} disabled={selectedIds.size < 2} className="btn-primary flex items-center gap-1.5 px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-50">
            <FolderPlus size={14} />创建图组
          </button>
        </div>
      )}

      {!hasContent && !loading ? (
        <div className="flex flex-col items-center justify-center py-32 text-center">
          <Images size={64} className="mb-4" style={{ color: 'var(--theme-text-subtle)' }} />
          <p className="text-lg" style={{ color: 'var(--theme-primary-soft)' }}>暂无作品</p>
        </div>
      ) : (
        <div className="space-y-8">
          {groups.length > 0 && (
            <section>
              <div className="mb-3 flex items-center gap-2"><FolderPlus size={16} style={{ color: 'var(--theme-primary-soft)' }} /><h3 className="text-sm font-semibold" style={{ color: 'var(--theme-text-soft)' }}>图组</h3></div>
              <div className={galleryGridClass}>
                {groups.map((group, index) => (
                  <motion.div
                    key={group.id}
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: index * 0.03 }}
                    className="card group relative cursor-pointer overflow-hidden"
                    onClick={() => setExpandedGroup(group)}
                    onKeyDown={event => {
                      if (event.currentTarget !== event.target) return;
                      if (event.key === 'Enter' || event.key === ' ') setExpandedGroup(group);
                    }}
                    role="button"
                    tabIndex={0}
                    aria-label={`展开图组 ${group.name}`}
                  >
                    <div className="relative overflow-hidden">
                      <img src={group.cover.thumbnailUrl || group.cover.imageUrl} alt={group.name} className="w-full object-cover transition-transform duration-500 group-hover:scale-105" style={{ aspectRatio: `${group.cover.width}/${group.cover.height}` }} loading="lazy" />
                      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-black/60 px-3 py-2.5">
                        <div className="min-w-0"><p className="truncate text-sm font-semibold text-white">{group.name}</p><p className="mt-0.5 text-xs text-white/70">{group.imageCount} 张图片{group.isMine ? ' · 我的图组' : ''}</p></div>
                        {group.isMine && <button type="button" onClick={event => openGroupEditor(group, event)} className="rounded-md bg-black/35 p-1.5 text-white hover:bg-white/20" aria-label={`编辑图组 ${group.name}`} title="编辑图组"><Pencil size={14} /></button>}
                      </div>
                    </div>
                  </motion.div>
                ))}
              </div>
            </section>
          )}

          <section>
            {groups.length > 0 && <div className="mb-3 flex items-center gap-2"><Images size={16} style={{ color: 'var(--theme-primary-soft)' }} /><h3 className="text-sm font-semibold" style={{ color: 'var(--theme-text-soft)' }}>未分组作品</h3></div>}
            <div className="space-y-8">
              {datedItems.map(section => (
                <div key={section.key}>
                  <div className="mb-3 flex items-center gap-2">
                    <h3 className="text-sm font-semibold" style={{ color: 'var(--theme-text-soft)' }}>{section.label}</h3>
                    <span className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>{section.items.length} 张</span>
                  </div>
                  <div className={galleryGridClass}>
                    {section.items.map((item, index) => {
                      const selected = selectedIds.has(item.id);
                      return (
                        <motion.div
                          key={item.id}
                          initial={{ opacity: 0, y: 12 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: index * 0.025 }}
                          className={`card group relative cursor-pointer overflow-hidden ${selected ? 'ring-2 ring-primary' : ''}`}
                          onClick={event => selectionMode ? toggleSelection(item.id, event) : setLightbox(item)}
                          onKeyDown={event => {
                            if (event.currentTarget !== event.target) return;
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              selectionMode ? toggleSelection(item.id) : setLightbox(item);
                            }
                          }}
                          role="button"
                          tabIndex={0}
                          aria-label={selectionMode ? `选择图片 ${item.prompt}` : `查看图片 ${item.prompt}`}
                        >
                          <div className="relative overflow-hidden">
                            <img src={item.thumbnailUrl || item.imageUrl} alt={item.prompt} className="w-full object-cover transition-transform duration-500 group-hover:scale-105" style={{ aspectRatio: `${item.width}/${item.height}` }} loading="lazy" />
                            {item.kept && <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-emerald-600/90 px-2 py-1 text-[10px] font-medium text-white shadow"><Check size={11} />已保存</span>}
                            {!selectionMode && <div className="absolute inset-0 flex items-end bg-gradient-to-t from-black/70 via-transparent to-transparent p-3 opacity-0 transition-opacity duration-300 group-hover:opacity-100"><p className="line-clamp-2 text-xs text-white">{item.prompt}</p></div>}
                            {selectionMode ? (
                              <span className={`absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-full border ${selected ? 'border-primary bg-primary text-white' : 'border-white/70 bg-black/35 text-transparent'}`}><Check size={14} /></span>
                            ) : (
                              <button type="button" onClick={event => handleFav(item.id, event)} className="absolute right-2 top-2 rounded-full bg-black/40 p-1.5 opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100" aria-label={item.isFavorite ? '取消收藏' : '收藏'} title={item.isFavorite ? '取消收藏' : '收藏'}><Heart size={14} className={item.isFavorite ? 'fill-current text-pink-400' : 'text-white'} /></button>
                            )}
                          </div>
                          <div className={cols === 8 ? 'px-2 py-1.5' : 'px-3 py-2'}><p className="truncate text-xs" style={{ color: 'var(--theme-primary-soft)' }}>{item.ownerName || '未知用户'}{cols === 8 ? '' : ` · ${new Date(item.createdAt).toLocaleString()}`}{item.isMine ? ' · 我的' : ''}</p></div>
                        </motion.div>
                      );
                    })}
                  </div>
                </div>
              ))}
              {loading && (
                <div className={galleryGridClass}>
                  {Array.from({ length: 8 }).map((_, index) => <div key={index} className="shimmer-bg aspect-square overflow-hidden rounded-lg border border-surface-border" />)}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {cursor !== null && (
        <div className="mt-8 flex justify-center"><button type="button" onClick={() => void load(false)} disabled={loading} className="btn-ghost px-8 py-3 disabled:cursor-not-allowed disabled:opacity-50">{loading ? '加载中...' : '加载更多'}</button></div>
      )}

      <AnimatePresence>
        {groupEditor && (
          <OverlayPortal>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" onClick={() => closeGroupEditor()}>
            <motion.div ref={groupDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={groupEditor.kind === 'create' ? '创建图组' : '编辑图组'} initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }} className="theme-dialog w-full max-w-2xl border border-surface-border bg-surface-card shadow-2xl" onClick={event => event.stopPropagation()}>
              <div className="flex items-center justify-between border-b border-surface-border px-5 py-4"><h3 className="text-base font-semibold text-[var(--theme-text)]">{groupEditor.kind === 'create' ? '创建图组' : '编辑图组'}</h3><button type="button" onClick={() => closeGroupEditor()} className="btn-ghost p-1.5" aria-label="关闭"><X size={18} /></button></div>
              <div className="space-y-5 p-5">
                <label className="block"><span className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--theme-text-muted)' }}>图组名称</span><input value={groupName} onChange={event => setGroupName(event.target.value)} className="input-field h-10 text-sm" maxLength={80} autoFocus /></label>
                <div><p className="mb-2 text-xs font-medium" style={{ color: 'var(--theme-text-muted)' }}>选择展示封面</p><div className="grid grid-cols-3 gap-3 sm:grid-cols-5">{groupImages(groupEditor).map(image => <button key={image.id} type="button" onClick={() => setCoverImageId(image.id)} className={`relative overflow-hidden border ${coverImageId === image.id ? 'border-primary ring-2 ring-primary' : 'border-surface-border'}`}><img src={image.thumbnailUrl || image.imageUrl} alt={image.prompt} className="aspect-square w-full object-cover" />{coverImageId === image.id && <span className="absolute right-1 top-1 rounded-full bg-primary p-1 text-white"><Check size={12} /></span>}</button>)}</div></div>
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-surface-border px-5 py-4">
                {groupEditor.kind === 'edit' ? <button type="button" onClick={() => void dissolveGroup()} disabled={savingGroup} className="flex items-center gap-1.5 text-xs disabled:opacity-50" style={{ color: 'var(--status-danger)' }}><Trash2 size={14} />解散图组</button> : <span />}
                <button type="button" onClick={() => void saveGroup()} disabled={savingGroup} className="btn-primary px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50">{savingGroup ? '保存中...' : '保存'}</button>
            </div>
          </motion.div>
        </motion.div>
          </OverlayPortal>
      )}
      </AnimatePresence>

      <AnimatePresence>
        {expandedGroup && (
          <OverlayPortal>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[90] overflow-y-auto bg-black/85 p-4 backdrop-blur-sm" onClick={() => setExpandedGroup(null)}>
            <motion.div ref={expandedGroupDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`图组 ${expandedGroup.name}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }} className="theme-dialog mx-auto w-full max-w-6xl border border-surface-border bg-surface-card shadow-2xl" onClick={event => event.stopPropagation()}>
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-surface-border bg-surface-card px-5 py-4"><div><h3 className="text-lg font-semibold text-[var(--theme-text)]">{expandedGroup.name}</h3><p className="mt-1 text-xs" style={{ color: 'var(--theme-text-muted)' }}>{expandedGroup.imageCount} 张图片</p></div><button type="button" onClick={() => setExpandedGroup(null)} className="btn-ghost p-1.5" aria-label="关闭"><X size={18} /></button></div>
              <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">{expandedGroup.images.map(image => <button key={image.id} type="button" onClick={() => setLightbox(image)} className="group relative overflow-hidden border border-surface-border text-left"><img src={image.thumbnailUrl || image.imageUrl} alt={image.prompt} className="aspect-square w-full object-cover transition-transform duration-300 group-hover:scale-105" />{image.kept && <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-emerald-600/90 px-2 py-1 text-[10px] font-medium text-white"><Check size={11} />已保存</span>}<span className="block truncate px-3 py-2 text-xs" style={{ color: 'var(--theme-text-muted)' }}>{image.ownerName || '未知用户'} · {new Date(image.createdAt).toLocaleString()}</span></button>)}</div>
            </motion.div>
          </motion.div>
          </OverlayPortal>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {lightbox && (
          <OverlayPortal>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 p-4 backdrop-blur-md" onClick={() => setLightbox(null)}>
            <motion.div ref={lightboxDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="图片预览" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }} className="theme-dialog relative w-full max-w-4xl overflow-hidden border border-surface-border bg-surface-card shadow-2xl" onClick={event => event.stopPropagation()}>
        <div ref={lightboxZoomRef} className={`relative flex max-h-[70vh] min-h-64 touch-none items-center justify-center overflow-hidden bg-black/30 ${lightboxScale > 1 ? (lightboxDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'}`} onDoubleClick={resetLightboxZoom} {...lightboxPanHandlers}>
      <img src={lightbox.imageUrl} alt={lightbox.prompt} draggable={false} className="max-h-[70vh] w-full select-none object-contain transition-transform duration-100" style={{ transform: `translate3d(${lightboxPosition.x}px, ${lightboxPosition.y}px, 0) scale(${lightboxScale})` }} />
      <span className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/65 px-3 py-1.5 text-[11px] text-white">Ctrl/⌘ + 滚轮缩放 · 放大后拖动查看 · {Math.round(lightboxScale * 100)}% · 双击重置</span>
    </div>
              <div className="flex items-start justify-between gap-4 p-5"><div className="min-w-0 flex-1"><p className="text-sm leading-relaxed text-[var(--theme-text-soft)]">{lightbox.prompt}</p><div className="mt-3 flex flex-wrap items-center gap-3 text-xs" style={{ color: 'var(--theme-primary-soft)' }}><span>{lightbox.ownerName || '未知用户'}</span><span>{lightbox.width} × {lightbox.height}</span><span>{new Date(lightbox.createdAt).toLocaleString()}</span>{lightbox.kept && <span className="inline-flex items-center gap-1 text-emerald-500"><Check size={12} />已保存{lightbox.keptAt ? ` · ${new Date(lightbox.keptAt).toLocaleString()}` : ''}</span>}</div></div><div className="flex flex-shrink-0 gap-2"><button type="button" onClick={event => handleFav(lightbox.id, event)} className="btn-ghost p-2" aria-label={lightbox.isFavorite ? '取消收藏' : '收藏'} title={lightbox.isFavorite ? '取消收藏' : '收藏'}><Heart size={15} className={lightbox.isFavorite ? 'fill-current text-pink-400' : ''} /></button><a href={lightbox.imageUrl} download className="btn-ghost p-2" aria-label="下载" title="下载"><Download size={15} /></a></div></div>
            </motion.div>
            <button type="button" onClick={() => setLightbox(null)} className="fixed right-6 top-6 z-[110] flex h-11 w-11 items-center justify-center rounded-full border border-white/30 bg-black/90 text-white shadow-2xl hover:bg-black" aria-label="关闭预览" title="关闭"><X size={20} /></button>
          </motion.div>
          </OverlayPortal>
        )}
      </AnimatePresence>
    </div>
  );
}
