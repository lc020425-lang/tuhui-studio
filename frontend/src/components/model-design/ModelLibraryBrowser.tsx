import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Eye,
  Layers,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  deleteModelAsset,
  fetchCostumeCatalog,
  fetchPortraitCatalog,
  fetchPoseCatalog,
  listModelAssets,
  type CostumeCatalogResponse,
  type PortraitCatalogResponse,
  type PoseCatalogResponse,
} from '../../modules/model-design/api';
import {
  ASSET_KIND_LABELS,
  COSTUME_SOURCE_LABELS,
  type CostumeCatalogItem,
  type ModelAssetItem,
  type ModelAssetKind,
  type ModelRecipe,
  type PortraitCatalogItem,
  type PoseCatalogGroup,
  type PoseCatalogItem,
  type RecipeSlotRef,
} from '../../modules/model-design/types';
import { recipeSlotCount } from '../../modules/model-design/promptBuilder';

export type LibraryTab = 'poses' | 'costumes' | 'portraits' | 'assets';

export function poseToSlot(item: PoseCatalogItem, useDepth: boolean): RecipeSlotRef {
  return {
    id: item.id,
    source: item.source,
    assetId: item.assetId,
    name: item.name,
    subtitle: `${item.category} · ${item.angle}`,
    promptHint: item.promptHint,
    thumbUrl: item.thumbUrl,
    imageUrl: item.imageUrl,
    rawImageRef: item.rawImageRef,
    hasDepth: item.hasDepth,
    useDepth: Boolean(useDepth && item.hasDepth),
    depthThumbUrl: item.depthThumbUrl,
    depthImageUrl: item.depthImageUrl,
    rawDepthRef: item.rawDepthRef,
  };
}

export function costumeToSlot(item: CostumeCatalogItem, selectedViewId?: string): RecipeSlotRef {
  const chosenView = item.views?.find(v => v.id === selectedViewId) || item.views?.[0];
  return {
    id: item.id,
    source: item.source,
    assetId: item.assetId,
    name: item.name,
    subtitle: `${COSTUME_SOURCE_LABELS[item.catalogSource] || item.catalogSource} · ${item.category}`,
    promptHint: item.promptHint,
    thumbUrl: chosenView?.thumbUrl || item.thumbUrl,
    imageUrl: chosenView?.imageUrl || item.imageUrl,
    rawImageRef: chosenView?.rawImageRef || item.rawImageRef,
    views: item.views,
    selectedViewId: chosenView?.id,
  };
}

export function portraitToSlot(item: PortraitCatalogItem): RecipeSlotRef {
  return {
    id: item.id,
    source: item.source,
    assetId: item.assetId,
    name: item.title,
    subtitle: `${item.zone} · ${item.hairLength}`,
    promptHint: item.promptHint,
    thumbUrl: item.thumbUrl,
    imageUrl: item.imageUrl,
    rawImageRef: item.rawImageRef,
  };
}

export function assetToSlot(asset: ModelAssetItem): RecipeSlotRef {
  return {
    id: `team:${asset.id}`,
    source: 'team',
    assetId: asset.id,
    name: asset.name,
    subtitle: asset.category || ASSET_KIND_LABELS[asset.kind],
    promptHint: asset.promptHint || asset.name,
    thumbUrl: asset.thumbUrl,
    imageUrl: asset.imageUrl,
    hasDepth: asset.hasDepth,
    useDepth: false,
    depthThumbUrl: asset.depthUrl,
    depthImageUrl: asset.depthUrl,
  };
}

