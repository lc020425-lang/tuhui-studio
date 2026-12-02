import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  Check,
  Film,
  Gem,
  LoaderCircle,
  Minimize2,
  Package,
  Pin,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useUserStore } from '../../store';
import {
  dispatchTrayInject,
  subscribeAssetTrayOpen,
  useAssetTray,
  type TrayAssetItem,
} from '../../services/assetTray';
import { handOffAsset } from '../../services/assetHandoff';
import { toReferenceDataUrl } from '../../services/referenceImages';

const INJECTABLE_PATHS = new Set([
  '/workspace',
  '/gemini-studio',
  '/video',
  '/mask-edit',
  '/canvas',
  '/model-design',
  '/image-compress',
  '/agent',
]);

export function GlobalAssetTray({
  open,
  canvasEnabled,
  onOpenChange,
}: {
  open: boolean;
  canvasEnabled: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const { items, unpin, clear } = useAssetTray();
  const userId = useUserStore(state => state.userId);
  const location = useLocation();
  const navigate = useNavigate();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => subscribeAssetTrayOpen(next => onOpenChange(next)), [onOpenChange]);

  const validSelectedIds = useMemo(
    () => selectedIds.filter(id => items.some(item => item.id === id)),
    [items, selectedIds],
  );

  const activeSelection = useMemo<TrayAssetItem[]>(() => {
    if (validSelectedIds.length > 0) {
      return validSelectedIds
        .map(id => items.find(entry => entry.id === id))
        .filter((entry): entry is TrayAssetItem => Boolean(entry));
    }
    return items.slice(0, 1);
  }, [items, validSelectedIds]);

  const selectedImageItems = useMemo(
    () => activeSelection.filter(item => item.kind === 'image'),
    [activeSelection],
  );

  const toggleSelect = (id: string) => {
    setSelectedIds(current => (current.includes(id) ? current.filter(x => x !== id) : [...current, id]));
  };

  const canInjectCurrentPage = INJECTABLE_PATHS.has(location.pathname) && activeSelection.length > 0;

  const injectIntoActiveStudio = () => {
    if (!activeSelection.length) return;
    dispatchTrayInject(activeSelection);
    toast.success(`已将 ${activeSelection.length} 项托盘素材直接填入当前工坊`);
  };

  const sendToStudio = async (target: 'gemini-studio' | 'video' | 'workspace' | 'compress') => {
    if (!userId || busy) return;
    if (!selectedImageItems.length) {
      const videoItem = activeSelection.find(item => item.kind === 'video');
      if (target === 'video' && videoItem) {
        handOffAsset(userId, 'video', {
          imageDataUrl: '',
          videoUrl: videoItem.url,
          videoMode: 'extend',
          prompt: videoItem.prompt,
          width: videoItem.width,
          height: videoItem.height,
        });
        navigate('/video');
        return;
      }
      toast.error('请先在托盘中选择至少 1 张图片素材');
      return;
    }

    setBusy(true);
    try {
      const limit = target === 'compress' ? 30 : target === 'workspace' ? 16 : 14;
      const chosen = selectedImageItems.slice(0, limit);
      const maxEdge = target === 'compress' ? Infinity : undefined;
      const dataUrls = await Promise.all(
        chosen.map(entry => toReferenceDataUrl(entry.url, maxEdge !== undefined ? { maxEdge } : undefined)),
      );
      const videoMode = dataUrls.length === 1 ? 'image' : dataUrls.length === 2 ? 'first_last' : 'reference';
      handOffAsset(userId, target, {
        imageDataUrl: dataUrls[0],
        imageDataUrls: dataUrls,
        ...(target === 'video' ? { videoMode } : {}),
        prompt: chosen[0].prompt,
        width: chosen[0].width,
        height: chosen[0].height,
      });
      const path =
        target === 'video'
          ? '/video'
          : target === 'gemini-studio'
            ? '/gemini-studio'
            : target === 'compress'
              ? '/image-compress'
              : '/workspace';
      if (location.pathname === path) {
        dispatchTrayInject(chosen);
        toast.success(`已将 ${chosen.length} 张素材直接填入当前工坊`);
      } else {
        navigate(path, { state: { assetSource: { prompt: chosen[0].prompt } } });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '托盘素材准备失败');
    } finally {
      setBusy(false);
    }
  };

  const sendToCanvasBoard = () => {
    if (!activeSelection.length) return;
    const key = `tuhui:inspiration-board:v1:${userId || 'guest'}`;
    try {
      const existingRaw = localStorage.getItem(key);
      const existing = existingRaw ? (JSON.parse(existingRaw) as Array<Record<string, unknown>>) : [];
      const appended = activeSelection.map((entry, idx) => ({
        id: `ic-tray-${Date.now()}-${idx}`,
        kind: entry.kind,
        x: 80 + (idx % 3) * 268,
        y: 96 + Math.floor(idx / 3) * 244,
        width: entry.kind === 'video' ? 280 : 240,
        height: entry.kind === 'video' ? 210 : 240,
        title: (entry.prompt || entry.sourceStudio || '托盘素材').slice(0, 26),
        content: entry.prompt,
        ...(entry.kind === 'image'
          ? { imageUrl: entry.url, thumbnailUrl: entry.thumbnailUrl || entry.url }
          : { videoUrl: entry.url }),
      }));
      localStorage.setItem(key, JSON.stringify([...existing, ...appended]));
      if (location.pathname === '/canvas') {
        dispatchTrayInject(activeSelection);
      } else {
        navigate('/canvas');
      }
      toast.success(`已将 ${activeSelection.length} 项素材铺入灵感白板`);
    } catch {
      toast.error('写入灵感白板失败');
    }
  };

  if (!open) return null;

  return (
    <aside className="optical-tray" aria-label="跨工坊中转托盘">
      <header className="optical-tray-head">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="optical-tray-badge-icon">
            <Pin size={12.5} />
          </span>
          <strong className="truncate text-xs font-semibold text-[var(--fg)]">中转托盘</strong>
          <span className="studio-count-badge is-accent">{items.length}</span>
        </div>
        <div className="flex items-center gap-1">
          {items.length > 0 && (
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={() => {
                clear();
                setSelectedIds([]);
              }}
              title="清空托盘"
              aria-label="清空托盘"
            >
              <Trash2 size={13} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={() => onOpenChange(false)}
            title="收起中转托盘"
            aria-label="收起中转托盘"
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {items.length === 0 ? (
        <div className="optical-tray-empty">
          <div className="optical-tray-empty-icon">
            <Pin size={18} />
          </div>
          <p className="text-xs font-semibold text-[var(--fg)]">跨工坊素材随手暂存</p>
          <p className="text-[11.5px] leading-5 text-[var(--fg-subtle)]">
            在任一工坊出图或浏览画廊时点击「<strong>收入托盘</strong>」，即可跨页面自由组合首尾帧、14 图融合或直送白板。
          </p>
        </div>
      ) : (
        <>
          <div className="optical-tray-hint">
            <span>点按序号可按 `#1 → #2` 多选组合</span>
            {validSelectedIds.length > 0 && (
              <button type="button" className="text-link text-[11px]" onClick={() => setSelectedIds([])}>
                重置({validSelectedIds.length})
              </button>
            )}
          </div>

          <div className="optical-tray-list">
            {items.map(item => {
              const order = validSelectedIds.indexOf(item.id);
              const selected = order !== -1;
              return (
                <div
                  key={item.id}
                  className={'optical-tray-card' + (selected ? ' is-selected' : '')}
                  onClick={() => toggleSelect(item.id)}
                  role="button"
                  tabIndex={0}
                  aria-pressed={selected}
                  aria-label={`选择托盘素材 ${item.prompt || item.sourceStudio}`}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      toggleSelect(item.id);
                    }
                  }}
                >
                  <div className="optical-tray-thumb">
                    {item.kind === 'video' ? (
                      <video src={item.url} muted playsInline preload="metadata" />
                    ) : (
                      <img src={item.thumbnailUrl || item.url} alt={item.prompt || '暂存素材'} loading="lazy" />
                    )}
                    <span className={'optical-tray-order' + (selected ? ' is-on' : '')}>
                      {selected ? `#${order + 1}` : <Check size={10} />}
                    </span>
                    <span className="optical-tray-origin">{item.sourceStudio}</span>
                    <button
                      type="button"
                      className="optical-tray-remove"
                      aria-label="移出托盘"
                      title="移出托盘"
                      onClick={event => {
                        event.stopPropagation();
                        unpin(item.id);
                      }}
                    >
                      <X size={11} />
                    </button>
                  </div>
                  <p className="optical-tray-caption">{item.prompt || '无提示词素材'}</p>
                </div>
              );
            })}
          </div>

          <footer className="optical-tray-actions">
            {canInjectCurrentPage && (
              <button
                type="button"
                className="btn-primary btn-sm w-full justify-center"
                onClick={injectIntoActiveStudio}
              >
                <ArrowDownLeft size={13.5} />
                <span>填入当前工坊（{activeSelection.length}）</span>
              </button>
            )}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                className="btn-ghost btn-sm justify-center text-[11.5px]"
                disabled={busy}
                onClick={() => void sendToStudio('video')}
              >
                {busy ? <LoaderCircle size={12} className="animate-spin" /> : <Film size={12.5} />}
                <span>{selectedImageItems.length === 2 ? '首尾帧视频' : '去生视频'}</span>
              </button>
              <button
                type="button"
                className="btn-ghost btn-sm justify-center text-[11.5px]"
                disabled={busy}
                onClick={() => void sendToStudio('gemini-studio')}
              >
                <Gem size={12.5} />
                <span>Gemini 融合</span>
              </button>
              <button
                type="button"
                className="btn-ghost btn-sm justify-center text-[11.5px]"
                disabled={busy}
                onClick={() => void sendToStudio('workspace')}
              >
                <Package size={12.5} />
                <span>GPT 精修</span>
              </button>
              {canvasEnabled && (
                <button
                  type="button"
                  className="btn-ghost btn-sm justify-center text-[11.5px]"
                  onClick={sendToCanvasBoard}
                >
                  <Sparkles size={12.5} />
                  <span>送灵感白板</span>
                </button>
              )}
              <button
                type="button"
                className={`btn-ghost btn-sm justify-center text-[11.5px]${canvasEnabled ? ' col-span-2' : ''}`}
                disabled={busy}
                onClick={() => void sendToStudio('compress')}
              >
                <Minimize2 size={12.5} />
                <span>电商压缩瘦身</span>
              </button>
            </div>
          </footer>
        </>
      )}
    </aside>
  );
}
