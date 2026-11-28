import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { AlertTriangle, Copy, ExternalLink, ImageIcon, LoaderCircle, RefreshCw, Search, X } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getPromptLibrary,
  refreshPromptLibrary,
  type PromptLibraryItem,
  type PromptLibraryResponse,
} from '../../api';
import { OverlayPortal } from '../common/OverlayPortal';
import { PromptReferenceSection } from '../common/PromptReferenceSection';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { getBrowserPromptLibrary } from '../../services/promptLibraryFallback';

const PAGE_SIZE = 24;

interface PromptLibraryDialogProps {
  open: boolean;
  onClose: () => void;
  onSelect: (prompt: string) => void;
  onSelectItem?: (item: PromptLibraryItem) => void;
}

export function PromptLibraryDialog({ open, onClose, onSelect, onSelectItem }: PromptLibraryDialogProps) {
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [source, setSource] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [data, setData] = useState<PromptLibraryResponse | null>(null);
  const [items, setItems] = useState<PromptLibraryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const requestIdRef = useRef(0);
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedKeyword(keyword.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const load = useCallback(async (page: number, forceRefresh = false) => {
    const requestId = ++requestIdRef.current;
    if (page === 1) setLoading(true);
    else setLoadingMore(true);
    if (forceRefresh) setRefreshing(true);
    setError('');
    try {
      const query = { keyword: debouncedKeyword, source, tags, page, pageSize: PAGE_SIZE };
      let response: PromptLibraryResponse;
      try {
        response = forceRefresh
          ? await refreshPromptLibrary(query)
          : await getPromptLibrary(query);
        const backendCannotReachSources = response.total === 0
          && response.sources.length > 0
          && response.sources.every(item => Boolean(item.lastError));
        if (backendCannotReachSources) response = await getBrowserPromptLibrary(query, forceRefresh);
      } catch {
        response = await getBrowserPromptLibrary(query, forceRefresh);
      }
      if (requestId !== requestIdRef.current) return;
      setData(response);
      setItems(current => page === 1 ? response.items : [...current, ...response.items]);
    } catch (loadError) {
      if (requestId !== requestIdRef.current) return;
      setError(loadError instanceof Error ? loadError.message : '提示词库加载失败');
      if (page === 1) setItems([]);
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
        setRefreshing(false);
      }
    }
  }, [debouncedKeyword, source, tags]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void load(1);
    });
    return () => { cancelled = true; };
  }, [load, open]);

  useEffect(() => {
    if (!open) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [open]);

  const availableTags = useMemo(() => data?.tags.slice(0, 80) || [], [data?.tags]);
  const hasMore = Boolean(data && items.length < data.total);
  const failedSources = data?.sources.filter(item => item.lastError) || [];

  const toggleTag = (tag: string) => {
    setTags(current => current.includes(tag)
      ? current.filter(item => item !== tag)
      : [...current, tag]);
  };

  const copyPrompt = async (prompt: string) => {
    try {
      await navigator.clipboard.writeText(prompt);
      toast.success('提示词已复制');
    } catch {
      toast.error('复制失败，请手动选择文本');
    }
  };

  const applyPrompt = (item: PromptLibraryItem) => {
    const prompt = item.prompt;
    const normalized = prompt.length > 32_000 ? prompt.slice(0, 32_000) : prompt;
    onSelect(normalized);
    onSelectItem?.({ ...item, prompt: normalized });
    onClose();
    if (normalized.length !== prompt.length) toast('提示词超过 32000 字符，已按工作台限制截取');
    else if (item.imageMode === 'edit') toast.success('已填入提示词（该模板建议配合上传参考图使用）');
    else toast.success('已填入提示词');
  };

  if (!open) return null;

  return (
    <OverlayPortal>
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className={'fixed inset-0 z-[110] flex items-center justify-center bg-black/55 p-3 backdrop-blur-sm sm:p-6'}
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={dialogRef}
        role={'dialog'}
        aria-modal={'true'}
        aria-labelledby={'prompt-library-title'}
        tabIndex={-1}
        initial={{ opacity: 0, y: 14, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.985 }}
        className={'flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border bg-[var(--theme-panel)] shadow-2xl outline-none'}
        style={{ borderColor: 'var(--theme-border)' }}
      >
        <header className={'flex shrink-0 items-center gap-3 border-b px-4 py-3.5 sm:px-6'} style={{ borderColor: 'var(--theme-border)' }}>
          <div className={'min-w-0 flex-1'}>
            <div className={'flex items-center gap-2'}>
              <h2 id={'prompt-library-title'} className={'text-base font-semibold'} style={{ color: 'var(--theme-text)' }}>提示词库</h2>
              {data?.total !== undefined && data.total > 0 && (
                <span className={'inline-flex items-center rounded-full border border-[var(--theme-border)] bg-[var(--theme-panel-strong)] px-2 py-0.5 text-[11px] font-medium tabular'} style={{ color: 'var(--theme-text-muted)' }}>
                  {data.total} 条
                </span>
              )}
            </div>
            <p className={'mt-0.5 text-xs'} style={{ color: 'var(--theme-text-subtle)' }}>从公开提示词仓库拉取并缓存，选择后直接填入工作台</p>
          </div>
          <button
            type={'button'}
            onClick={() => void load(1, true)}
            disabled={refreshing}
            className={'app-icon-button rounded-full'}
            aria-label={'刷新全部提示词源'}
            title={'刷新全部提示词源'}
          >
            <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
          </button>
          <button type={'button'} onClick={onClose} className={'app-icon-button rounded-full'} aria-label={'关闭提示词库'} title={'关闭'}>
            <X size={17} />
          </button>
        </header>

        <div className={'shrink-0 space-y-3 border-b px-4 py-3.5 sm:px-6'} style={{ borderColor: 'var(--theme-border)' }}>
          <div className={'relative flex items-center'}>
            <Search size={15} className={'pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2'} style={{ color: 'var(--theme-text-subtle)' }} />
            <input
              className={'input-field rounded-full py-2 pl-9 pr-9 text-sm'}
              value={keyword}
              onChange={event => setKeyword(event.target.value)}
              placeholder={'搜索标题、提示词、标签或作者'}
              aria-label={'搜索提示词库'}
            />
            {keyword && (
              <button
                type={'button'}
                onClick={() => setKeyword('')}
                className={'absolute right-2 flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-black/5 dark:hover:bg-white/10'}
                style={{ color: 'var(--theme-text-subtle)' }}
                aria-label={'清空关键词'}
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div className={'flex gap-2 overflow-x-auto pb-0.5'}>
            <FilterButton active={!source} onClick={() => setSource('')}>全部来源</FilterButton>
            {data?.sources.map(item => (
              <FilterButton key={item.id} active={source === item.id} onClick={() => setSource(item.id)}>
                {item.name} · {item.count}
              </FilterButton>
            ))}
          </div>

          {availableTags.length > 0 && (
            <div className={'flex max-h-20 flex-wrap gap-1.5 overflow-y-auto'}>
              {availableTags.map(tag => (
                <button
                  key={tag}
                  type={'button'}
                  onClick={() => toggleTag(tag)}
                  className={'rounded-full border px-2.5 py-1 text-[11px] transition-colors'}
                  style={tags.includes(tag)
                    ? { borderColor: 'var(--theme-primary)', background: 'color-mix(in srgb, var(--theme-primary) 12%, var(--theme-panel))', color: 'var(--theme-primary)', fontWeight: 600 }
                    : { borderColor: 'var(--theme-border)', color: 'var(--theme-text-muted)' }}
                >
                  {tag}
                </button>
              ))}
            </div>
          )}

          {data?.partial && (
            <div className={'flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs text-amber-700 dark:text-amber-300'}>
              <AlertTriangle size={14} className={'mt-0.5 shrink-0'} />
              <span>{failedSources.length} 个来源暂时拉取失败，当前继续展示其他来源或已有缓存。</span>
            </div>
          )}
        </div>
        <main className={'min-h-0 flex-1 overflow-y-auto bg-[var(--bg-inset)] p-4 sm:p-6'}>
          <PromptReferenceSection className="mb-5 rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-panel)] p-4 shadow-xs" />
          {loading ? (
            <div className={'flex min-h-64 items-center justify-center gap-2 text-sm'} style={{ color: 'var(--theme-text-muted)' }}>
              <LoaderCircle size={18} className={'animate-spin'} />正在拉取提示词库…
            </div>
          ) : error ? (
            <div className={'flex min-h-64 flex-col items-center justify-center gap-3 text-center'}>
              <AlertTriangle size={26} className={'text-amber-500'} />
              <p className={'max-w-xl text-sm'} style={{ color: 'var(--theme-text-muted)' }}>{error}</p>
              <button type={'button'} onClick={() => void load(1)} className={'btn-ghost px-4 py-2 text-xs'}>重新加载</button>
            </div>
          ) : items.length === 0 ? (
            <div className={'flex min-h-64 flex-col items-center justify-center gap-2 text-center'} style={{ color: 'var(--theme-text-subtle)' }}>
              <Search size={28} />
              <p className={'text-sm'}>没有找到匹配的提示词</p>
            </div>
          ) : (
            <>
              <div className={'mb-3 flex items-center justify-between gap-3 text-xs'} style={{ color: 'var(--theme-text-subtle)' }}>
                <span>共 {data?.total || items.length} 条</span>
                <span>{data?.sources.filter(item => item.count > 0).length || 0} 个可用来源</span>
              </div>
              <div className={'grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'}>
                {items.map(item => (
                  <PromptCard
                    key={`${item.sourceId}:${item.id}`}
                    item={item}
                    onUse={() => applyPrompt(item)}
                    onCopy={() => void copyPrompt(item.prompt)}
                  />
                ))}
              </div>
              {hasMore && (
                <div className={'flex justify-center pt-5'}>
                  <button
                    type={'button'}
                    onClick={() => void load((data?.page || 1) + 1)}
                    disabled={loadingMore}
                    className={'btn-ghost flex items-center gap-2 px-5 py-2 text-xs'}
                  >
                    {loadingMore && <LoaderCircle size={14} className={'animate-spin'} />}
                    加载更多
                  </button>
                </div>
              )}
            </>
          )}
        </main>
      </motion.div>
    </motion.div>
    </OverlayPortal>
  );
}

function FilterButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type={'button'}
      onClick={onClick}
      className={'shrink-0 rounded-full border px-3.5 py-1.5 text-xs transition-colors'}
      style={active
        ? { borderColor: 'var(--theme-primary)', background: 'color-mix(in srgb, var(--theme-primary) 10%, var(--theme-panel))', color: 'var(--theme-primary)', fontWeight: 600 }
        : { borderColor: 'var(--theme-border)', color: 'var(--theme-text-muted)' }}
    >
      {children}
    </button>
  );
}