export function ModelLibraryBrowser({
  tab,
  sfw,
  onToggleSfw,
  recipe,
  refreshVersion,
  onBackToStudio,
  onSelectPortrait,
  onSelectCostume,
  onSelectPose,
  onAddExtra,
  onOpenLightbox,
  onOpenUpload,
  onEditAsset,
  onAssetMutated,
}: {
  tab: LibraryTab;
  sfw: boolean;
  onToggleSfw: () => void;
  recipe: ModelRecipe;
  refreshVersion: number;
  onBackToStudio: () => void;
  onSelectPortrait: (slot: RecipeSlotRef) => void;
  onSelectCostume: (slot: RecipeSlotRef) => void;
  onSelectPose: (slot: RecipeSlotRef) => void;
  onAddExtra: (slot: RecipeSlotRef) => void;
  onOpenLightbox: (preview: { src: string; title: string; subtitle?: string; onPick?: () => void; pickLabel?: string }) => void;
  onOpenUpload: (kind: ModelAssetKind) => void;
  onEditAsset: (asset: ModelAssetItem) => void;
  onAssetMutated: () => void;
}) {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [pageState, setPageState] = useState({ filterKey: '', page: 1 });
  const [manualReloadTick, setManualReloadTick] = useState(0);

  // Shared source filter
  const [sourceFilter, setSourceFilter] = useState<'all' | 'team' | 'external'>('all');

  // Pose-specific filters
  const [poseGrouped, setPoseGrouped] = useState(true);
  const [poseDepthPreview, setPoseDepthPreview] = useState(false);
  const [poseSystem, setPoseSystem] = useState('');
  const [poseCategory, setPoseCategory] = useState('');
  const [poseAngle, setPoseAngle] = useState('');
  const [groupAngleSelection, setGroupAngleSelection] = useState<Record<string, string>>({});

  // Costume-specific filters
  const [costumePrimary, setCostumePrimary] = useState('');
  const [costumeSource, setCostumeSource] = useState('');
  const [costumeCategory, setCostumeCategory] = useState('');
  const [costumeTag, setCostumeTag] = useState('');
  const [costumeViewSelection, setCostumeViewSelection] = useState<Record<string, string>>({});

  // Portrait-specific filters
  const [portraitZone, setPortraitZone] = useState('');
  const [portraitHairLength, setPortraitHairLength] = useState('');
  const [portraitHairstyle, setPortraitHairstyle] = useState('');
  const [portraitFeatured, setPortraitFeatured] = useState(false);
  const [portraitPopular, setPortraitPopular] = useState(false);

  // Own assets filters
  const [assetKind, setAssetKind] = useState<ModelAssetKind | ''>('');
  const [assetScope, setAssetScope] = useState<'all' | 'mine' | 'team'>('all');

  // Data state
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [poseData, setPoseData] = useState<PoseCatalogResponse | null>(null);
  const [costumeData, setCostumeData] = useState<CostumeCatalogResponse | null>(null);
  const [portraitData, setPortraitData] = useState<PortraitCatalogResponse | null>(null);
  const [assetsData, setAssetsData] = useState<ModelAssetItem[]>([]);
  const [deletingId, setDeletingId] = useState('');

  const filterKey = JSON.stringify([
    tab, sfw, sourceFilter, debouncedQuery, poseGrouped, poseSystem, poseCategory, poseAngle,
    costumePrimary, costumeSource, costumeCategory, costumeTag,
    portraitZone, portraitHairLength, portraitHairstyle, portraitFeatured, portraitPopular,
    assetKind, assetScope,
  ]);
  const page = pageState.filterKey === filterKey ? pageState.page : 1;
  const setPage = useCallback((updater: number | ((prev: number) => number)) => {
    setPageState(prev => {
      const current = prev.filterKey === filterKey ? prev.page : 1;
      const next = typeof updater === 'function' ? updater(current) : updater;
      return { filterKey, page: next };
    });
  }, [filterKey]);

  // Debounce keyword input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 240);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      await Promise.resolve();
      if (cancelled) return;
      setLoading(true);
      setError('');
      try {
        if (tab === 'poses') {
          const res = await fetchPoseCatalog({
            source: sourceFilter,
            q: debouncedQuery || undefined,
            subCategory: poseSystem || undefined,
            category: poseCategory || undefined,
            angle: poseAngle || undefined,
            sfw,
            grouped: poseGrouped,
            page,
            pageSize: 36,
          });
          if (!cancelled) setPoseData(res);
        } else if (tab === 'costumes') {
          const res = await fetchCostumeCatalog({
            source: sourceFilter,
            q: debouncedQuery || undefined,
            primaryCategory: costumePrimary || undefined,
            catalogSource: costumeSource || undefined,
            category: costumeCategory || undefined,
            tag: costumeTag || undefined,
            sfw,
            page,
            pageSize: 36,
          });
          if (!cancelled) setCostumeData(res);
        } else if (tab === 'portraits') {
          const res = await fetchPortraitCatalog({
            source: sourceFilter,
            q: debouncedQuery || undefined,
            category: portraitZone || undefined,
            subCategory: portraitHairLength || undefined,
            tag: portraitHairstyle || undefined,
            featured: portraitFeatured || undefined,
            popular: portraitPopular || undefined,
            sfw,
            page,
            pageSize: 36,
          });
          if (!cancelled) setPortraitData(res);
        } else {
          const res = await listModelAssets({
            kind: assetKind || undefined,
            q: debouncedQuery || undefined,
            scope: assetScope,
            sfw,
          });
          if (!cancelled) setAssetsData(res.items);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载图库失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [
    tab, sourceFilter, debouncedQuery, sfw, page, refreshVersion, manualReloadTick,
    poseGrouped, poseSystem, poseCategory, poseAngle,
    costumePrimary, costumeSource, costumeCategory, costumeTag,
    portraitZone, portraitHairLength, portraitHairstyle, portraitFeatured, portraitPopular,
    assetKind, assetScope,
  ]);

  const load = useCallback(() => {
    setManualReloadTick(tick => tick + 1);
  }, []);

  const handleDeleteAsset = async (asset: ModelAssetItem) => {
    if (deletingId) return;
    if (!window.confirm(`确定删除自有素材「${asset.name}」吗？删除后无法恢复。`)) return;
    setDeletingId(asset.id);
    try {
      await deleteModelAsset(asset.id);
      toast.success('已删除素材');
      onAssetMutated();
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeletingId('');
    }
  };

  const activeMeta = useMemo(() => {
    if (tab === 'poses' && poseData) {
      return { total: poseData.total, totalPages: poseData.totalPages, externalError: poseData.externalError, externalMode: poseData.externalMode };
    }
    if (tab === 'costumes' && costumeData) {
      return { total: costumeData.total, totalPages: costumeData.totalPages, externalError: costumeData.externalError, externalMode: costumeData.externalMode };
    }
    if (tab === 'portraits' && portraitData) {
      return { total: portraitData.total, totalPages: portraitData.totalPages, externalError: portraitData.externalError, externalMode: portraitData.externalMode };
    }
    return { total: assetsData.length, totalPages: 1, externalError: '', externalMode: 'local' as const };
  }, [tab, poseData, costumeData, portraitData, assetsData.length]);

  const defaultUploadKind: ModelAssetKind = tab === 'poses'
    ? 'pose'
    : tab === 'costumes'
      ? 'costume'
      : tab === 'portraits'
        ? 'portrait'
        : (assetKind || 'product');

  return (
    <div className="md-browser">
      <div className="md-browser-filters">
        <div className="md-filter-row">
          <div className="md-search-wrap">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              className="md-search-input"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              placeholder={
                tab === 'poses'
                  ? '搜索姿势名称、编号、分类或视角...'
                  : tab === 'costumes'
                    ? '搜索服装名称、季节、标签或英文 Prompt...'
                    : tab === 'portraits'
                      ? '搜索发型、发长、人像编号或气质...'
                      : '搜索团队/个人自有模特、服装、姿势、商品...'
              }
            />
          </div>

          {tab !== 'assets' && (
            <div className="segmented" role="group" aria-label="图库来源">
              <button type="button" aria-pressed={sourceFilter === 'all'} onClick={() => setSourceFilter('all')}>全部</button>
              <button type="button" aria-pressed={sourceFilter === 'team'} onClick={() => setSourceFilter('team')}>团队自有</button>
              <button type="button" aria-pressed={sourceFilter === 'external'} onClick={() => setSourceFilter('external')}>参考图库</button>
            </div>
          )}

          {tab === 'poses' && (
            <>
              <div className="segmented" role="group" aria-label="姿势浏览方式">
                <button type="button" aria-pressed={poseGrouped} onClick={() => setPoseGrouped(true)}>按组</button>
                <button type="button" aria-pressed={!poseGrouped} onClick={() => setPoseGrouped(false)}>逐张</button>
              </div>
              <div className="segmented" role="group" aria-label="姿势预览模式">
                <button type="button" aria-pressed={!poseDepthPreview} onClick={() => setPoseDepthPreview(false)}>素体白模</button>
                <button type="button" aria-pressed={poseDepthPreview} onClick={() => setPoseDepthPreview(true)}>深度图 Depth</button>
              </div>
            </>
          )}

          {tab === 'assets' && (
            <div className="segmented" role="group" aria-label="素材归属筛选">
              <button type="button" aria-pressed={assetScope === 'all'} onClick={() => setAssetScope('all')}>全部可见</button>
              <button type="button" aria-pressed={assetScope === 'team'} onClick={() => setAssetScope('team')}>团队共享</button>
              <button type="button" aria-pressed={assetScope === 'mine'} onClick={() => setAssetScope('mine')}>我上传的</button>
            </div>
          )}

          <div className="md-filter-actions">
            {recipeSlotCount(recipe) > 0 && (
              <button type="button" className="md-recipe-pill" onClick={onBackToStudio}>
                <Wand2 size={13} aria-hidden="true" />
                <span>返回合成台 ({recipeSlotCount(recipe)})</span>
              </button>
            )}
            <button
              type="button"
              className={`md-sfw-btn${!sfw ? ' is-unlocked' : ''}`}
              onClick={onToggleSfw}
              title={sfw ? '当前已开启 SFW 安全过滤，点击可解锁全部分类' : '当前已解锁全部分类，点击重新开启安全过滤'}
            >
              {sfw ? <Shield size={13} aria-hidden="true" /> : <ShieldAlert size={13} aria-hidden="true" />}
              <span>{sfw ? 'SFW 安全' : '全部分类'}</span>
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => onOpenUpload(defaultUploadKind)}>
              <Upload size={13} />
              <span>上传自有{ASSET_KIND_LABELS[defaultUploadKind]}</span>
            </button>

            <button type="button" className="icon-btn icon-btn-outline icon-btn-sm" title="刷新列表" aria-label="刷新图库" onClick={() => void load()}>
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {/* Faceted filter rows per tab */}
        {tab === 'poses' && poseData && (
          <div className="md-filter-row">
            <div className="md-chip-bar" role="group" aria-label="姿势体系">
              <button type="button" className={`md-filter-chip${poseSystem === '' ? ' is-active' : ''}`} onClick={() => setPoseSystem('')}>
                全部体系
              </button>
              {poseData.facets.systems.map(item => (
                <button
                  key={item.value}
                  type="button"
                  className={`md-filter-chip${poseSystem === item.value ? ' is-active' : ''}`}
                  onClick={() => setPoseSystem(prev => (prev === item.value ? '' : item.value))}
                >
                  {item.value} ({item.count})
                </button>
              ))}
            </div>
            <select
              className="md-filter-select"
              aria-label="动作分类"
              value={poseCategory}
              onChange={e => setPoseCategory(e.target.value)}
            >
              <option value="">全部动作分类 ({poseData.facets.categories.length})</option>
              {poseData.facets.categories.map(c => (
                <option key={c.value} value={c.value}>{c.value} ({c.count})</option>
              ))}
            </select>
            <select
              className="md-filter-select"
              aria-label="拍摄视角"
              value={poseAngle}
              onChange={e => setPoseAngle(e.target.value)}
            >
              <option value="">全部视角</option>
              {poseData.facets.angles.map(a => (
                <option key={a.value} value={a.value}>{a.value} ({a.count})</option>
              ))}
            </select>
          </div>
        )}

        {tab === 'costumes' && costumeData && (
          <>
            <div className="md-filter-row">
              <div className="md-chip-bar" role="group" aria-label="服装来源">
                <button
                  type="button"
                  className={`md-filter-chip${costumePrimary === '' && costumeSource === '' ? ' is-active' : ''}`}
                  onClick={() => { setCostumePrimary(''); setCostumeSource(''); setCostumeCategory(''); setCostumeTag(''); }}
                >
                  全部穿搭
                </button>
                {costumeData.facets.primaryCategories.map(p => (
                  <button
                    key={p.value}
                    type="button"
                    className={`md-filter-chip${costumePrimary === p.value ? ' is-active' : ''}`}
                    onClick={() => { setCostumePrimary(prev => (prev === p.value ? '' : p.value)); setCostumeSource(''); setCostumeCategory(''); }}
                  >
                    {p.value} ({p.count})
                  </button>
                ))}
                {costumeData.facets.catalogSources.map(s => (
                  <button
                    key={s.value}
                    type="button"
                    className={`md-filter-chip${costumeSource === s.value ? ' is-active' : ''}`}
                    onClick={() => { setCostumeSource(prev => (prev === s.value ? '' : s.value)); setCostumeCategory(''); }}
                  >
                    {COSTUME_SOURCE_LABELS[s.value] || s.value} ({s.count})
                  </button>
                ))}
              </div>
              <select
                className="md-filter-select"
                aria-label="服装分类"
                value={costumeCategory}
                onChange={e => setCostumeCategory(e.target.value)}
              >
                <option value="">全部细分分类</option>
                {costumeData.facets.categories.map(c => (
                  <option key={c.value} value={c.value}>{c.value} ({c.count})</option>
                ))}
              </select>
            </div>
            {costumeData.facets.tags.length > 0 && (
              <div className="md-chip-bar">
                {costumeTag && (
                  <button type="button" className="md-filter-chip is-active" onClick={() => setCostumeTag('')}>
                    标签：{costumeTag} ×
                  </button>
                )}
                {costumeData.facets.tags.slice(0, 14).map(t => (
                  <button
                    key={t.value}
                    type="button"
                    className={`md-filter-chip${costumeTag === t.value ? ' is-active' : ''}`}
                    onClick={() => setCostumeTag(prev => (prev === t.value ? '' : t.value))}
                  >
                    #{t.value}
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {tab === 'portraits' && portraitData && (
          <div className="md-filter-row">
            <div className="md-chip-bar" role="group" aria-label="人像分区与发长">
              <button
                type="button"
                className={`md-filter-chip${!portraitZone && !portraitHairLength && !portraitFeatured && !portraitPopular ? ' is-active' : ''}`}
                onClick={() => { setPortraitZone(''); setPortraitHairLength(''); setPortraitHairstyle(''); setPortraitFeatured(false); setPortraitPopular(false); }}
              >
                全部人像
              </button>
              {portraitData.facets.zones.map(z => (
                <button
                  key={z.value}
                  type="button"
                  className={`md-filter-chip${portraitZone === z.value ? ' is-active' : ''}`}
                  onClick={() => setPortraitZone(prev => (prev === z.value ? '' : z.value))}
                >
                  {z.value} ({z.count})
                </button>
              ))}
              {portraitData.facets.hairLengths.map(h => (
                <button
                  key={h.value}
                  type="button"
                  className={`md-filter-chip${portraitHairLength === h.value ? ' is-active' : ''}`}
                  onClick={() => setPortraitHairLength(prev => (prev === h.value ? '' : h.value))}
                >
                  {h.value} ({h.count})
                </button>
              ))}
              <button
                type="button"
                className={`md-filter-chip${portraitPopular ? ' is-active' : ''}`}
                onClick={() => setPortraitPopular(v => !v)}
              >
                热门榜单
              </button>
              <button
                type="button"
                className={`md-filter-chip${portraitFeatured ? ' is-active' : ''}`}
                onClick={() => setPortraitFeatured(v => !v)}
              >
                精选题集
              </button>
            </div>
            <select
              className="md-filter-select"
              aria-label="细分发型"
              value={portraitHairstyle}
              onChange={e => setPortraitHairstyle(e.target.value)}
            >
              <option value="">全部发型 ({portraitData.facets.hairstyles.length})</option>
              {portraitData.facets.hairstyles.map(h => (
                <option key={h.value} value={h.value}>{h.value} ({h.count})</option>
              ))}
            </select>
          </div>
        )}

        {tab === 'assets' && (
          <div className="md-chip-bar" role="group" aria-label="自有素材分类">
            <button type="button" className={`md-filter-chip${assetKind === '' ? ' is-active' : ''}`} onClick={() => setAssetKind('')}>
              全部自有资产
            </button>
            {(Object.keys(ASSET_KIND_LABELS) as ModelAssetKind[]).map(k => (
              <button
                key={k}
                type="button"
                className={`md-filter-chip${assetKind === k ? ' is-active' : ''}`}
                onClick={() => setAssetKind(prev => (prev === k ? '' : k))}
              >
                {ASSET_KIND_LABELS[k]}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="md-browser-scroll">
        {activeMeta.externalError && tab !== 'assets' && sourceFilter !== 'team' && (
          <div className="md-notice-banner" role="status">
            <span>{activeMeta.externalError}</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setSourceFilter('team')}>
              只看团队自有库
            </button>
          </div>
        )}

        {error && (
          <div className="md-notice-banner" role="alert">
            <span>{error}</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => void load()}>重试</button>
          </div>
        )}

        <div className="mb-3 flex items-center justify-between text-xs text-[var(--fg-subtle)]">
          <span>
            共 {activeMeta.total} 项
            {tab !== 'assets' && (
              <> · 外部源：{activeMeta.externalMode === 'local' ? '本地挂载目录' : activeMeta.externalMode === 'remote' ? '远程静态镜像' : '已关闭（纯自有库）'}</>
            )}
            {sfw ? ' · SFW 安全过滤已开启' : ' · 已解锁全部分类'}
          </span>
          {activeMeta.totalPages > 1 && <span>第 {page} / {activeMeta.totalPages} 页</span>}
        </div>

        {loading && !activeMeta.total ? (
          <div className="md-empty-stage">
            <LoaderCircle size={26} className="animate-spin text-[var(--accent)]" />
            <p>正在加载图库索引…</p>
          </div>
        ) : activeMeta.total === 0 ? (
          <div className="md-empty-stage">
            <div className="md-empty-card">
              <span className="md-empty-card-icon">
                <Layers size={22} aria-hidden="true" />
              </span>
              <h3>当前筛选条件下暂无素材</h3>
              <p>你可以调整筛选关键词，或直接上传团队/个人自有商业素材入库复用。</p>
              <button type="button" className="btn-primary btn-sm" onClick={() => onOpenUpload(defaultUploadKind)}>
                <Upload size={14} />
                <span>上传自有{ASSET_KIND_LABELS[defaultUploadKind]}</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* POSES GRID */}
            {tab === 'poses' && poseData && (
              <div className="md-catalog-grid">
                {poseData.grouped
                  ? (poseData.items as PoseCatalogGroup[]).map(group => {
                    const selectedId = groupAngleSelection[group.key];
                    const current = group.variants.find(v => v.id === selectedId) || group.variants[0];
                    if (!current) return null;
                    const thumb = poseDepthPreview && current.depthThumbUrl ? current.depthThumbUrl : current.thumbUrl;
                    const full = poseDepthPreview && current.depthImageUrl ? current.depthImageUrl : current.imageUrl;
                    const isPicked = recipe.pose?.id === current.id;
                    return (
                      <article key={group.key} className={`md-catalog-card${isPicked ? ' is-selected' : ''}`}>
                        <div className="md-catalog-thumb">
                          <img
                            src={thumb}
                            alt={`${group.name} ${current.angle}`}
                            loading="lazy"
                            onClick={() => onOpenLightbox({
                              src: full,
                              title: `${group.name} · ${current.angle}`,
                              subtitle: `${group.system} / ${group.category}${poseDepthPreview && current.hasDepth ? ' · 深度图 Depth' : ''}`,
                              pickLabel: '设为动作姿势',
                              onPick: () => onSelectPose(poseToSlot(current, poseDepthPreview)),
                            })}
                          />
                          <div className="md-catalog-badges">
                            <span className={`md-badge${current.source === 'team' ? ' is-team' : ''}`}>
                              {current.source === 'team' ? '自有' : group.poseNumber || current.angle}
                            </span>
                            {current.hasDepth && (
                              <span className="md-badge">{poseDepthPreview ? 'Depth' : '白模'}</span>
                            )}
                          </div>
                        </div>
                        <div className="md-catalog-meta">
                          <h4 className="md-catalog-title" title={group.name}>{group.name}</h4>
                          <span className="md-catalog-sub">{group.category} · {group.system}</span>
                          {group.variants.length > 1 && (
                            <div className="md-angle-pills" role="group" aria-label="切换视角">
                              {group.variants.map(v => (
                                <button
                                  key={v.id}
                                  type="button"
                                  className={`md-angle-pill${v.id === current.id ? ' is-active' : ''}`}
                                  onClick={() => setGroupAngleSelection(prev => ({ ...prev, [group.key]: v.id }))}
                                >
                                  {v.angle}
                                </button>
                              ))}
                            </div>
                          )}
                          <div className="md-card-actions">
                            <button
                              type="button"
                              className={isPicked ? 'btn-primary btn-sm flex-1' : 'btn-ghost btn-sm flex-1'}
                              onClick={() => onSelectPose(poseToSlot(current, poseDepthPreview))}
                            >
                              {isPicked ? <Check size={13} /> : <Plus size={13} />}
                              <span>{isPicked ? '已选姿势' : '设为姿势'}</span>
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })
                  : (poseData.items as PoseCatalogItem[]).map(item => {
                    const thumb = poseDepthPreview && item.depthThumbUrl ? item.depthThumbUrl : item.thumbUrl;
                    const full = poseDepthPreview && item.depthImageUrl ? item.depthImageUrl : item.imageUrl;
                    const isPicked = recipe.pose?.id === item.id;
                    return (
                      <article key={item.id} className={`md-catalog-card${isPicked ? ' is-selected' : ''}`}>
                        <div className="md-catalog-thumb">
                          <img
                            src={thumb}
                            alt={item.name}
                            loading="lazy"
                            onClick={() => onOpenLightbox({
                              src: full,
                              title: `${item.name} · ${item.angle}`,
                              subtitle: `${item.system} / ${item.category}`,
                              pickLabel: '设为动作姿势',
                              onPick: () => onSelectPose(poseToSlot(item, poseDepthPreview)),
                            })}
                          />
                          <div className="md-catalog-badges">
                            <span className={`md-badge${item.source === 'team' ? ' is-team' : ''}`}>
                              {item.source === 'team' ? '自有' : item.angle}
                            </span>
                            {item.hasDepth && <span className="md-badge">{poseDepthPreview ? 'Depth' : '白模'}</span>}
                          </div>
                        </div>
                        <div className="md-catalog-meta">
                          <h4 className="md-catalog-title" title={item.name}>{item.name}</h4>
                          <span className="md-catalog-sub">{item.category} · {item.angle}</span>
                          <div className="md-card-actions">
                            <button
                              type="button"
                              className={isPicked ? 'btn-primary btn-sm flex-1' : 'btn-ghost btn-sm flex-1'}
                              onClick={() => onSelectPose(poseToSlot(item, poseDepthPreview))}
                            >
                              {isPicked ? <Check size={13} /> : <Plus size={13} />}
                              <span>{isPicked ? '已选姿势' : '设为姿势'}</span>
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
              </div>
            )}

            {/* COSTUMES GRID */}
            {tab === 'costumes' && costumeData && (
              <div className="md-catalog-grid">
                {costumeData.items.map(item => {
                  const activeViewId = costumeViewSelection[item.id] || item.views?.[0]?.id;
                  const activeView = item.views?.find(v => v.id === activeViewId) || item.views?.[0];
                  const thumb = activeView?.thumbUrl || item.thumbUrl;
                  const full = activeView?.imageUrl || item.imageUrl;
                  const isPicked = recipe.costume?.id === item.id;
                  return (
                    <article key={item.id} className={`md-catalog-card${isPicked ? ' is-selected' : ''}`}>
                      <div className="md-catalog-thumb">
                        <img
                          src={thumb}
                          alt={item.name}
                          loading="lazy"
                          onClick={() => onOpenLightbox({
                            src: full,
                            title: item.name,
                            subtitle: `${COSTUME_SOURCE_LABELS[item.catalogSource] || item.catalogSource} · ${item.category}${item.promptHint ? ` · ${item.promptHint}` : ''}`,
                            pickLabel: '设为服装穿搭',
                            onPick: () => onSelectCostume(costumeToSlot(item, activeViewId)),
                          })}
                        />
                        <div className="md-catalog-badges">
                          <span className={`md-badge${item.source === 'team' ? ' is-team' : ''}`}>
                            {COSTUME_SOURCE_LABELS[item.catalogSource] || item.catalogSource}
                          </span>
                          <span className="md-badge">{item.category}</span>
                        </div>
                      </div>
                      <div className="md-catalog-meta">
                        <h4 className="md-catalog-title" title={item.name}>{item.name}</h4>
                        <span className="md-catalog-sub" title={item.promptHint}>
                          {item.tags.slice(0, 4).join(' · ') || item.promptHint || item.primaryCategory}
                        </span>
                        {item.views && item.views.length > 1 && (
                          <div className="md-angle-pills" role="group" aria-label="切换服装视角">
                            {item.views.map(v => (
                              <button
                                key={v.id}
                                type="button"
                                className={`md-angle-pill${v.id === activeView?.id ? ' is-active' : ''}`}
                                onClick={() => setCostumeViewSelection(prev => ({ ...prev, [item.id]: v.id }))}
                              >
                                {v.label}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="md-card-actions">
                          <button
                            type="button"
                            className={isPicked ? 'btn-primary btn-sm flex-1' : 'btn-ghost btn-sm flex-1'}
                            onClick={() => onSelectCostume(costumeToSlot(item, activeViewId))}
                          >
                            {isPicked ? <Check size={13} /> : <Plus size={13} />}
                            <span>{isPicked ? '已选服装' : '设为服装'}</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* PORTRAITS GRID */}
            {tab === 'portraits' && portraitData && (
              <div className="md-catalog-grid">
                {portraitData.items.map(item => {
                  const isPicked = recipe.portrait?.id === item.id;
                  return (
                    <article key={item.id} className={`md-catalog-card${isPicked ? ' is-selected' : ''}`}>
                      <div className="md-catalog-thumb">
                        <img
                          src={item.thumbUrl}
                          alt={item.title}
                          loading="lazy"
                          onClick={() => onOpenLightbox({
                            src: item.imageUrl,
                            title: item.title,
                            subtitle: `${item.zone} · ${item.hairLength} · ${item.hairstyle}`,
                            pickLabel: '设为模特人像',
                            onPick: () => onSelectPortrait(portraitToSlot(item)),
                          })}
                        />
                        <div className="md-catalog-badges">
                          <span className={`md-badge${item.source === 'team' ? ' is-team' : ''}`}>
                            {item.source === 'team' ? '自有模特' : item.zone}
                          </span>
                          {(item.popular || item.featured) && (
                            <span className="md-badge">{item.popular ? '热门' : '精选'}</span>
                          )}
                        </div>
                      </div>
                      <div className="md-catalog-meta">
                        <h4 className="md-catalog-title" title={item.title}>{item.title}</h4>
                        <span className="md-catalog-sub">{item.hairLength} · {item.hairstyle}</span>
                        <div className="md-card-actions">
                          <button
                            type="button"
                            className={isPicked ? 'btn-primary btn-sm flex-1' : 'btn-ghost btn-sm flex-1'}
                            onClick={() => onSelectPortrait(portraitToSlot(item))}
                          >
                            {isPicked ? <Check size={13} /> : <Plus size={13} />}
                            <span>{isPicked ? '已选人像' : '设为人像'}</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* OWN TEAM/PERSONAL ASSETS GRID */}
            {tab === 'assets' && (
              <div className="md-catalog-grid">
                {assetsData.map(asset => {
                  const slot = assetToSlot(asset);
                  const applyToRecipe = () => {
                    if (asset.kind === 'portrait') onSelectPortrait(slot);
                    else if (asset.kind === 'costume') onSelectCostume(slot);
                    else if (asset.kind === 'pose') onSelectPose(slot);
                    else onAddExtra(slot);
                  };
                  return (
                    <article key={asset.id} className="md-catalog-card">
                      <div className="md-catalog-thumb">
                        <img
                          src={asset.thumbUrl}
                          alt={asset.name}
                          loading="lazy"
                          onClick={() => onOpenLightbox({
                            src: asset.imageUrl,
                            title: asset.name,
                            subtitle: `${ASSET_KIND_LABELS[asset.kind]} · ${asset.category || '未分类'} · ${asset.scope === 'team' ? '团队共享' : '仅本人'}`,
                            pickLabel: asset.kind === 'product' ? '加入商品参考' : `设为${ASSET_KIND_LABELS[asset.kind]}`,
                            onPick: applyToRecipe,
                          })}
                        />
                        <div className="md-catalog-badges">
                          <span className="md-badge is-team">{ASSET_KIND_LABELS[asset.kind]}</span>
                          <span className="md-badge">{asset.scope === 'team' ? '共享' : '私有'}</span>
                        </div>
                      </div>
                      <div className="md-catalog-meta">
                        <h4 className="md-catalog-title" title={asset.name}>{asset.name}</h4>
                        <span className="md-catalog-sub">
                          {asset.category || '未分类'}{asset.ownerName ? ` · ${asset.ownerName}` : ''}{asset.hasDepth ? ' · 含深度图' : ''}
                        </span>
                        <div className="md-card-actions">
                          <button type="button" className="btn-ghost btn-sm flex-1" onClick={applyToRecipe}>
                            <Sparkles size={12} />
                            <span>{asset.kind === 'product' ? '加商品图' : '加入配方'}</span>
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            title="预览大图"
                            aria-label={`预览 ${asset.name}`}
                            onClick={() => onOpenLightbox({ src: asset.imageUrl, title: asset.name, onPick: applyToRecipe })}
                          >
                            <Eye size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            title="编辑信息"
                            aria-label={`编辑 ${asset.name}`}
                            onClick={() => onEditAsset(asset)}
                          >
                            <Edit3 size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            title="删除素材"
                            aria-label={`删除 ${asset.name}`}
                            disabled={deletingId === asset.id}
                            onClick={() => void handleDeleteAsset(asset)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* PAGINATION */}
            {activeMeta.totalPages > 1 && (
              <div className="md-pagination">
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={14} />
                  <span>上一页</span>
                </button>
                <span className="text-xs text-[var(--fg-muted)]">第 {page} / {activeMeta.totalPages} 页</span>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={page >= activeMeta.totalPages || loading}
                  onClick={() => setPage(p => Math.min(activeMeta.totalPages, p + 1))}
                >
                  <span>下一页</span>
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
