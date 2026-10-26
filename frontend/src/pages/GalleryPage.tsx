import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Search, Heart, X, Download, Grid3X3, LayoutGrid, Check,
  FolderPlus, Folder, FolderOpen, ArrowLeft, ChevronRight, Pencil, Images, Trash2,
} from 'lucide-react';
import {
  createGalleryGroup,
  dissolveGalleryGroup,
  GalleryGroup,
  GalleryFolder,
  GalleryImage,
  getGalleryFolders,
  getGallery,
  getGalleryGroups,
  toggleFavorite,
  updateGalleryGroup,
} from '../api';
import toast from 'react-hot-toast';
import { OverlayPortal } from '../components/common/OverlayPortal';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { ImageLightbox } from '../components/common/ImageLightbox';
import { PageToolbar } from '../components/layout/PageToolbar';
import { useApplicationProfile } from '../contexts/ApplicationProfile';
import { DIALOG_DURATION_SECONDS, EASE_OUT_STRONG, ENTER_DURATION_SECONDS } from '../utils/motion';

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

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const galleryQuery = {
    search: search || undefined,
    favorite: favOnly || undefined,
    mine: mineOnly || undefined,
    ownerId: activeOwnerId,
  };

  const loadFolders = useCallback(async () => {
    const requestId = ++folderRequestVersion.current;
    setFoldersLoading(true);
    setFoldersError('');
    try {
      const data = await getGalleryFolders({ search: search || undefined, favorite: favOnly || undefined, mine: mineOnly || undefined });
      if (requestId !== folderRequestVersion.current) return;
      setFolders(data.folders);
      setFolderTotal(data.total);
    } catch (error: unknown) {
      if (requestId === folderRequestVersion.current) setFoldersError(error instanceof Error ? error.message : '加载用户文件夹失败');
    } finally {
      if (requestId === folderRequestVersion.current) setFoldersLoading(false);
    }
  }, [mineOnly, search, favOnly]);

  const loadGroups = useCallback(async () => {
    if (!activeOwnerId) return;
    setGroupsLoading(true);
    setGroupsError('');
    const requestId = ++groupRequestVersion.current;
    try {
      const data = await getGalleryGroups(galleryQuery);
      if (requestId === groupRequestVersion.current) setGroups(data);
    } catch (error: unknown) {
      if (requestId === groupRequestVersion.current) {
        setGroupsError(error instanceof Error ? error.message : '加载图组失败');
      }
    } finally {
      if (requestId === groupRequestVersion.current) setGroupsLoading(false);
    }
  }, [mineOnly, search, favOnly, activeOwnerId]);

  const load = useCallback(async (reset = false) => {
    if (!activeOwnerId) return;
    setImagesError('');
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
        setImagesError(error instanceof Error ? error.message : '加载画廊失败');
      }
    } finally {
      if (requestId === requestVersion.current) setLoading(false);
    }
  }, [cursor, mineOnly, search, favOnly, activeOwnerId]);

  const refreshGallery = useCallback(async () => {
    setCursor(null);
    setSelectedIds(new Set());
    await Promise.all([loadFolders(), load(true), loadGroups()]);
  }, [load, loadGroups, loadFolders]);

  useEffect(() => {
    setItems([]);
    setGroups([]);
    setTotal(0);
    setCursor(null);
    setSelectionMode(false);
    setSelectedIds(new Set());
    setImagesError('');
    setGroupsError('');
    setExpandedGroup(null);
    setLightbox(null);
    void refreshGallery();
    return () => {
      requestVersion.current += 1;
      groupRequestVersion.current += 1;
      folderRequestVersion.current += 1;
    };
  }, [search, mineOnly, favOnly, activeOwnerId]);

  useEffect(() => () => {
    requestVersion.current += 1;
    groupRequestVersion.current += 1;
    folderRequestVersion.current += 1;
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
  const currentFolder = activeFolder ? folders.find(folder => folder.ownerId === activeFolder.ownerId) || activeFolder : null;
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
        aria-pressed={selectionMode ? selected : undefined}
        aria-label={selectionMode ? `选择图片 ${item.prompt}` : `查看图片 ${item.prompt}`}
      >
        <img src={item.thumbnailUrl || item.imageUrl} alt={item.prompt} style={dense ? undefined : { aspectRatio: `${item.width}/${item.height}` }} loading="lazy" />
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
          <button type="button" onClick={event => handleFav(item.id, event)} className={'gallery-card-fav' + (item.isFavorite ? ' is-active' : '')} aria-label={item.isFavorite ? '取消收藏' : '收藏'} title={item.isFavorite ? '取消收藏' : '收藏'}>
            <Heart size={14} className={item.isFavorite ? 'fill-current' : ''} />
          </button>
        )}
      </motion.div>
    );
  };

  return (
    <div className="page gallery-page">
      <PageToolbar>
        <span className="toolbar-note">近 7 天 {folderImageCount} 张作品{currentFolder ? ' · ' + currentFolder.ownerName : personal ? ' · 个人画廊' : ' · ' + folders.length + ' 个用户'}</span>
      </PageToolbar>
      {personal && <p className="mb-4 text-xs text-[var(--fg-muted)]">这里仅展示你的近 7 天作品。个人版新作品默认不进入团队公开画廊；带访问凭据的图片链接仍可供持有链接者查看，请谨慎分享。</p>}

      {currentFolder && (
        <nav className="gallery-folder-breadcrumb" aria-label="画廊位置">
          <button type="button" className="btn-quiet btn-sm" onClick={() => setActiveFolder(null)}><ArrowLeft size={15} />{personal ? '我的文件夹' : '全部用户'}</button>
          <ChevronRight size={14} aria-hidden="true" />
          <FolderOpen size={17} aria-hidden="true" />
          <h1 title={currentFolder.ownerName}>{currentFolder.ownerName}</h1>
          {currentFolder.isMine && <span className="badge">我</span>}
        </nav>
      )}
      <div className="gallery-filters">
        <label className="gallery-search">
          <Search size={15} aria-hidden="true" />
          <input className="input-field" placeholder="搜索提示词…" aria-label="搜索提示词" value={searchInput} onChange={event => setSearchInput(event.target.value)} />
        </label>
        <div className="gallery-filter-chips">
          {!personal && <button type="button" className="chip" aria-pressed={mineOnly} onClick={() => setMineOnly(value => !value)}>仅看我的</button>}
          <button type="button" className="chip" aria-pressed={favOnly} onClick={() => setFavOnly(value => !value)}>
            <Heart size={13} className={favOnly ? 'fill-current' : ''} />仅看收藏
          </button>
          {currentFolder?.isMine && <button
            type="button"
            className="chip"
            aria-pressed={selectionMode}
            onClick={() => {
              setSelectionMode(value => !value);
              setSelectedIds(new Set());
            }}
          >
            <Check size={13} />{selectionMode ? '结束选择' : '选择图片'}
          </button>}
        </div>
        {currentFolder && <div className="segmented segmented-sm gallery-density" role="group" aria-label="网格密度">
          <button type="button" onClick={() => setCols(4)} aria-pressed={cols === 4} aria-label="四列并排" title="宽松"><LayoutGrid size={14} /></button>
          <button type="button" onClick={() => setCols(8)} aria-pressed={cols === 8} aria-label="八列并排" title="紧凑"><Grid3X3 size={14} /></button>
        </div>}
      </div>

      {!currentFolder && (
        <section aria-label="用户文件夹">
          <div className="section-heading"><h1 className="page-section-title">{personal ? '我的文件夹' : '用户文件夹'}</h1><span className="badge tabular">{folders.length}</span>{!personal && <span className="ml-auto text-xs text-[var(--fg-subtle)]">按用户名排列</span>}</div>
          {foldersError ? <div className="empty-state py-12"><p role="alert" className="field-error">{foldersError}</p><button type="button" className="btn-ghost" onClick={() => void loadFolders()}>重试加载文件夹</button></div>
            : foldersLoading ? <div className="gallery-folder-grid" role="status" aria-label="正在加载用户文件夹">{Array.from({ length: 6 }, (_, index) => <div key={index} className="skeleton h-24 rounded-[var(--radius-lg)]" />)}</div>
              : folders.length ? <div className="gallery-folder-grid">{folders.map(folder => (
                <button key={folder.ownerId ?? 'unassigned'} type="button" className="gallery-owner-folder" onClick={() => setActiveFolder(folder)} aria-label={'打开用户文件夹 ' + folder.ownerName}>
                  <span className="gallery-folder-icon"><Folder size={28} strokeWidth={1.5} /></span>
                  <span className="gallery-folder-info"><strong title={folder.ownerName}>{folder.ownerName}</strong><span className="tabular">{folder.imageCount} 张图片</span></span>
                  {folder.isMine && <span className="badge">我</span>}<ChevronRight size={16} className="gallery-folder-chevron" aria-hidden="true" />
                </button>
              ))}</div>
                : <div className="empty-state py-20"><span className="empty-state-icon"><Folder size={24} /></span><h2 className="empty-state-title">暂无用户图片</h2><p className="empty-state-text">当前筛选条件下，近 7 天还没有可查看的作品。</p></div>}
        </section>
      )}

      {currentFolder && <>
      {imagesError && <div className="mb-4 flex flex-wrap items-center gap-3"><p role="alert" className="field-error">{imagesError}</p><button type="button" className="btn-ghost btn-sm" onClick={() => void load(items.length === 0)}>重试加载图片</button></div>}
      {groupsError && <div className="mb-4 flex flex-wrap items-center gap-3"><p role="alert" className="field-error">{groupsError}</p><button type="button" className="btn-ghost btn-sm" onClick={() => void loadGroups()}>重试加载图组</button></div>}
      {selectionMode && (
        <div className="selection-bar" role="status">
          <span>已选择 <strong className="tabular">{selectedIds.size}</strong> 张图片{selectedIds.size < 2 ? '，至少选择 2 张可创建图组' : ''}</span>
          <button type="button" onClick={openCreateGroup} disabled={selectedIds.size < 2} className="btn-primary btn-sm">
            <FolderPlus size={14} />创建图组
          </button>
        </div>
      )}

      {!hasContent && !loading && !groupsLoading && !imagesError && !groupsError ? (
        <div className="empty-state py-24">
          <span className="empty-state-icon"><Images size={20} /></span>
          <p className="empty-state-title">暂无作品</p>
          <p className="empty-state-text">当前筛选条件下还没有公开或收藏的作品</p>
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
            {datedItems.map(section => (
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
        <div className="mt-8 flex justify-center"><button type="button" onClick={() => void load(false)} disabled={loading} className="btn-ghost px-8">{loading ? '加载中…' : '加载更多'}</button></div>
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
                <div className="dialog-header"><div className="min-w-0"><h3 className="dialog-title truncate">{expandedGroup.name}</h3><p className="dialog-subtitle">{expandedGroup.imageCount} 张图片</p></div><button type="button" onClick={() => setExpandedGroup(null)} className="icon-btn" aria-label="关闭"><X size={18} /></button></div>
                <div className="dialog-body p-5">
                  <div className="gallery-grid">{expandedGroup.images.map(image => <button key={image.id} type="button" onClick={() => setLightbox(image)} className="gallery-card" aria-label={`查看图片 ${image.prompt}`}><img src={image.thumbnailUrl || image.imageUrl} alt={image.prompt} style={{ aspectRatio: `${image.width}/${image.height}` }} />{image.kept && <span className="badge badge-on-media is-kept gallery-card-badge"><Check size={11} />已保存</span>}</button>)}</div>
                </div>
              </motion.div>
            </motion.div>
          </OverlayPortal>
        )}
      </AnimatePresence>

      <ImageLightbox
        src={lightbox?.imageUrl}
        alt={lightbox?.prompt}
        title={lightbox?.prompt}
        downloadName={lightbox ? `gallery-${lightbox.id}.png` : undefined}
        onClose={() => setLightbox(null)}
      >
        {lightbox && (
          <div className="image-details">
            <section>
              <h3 className="section-title">提示词</h3>
              <p className="image-details-prompt">{lightbox.prompt}</p>
            </section>
            <dl className="account-facts">
              <div><dt>作者</dt><dd>{lightbox.ownerName || '未知用户'}{lightbox.isMine ? '（我）' : ''}</dd></div>
              <div><dt>尺寸</dt><dd className="tabular">{lightbox.width} × {lightbox.height}</dd></div>
              <div><dt>创建时间</dt><dd>{new Date(lightbox.createdAt).toLocaleString()}</dd></div>
              {lightbox.kept && <div><dt>作者已保存</dt><dd>{lightbox.keptAt ? new Date(lightbox.keptAt).toLocaleString() : '是'}</dd></div>}
            </dl>
            <div className="image-details-actions">
              <button type="button" onClick={event => handleFav(lightbox.id, event)} className={lightbox.isFavorite ? 'btn-ghost text-[var(--status-favorite)]' : 'btn-ghost'} aria-pressed={lightbox.isFavorite}>
                <Heart size={15} className={lightbox.isFavorite ? 'fill-current' : ''} />{lightbox.isFavorite ? '已收藏' : '收藏'}
              </button>
              <a href={lightbox.imageUrl} download className="btn-primary" aria-label="下载"><Download size={15} />下载原图</a>
            </div>
          </div>
        )}
      </ImageLightbox>
    </div>
  );
}