function PromptCard({ item, onUse, onCopy }: { item: PromptLibraryItem; onUse: () => void; onCopy: () => void }) {
  return (
    <article className={'flex min-h-80 flex-col overflow-hidden rounded-2xl border bg-[var(--theme-panel)] transition-all hover:-translate-y-0.5 hover:shadow-md'} style={{ borderColor: 'var(--theme-border)' }}>
      <div className={'relative h-36 shrink-0 overflow-hidden bg-black/5'}>
        {item.coverUrl ? (
          <img
            src={item.coverUrl}
            alt={''}
            loading={'lazy'}
            referrerPolicy={'no-referrer'}
            className={'h-full w-full object-cover'}
          />
        ) : (
          <div className={'flex h-full items-center justify-center'} style={{ color: 'var(--theme-text-faint)' }}><ImageIcon size={28} /></div>
        )}
        <span className={'absolute left-2.5 top-2.5 max-w-[calc(100%-1.25rem)] truncate rounded-full bg-black/65 px-2.5 py-0.5 text-[10.5px] text-white/95 backdrop-blur-xs'}>{item.category}</span>
        {(item.imageMode || item.imageSize) && (
          <span className={'absolute bottom-2.5 right-2.5 flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10.5px] text-white/95 backdrop-blur-xs'}>
            {item.imageMode === 'edit' ? '图生图' : item.imageMode === 'generate' ? '文生图' : ''}
            {item.imageMode && item.imageSize ? ' · ' : ''}
            {item.imageSize || ''}
          </span>
        )}
      </div>
      <div className={'flex min-h-0 flex-1 flex-col p-3.5'}>
        <div className={'flex items-start gap-2'}>
          <h3 className={'line-clamp-2 min-w-0 flex-1 text-sm font-semibold leading-5'} style={{ color: 'var(--theme-text)' }}>{item.title}</h3>
          {item.sourceUrl && (
            <a
              href={item.sourceUrl}
              target={'_blank'}
              rel={'noreferrer'}
              className={'shrink-0 text-[var(--theme-text-subtle)] hover:text-[var(--theme-primary)]'}
              aria-label={`打开${item.title}来源`}
              title={'打开来源'}
            >
              <ExternalLink size={13} />
            </a>
          )}
        </div>
        <p className={'mt-2 line-clamp-4 whitespace-pre-line text-xs leading-5'} style={{ color: 'var(--theme-text-muted)' }}>{item.prompt}</p>
        <div className={'mt-2.5 flex max-h-12 flex-wrap gap-1 overflow-hidden'}>
          {item.tags.slice(0, 5).map(tag => (
            <span key={tag} className={'rounded-full bg-black/[0.04] px-2 py-0.5 text-[10px] dark:bg-white/[0.06]'} style={{ color: 'var(--theme-text-subtle)' }}>{tag}</span>
          ))}
        </div>
        <div className={'mt-auto flex gap-2 pt-3'}>
          <button type={'button'} onClick={onUse} className={'btn-primary flex min-h-8 flex-1 items-center justify-center rounded-full px-3 py-1.5 text-xs'}>使用提示词</button>
          <button
            type={'button'}
            onClick={onCopy}
            className={'app-icon-button h-8 w-8 rounded-full border'}
            style={{ borderColor: 'var(--theme-border)' }}
            aria-label={`复制${item.title}提示词`}
            title={'复制提示词'}
          >
            <Copy size={13} />
          </button>
        </div>
      </div>
    </article>
  );
}
