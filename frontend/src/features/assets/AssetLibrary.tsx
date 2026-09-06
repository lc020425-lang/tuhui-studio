import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Images, Plus, RefreshCw, Search } from 'lucide-react';
import { Button, EmptyState, ErrorState, Input, LoadingState, StudioUiScope } from '../../components/studio-ui';
import { listAssets } from './api';
import { AssetDetails } from './AssetDetails';
import { AssetEditor } from './AssetEditor';
import { AssetImage } from './blob';
import { useAssetRequestScope, type AssetActor } from './session';
import type { AssetListDTO } from './types';
import { assetError, unavailable } from './validation';
import styles from './assets.module.css';

export interface AssetLibraryProps { actor: AssetActor; canUseGallery: boolean }
export function AssetLibrary({ actor, canUseGallery }: AssetLibraryProps) {
  const scope = useAssetRequestScope(actor);
  const [searchText, setSearchText] = useState('');
  const [query, setQuery] = useState({ search: '', page: 1, pageSize: 20 });
  const [refresh, setRefresh] = useState(0);
  const [list, setList] = useState<{ key: string; data: AssetListDTO }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const uploadOpener = useRef<HTMLElement | null>(null);
  const detailOpener = useRef<HTMLElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const queryKey = JSON.stringify(query);
  const reload = () => setRefresh(value => value + 1);
  useEffect(() => {
    const online = () => { if (scope.isCurrent()) setRefresh(value => value + 1); };
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [scope]);
  useEffect(() => {
    const request = scope.begin(); setLoading(true); setError(undefined);
    if (request.current()) void listAssets(query, request.signal).then(data => {
      if (request.current()) setList({ key: queryKey, data });
    }).catch(reason => {
      if (!request.current()) return;
      setError(assetError(reason)); if (unavailable(reason)) setList(undefined);
    }).finally(() => { if (request.current()) setLoading(false); request.finish(); });
    return request.abort;
  }, [scope, queryKey, refresh]);
  const current = list?.key === queryKey ? list.data : undefined;
  return <StudioUiScope className={styles.page}>
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>ASSET LIBRARY</p><h1>正式素材库</h1><p className={styles.description}>持久保存的产品素材与文件版本。历史图片不会自动转为正式素材。</p></div>
      <div className={styles.headerActions}>
        {canUseGallery && <Link className={styles.historyLink} to="/gallery">查看历史图库</Link>}
        <Button onClick={event => { uploadOpener.current = event.currentTarget; setUploadOpen(true); }}><Plus size={16} aria-hidden="true" />上传素材</Button>
      </div>
    </header>
    <form className={styles.toolbar} onSubmit={event => { event.preventDefault(); setSelected(null); setNotice(''); setQuery({ ...query, search: searchText.trim(), page: 1 }); reload(); }}>
      <Input label="搜索素材" type="search" value={searchText} onChange={event => setSearchText(event.target.value)} maxLength={200} placeholder="输入名称或说明，按回车搜索" />
      <Button type="submit" variant="secondary"><Search size={16} aria-hidden="true" />搜索</Button>
      <Button ref={refreshButton} variant="ghost" onClick={reload}><RefreshCw size={16} aria-hidden="true" />刷新列表</Button>
    </form>
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    {loading && <LoadingState label={current?.items.length ? '正在刷新素材列表' : '正在加载素材列表'} />}
    {error && <ErrorState title="无法加载素材" description={`${error}${current?.items.length ? ' 当前保留上次读取的列表，请刷新核对。' : ''}`} onRetry={reload} />}
    {!loading && !error && current?.items.length === 0 && <EmptyState title="暂无正式素材" description={query.search ? '没有匹配的素材，请更换搜索条件。' : '上传产品事实图后，它会以独立资产和版本保存。'} />}
    <div className={styles.grid} aria-label="正式素材列表">
      {current?.items.map(asset => {
        const latest = [...asset.versions].sort((a, b) => b.number - a.number)[0];
        return <article key={asset.id} className={styles.card}>
          {latest ? <AssetImage version={latest} scope={scope} label={`${asset.name}预览`} /> : <div className={styles.imagePlaceholder}><Images aria-hidden="true" />暂无文件版本</div>}
          <div className={styles.cardBody}>
            <h2>{asset.name}</h2><p>{asset.description || '暂无说明'}</p>
            <div className={styles.badges}><span>{asset.visibility === 'private' ? '私有' : '内部共享'}</span>{latest && <span>v{latest.number} · {latest.width} × {latest.height}</span>}</div>
            <Button variant="secondary" aria-label={`查看${asset.name}`} onClick={event => { detailOpener.current = event.currentTarget; setSelected(asset.id); }}>查看素材</Button>
          </div>
        </article>;
      })}
    </div>
    <nav className={styles.pagination} aria-label="素材分页">
      <Button variant="secondary" disabled={loading || query.page <= 1} onClick={() => { setSelected(null); setQuery(current => ({ ...current, page: current.page - 1 })); }}>上一页</Button>
      <span>第 {query.page} 页{current ? ` · 本页 ${current.items.length} 项` : ''}</span>
      <Button variant="secondary" disabled={loading || !!error || !current?.hasMore} onClick={() => { setSelected(null); setQuery(current => ({ ...current, page: current.page + 1 })); }}>下一页</Button>
    </nav>
    {uploadOpen && <AssetEditor mode="create" scope={scope} returnFocusRef={uploadOpener} onClose={() => setUploadOpen(false)} onSaved={asset => {
      setUploadOpen(false); setSearchText(''); setQuery({ search: '', page: 1, pageSize: 20 }); setNotice(`已保存素材“${asset.name}”。`); reload();
    }} />}
    {selected && <AssetDetails key={selected} id={selected} ownerId={actor.userId} scope={scope} refreshKey={refresh} returnFocusRef={detailOpener}
      onClose={() => setSelected(null)} onChanged={reload} onRecycled={() => {
        detailOpener.current = refreshButton.current; setSelected(null); setNotice('素材已回收，文件与历史版本保留。'); reload();
      }} />}
  </StudioUiScope>;
}
