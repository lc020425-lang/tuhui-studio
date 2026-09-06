import {useCreationDialogDirty} from './dirtyRegistry';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, Input, Textarea } from '../../components/studio-ui';
import { getAsset, listAssets, uploadAsset } from '../assets/api';
import { AssetImage } from '../assets/blob';
import type { AssetDTO, AssetVersionDTO } from '../assets/types';
import { assetError, bytesLabel, fileError, responseStatus, textError } from '../assets/validation';
import { useUserStore } from '../../store';
import { useCreationScope, type CreationScope } from './scope';
import type { MaterialInput, ReferenceRole } from './types';
import { Choice, Notice, useDiscardGuard } from './ui';
import styles from './creation.module.css';
export function AssetPicker({ identity, projectId, selectedIds, onClose, onChoose }: { identity: string; projectId: string; selectedIds: string[]; onClose: () => void; onChoose: (input: MaterialInput, version: AssetVersionDTO) => void }) {
  const scope = useCreationScope(identity); const guard = useDiscardGuard(); const uploadAllowed = useUserStore(s => s.roles.includes('admin') || s.permissions?.canUseWorkspace === true || s.permissions?.canUseGallery === true);
  const [search, setSearch] = useState(''); const [query, setQuery] = useState({ search: '', page: 1, refresh: 0 });
  const [items, setItems] = useState<AssetDTO[]>([]); const [hasMore, setHasMore] = useState(false); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [role, setRole] = useState<ReferenceRole>('product-subject'); const [description, setDescription] = useState('');
  const [file, setFile] = useState<File | null>(null); const [name, setName] = useState(''); const [libraryDescription, setLibraryDescription] = useState(''); const [visibility, setVisibility] = useState<'private' | 'internal'>('private');
  const [uploading, setUploading] = useState(false); const [uncertain, setUncertain] = useState(false); const uploadLock = useRef(false); const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const request = scope.begin(); setLoading(true); setError(''); setItems([]);
    void listAssets({ page: query.page, pageSize: 20, search: query.search || undefined }, request.signal).then(data => { if (request.current()) { setItems(data.items); setHasMore(data.hasMore); } }).catch(e => { if (request.current()) setError(assetError(e)); }).finally(() => { request.finish(); if (request.current()) setLoading(false); });
    return request.abort;
  }, [scope, query]);
  const dialogDirty=!!file||!!name||!!description||!!libraryDescription||role!=='product-subject'||visibility!=='private'||uploading||uncertain;
  const clearDialogDirty=useCreationDialogDirty(dialogDirty,scope);
  const close = () => guard.request(dialogDirty, () => { clearDialogDirty(); scope.invalidate(); onClose(); });
  const choose = (version: AssetVersionDTO) => { if (!scope.isCurrent() || uploading) return; clearDialogDirty(); onChoose({ assetVersionId: version.id, role, description }, version); scope.invalidate(); };
  const upload = async () => {
    if (uploadLock.current || uncertain || !scope.isCurrent() || !uploadAllowed) return;
    const problem = fileError(file) || textError(name, libraryDescription, true);
    if (problem) { setError(problem); return; }
    const request = scope.begin(); uploadLock.current = true; setUploading(true); setError('');
    try {
      const asset = await uploadAsset({ name: name.trim(), description: libraryDescription, visibility, projectId }, file!, request.signal);
      if (!request.current()) return;
      const version = asset.versions[0];
      if (!version || version.assetId !== asset.id) { setUncertain(true); setError('上传返回的素材版本不完整，请刷新列表核对，勿重复上传。'); return; }
      clearDialogDirty(); onChoose({ assetVersionId: version.id, role, description }, version); scope.invalidate();
    } catch (e) { if (request.current()) { setError(assetError(e, true)); if (!responseStatus(e) || responseStatus(e)! >= 500) setUncertain(true); } }
    finally { request.finish(); if (request.current()) { setUploading(false); uploadLock.current = false; } }
  };
  return <><Dialog open onOpenChange={open => { if (!open) close(); }} title="选择正式素材版本" description="引用具体素材版本，不保存临时链接或图片内容。默认角色为产品主体，请按本次用途调整。" size="lg" initialFocusRef={searchRef}
    footer={<Button variant="secondary" onClick={close}>关闭素材选择器</Button>}>
    <div className={styles.stack}>
      <Choice label="本次用途角色" value={role} disabled={uploading} onChange={e => setRole(e.target.value as ReferenceRole)}><option value="product-subject">产品主体（事实基准）</option><option value="product-detail">产品细节（局部补充）</option><option value="scene-reference">场景参考（不是产品事实）</option></Choice>
      <Textarea label="本次用途说明" maxLength={1000} value={description} disabled={uploading} onChange={e => setDescription(e.target.value)} description="这是本次创作用途，独立于素材库说明；保存时由服务器建立不可变引用。" />
      <form className={styles.row} onSubmit={event => { event.preventDefault(); setQuery(q => ({ search: search.trim(), page: 1, refresh: q.refresh + 1 })); }}><Input ref={searchRef} label="搜索素材" value={search} disabled={uploading} maxLength={200} onChange={e => setSearch(e.target.value)} /><Button type="submit" variant="secondary" disabled={uploading}>搜索</Button></form>
      {error && <Notice error>{error}</Notice>}{loading && <p role="status">正在读取素材列表…</p>}
      <div className={styles.grid}>{items.map(asset => <AssetChoice key={`${asset.id}/${query.page}/${query.refresh}`} asset={asset} scope={scope} disabled={uploading} selectedIds={selectedIds} choose={choose} />)}</div>
      {!loading && !items.length && !error && <Notice>本页没有可引用素材，可以搜索其他名称或上传正式素材。</Notice>}
      <nav className={styles.row} aria-label="素材分页"><Button variant="secondary" disabled={loading || uploading || query.page <= 1} onClick={() => setQuery(q => ({ ...q, page: q.page - 1 }))}>上一页素材</Button><span>第 {query.page} 页</span><Button variant="secondary" disabled={loading || uploading || !hasMore || query.page >= 100000} onClick={() => setQuery(q => ({ ...q, page: q.page + 1 }))}>下一页素材</Button><Button variant="secondary" disabled={loading || uploading} onClick={() => setQuery(q => ({ ...q, refresh: q.refresh + 1 }))}>刷新素材列表核对</Button></nav>
      {uploadAllowed ? <section className={`${styles.card} ${styles.stack}`}><h3>上传正式素材并引用</h3><p className={styles.muted}>PNG、JPEG、WebP，单张不超过 5 MiB。上传创建真实资产，即使关闭等待也可能已完成；不自动重试。</p>
        <Input label="上传图片文件" type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading || uncertain} onChange={e => { const next = e.target.files?.[0] || null; setFile(next); if (next) setName(next.name.replace(/\.[^.]+$/, '')); setError(fileError(next) || ''); }} />
        <Input label="上传素材名称" value={name} maxLength={200} disabled={uploading || uncertain} onChange={e => setName(e.target.value)} />
        <Textarea label="素材库说明" value={libraryDescription} maxLength={4000} disabled={uploading || uncertain} onChange={e => setLibraryDescription(e.target.value)} />
        <Choice label="上传素材可见范围" value={visibility} disabled={uploading || uncertain} onChange={e => setVisibility(e.target.value as typeof visibility)}><option value="private">仅自己与管理员</option><option value="internal">团队内部</option></Choice>
        <Button loading={uploading} disabled={uncertain} onClick={() => void upload()}>上传并引用</Button>
        {uncertain && <Notice>上传结果尚未确认。请刷新上方素材列表核对并选择已上传版本，不要重复提交。</Notice>}
      </section> : <Notice>当前账号没有上传权限，仍可引用可读的正式素材。</Notice>}
    </div>
  </Dialog>{guard.dialog}</>;
}
function AssetChoice({ asset, scope, disabled, selectedIds, choose }: { asset: AssetDTO; scope: CreationScope; disabled: boolean; selectedIds: string[]; choose: (version: AssetVersionDTO) => void }) {
  const regionId = useId();
  // List DTOs intentionally contain ONLY the newest version. It is a summary, never a version inventory.
  const [versionId, setVersionId] = useState(asset.versions[0]?.id || '');
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<AssetDTO | null>(null);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'error' | 'denied'>('idle');
  const [error, setError] = useState('');
  const pending = useRef<ReturnType<CreationScope['begin']> | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, [scope, asset.id]);
  const readVersions = async () => {
    if (!scope.isCurrent() || disabled) return;
    pending.current?.abort(); const request = scope.begin(); pending.current = request;
    setExpanded(true); setDetail(null); setPhase('loading'); setError('');
    try {
      const data = await getAsset(asset.id, request.signal);
      if (!request.current() || pending.current !== request) return;
      if (data.id !== asset.id || data.versions.some(version => version.assetId !== asset.id)) throw new Error('asset-detail-mismatch');
      setDetail(data); setPhase('ready');
      // Keep the exact selected ID, even if it is no longer returned. Only the user may change versions.
    } catch (e) {
      if (request.current() && pending.current === request) {
        setDetail(null);
        if ([401, 403, 404, 410].includes(responseStatus(e) || 0)) {
          setVersionId(''); setPhase('denied'); setError('素材版本当前不可读取，请重新核对权限；不会回退到旧列表版本。');
        } else { setPhase('error'); setError(assetError(e)); }
      }
    } finally { request.finish(); }
  };
  const collapse = () => {
    pending.current?.abort(); pending.current = null;
    setExpanded(false); setDetail(null); if (phase !== 'denied') setPhase('idle');
  };
  const version = phase === 'ready' ? detail?.versions.find(item => item.id === versionId && item.assetId === asset.id) : undefined;
  const name = phase === 'denied' ? '不可用素材' : detail?.name || asset.name;
  return <article className={styles.card}>
    <h3>{name}</h3>{phase !== 'denied' && <p className={styles.muted}>{asset.description}</p>}
    <Button variant="secondary" aria-expanded={expanded} aria-controls={regionId} disabled={disabled}
      onClick={() => { if (expanded) collapse(); else void readVersions(); }}>
      {expanded ? '收起版本与预览' : `查看版本与预览：${name}`}
    </Button>
    {expanded && <div id={regionId} className={styles.stack}>
      {phase === 'loading' && <p role="status">正在读取授权版本列表…</p>}
      {error && <Notice error>{error}</Notice>}
      {phase === 'ready' && <>
        <Choice label={`${asset.name}的素材版本`} value={version ? versionId : ''} disabled={disabled} onChange={e => setVersionId(e.target.value)}>
          {!version && <option value="">请选择可读版本</option>}
          {detail?.versions.map(item => <option key={item.id} value={item.id}>版本 {item.number} · {item.name}</option>)}
        </Choice>
        {!version && <Notice error>先前选择的版本未出现在可读详情，请明确选择版本；不会自动替换。</Notice>}
        {version && <>
          <div className={styles.preview}><AssetImage version={version} scope={scope} label={`${name} · 版本 ${version.number}`} /></div>
          <p className={styles.muted}>{version.width} × {version.height} · {bytesLabel(version.bytes)}</p>
          <code className={styles.code}>{version.id}</code>
        </>}
      </>}
      <Button variant="secondary" disabled={disabled || phase === 'loading'} onClick={() => void readVersions()}>重新读取版本</Button>
    </div>}
    {selectedIds.includes(versionId) && <Notice>此版本已引用，请在资料中调整它的用途，不可重复添加。</Notice>}
    <Button disabled={disabled || !expanded || !version || selectedIds.includes(versionId)} onClick={() => { if (scope.isCurrent() && version) choose(version); }}>引用此版本</Button>
  </article>;
}
