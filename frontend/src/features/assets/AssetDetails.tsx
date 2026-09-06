import { useEffect, useRef, useState, type RefObject } from 'react';
import { Button, Dialog, Drawer, EmptyState, ErrorState, LoadingState, Select } from '../../components/studio-ui';
import { getAsset, recycleAsset } from './api';
import { AssetEditor } from './AssetEditor';
import { AssetDownload, AssetImage } from './blob';
import type { AssetRequest, AssetRequestScope } from './session';
import type { AssetDTO } from './types';
import { assetError, bytesLabel, unavailable } from './validation';
import styles from './assets.module.css';

interface AssetDetailsProps {
  id: string; ownerId: string; scope: AssetRequestScope; refreshKey: number;
  onClose: () => void; onChanged: () => void; onRecycled: () => void; returnFocusRef: RefObject<HTMLElement>;
}
export function AssetDetails({ id, ownerId, scope, refreshKey, onClose, onChanged, onRecycled, returnFocusRef }: AssetDetailsProps) {
  const [asset, setAsset] = useState<AssetDTO | null>(null);
  const [versionId, setVersionId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const [editor, setEditor] = useState<'edit' | 'version' | null>(null);
  const [confirmRecycle, setConfirmRecycle] = useState(false);
  const [recycling, setRecycling] = useState(false);
  const [recycleError, setRecycleError] = useState<string>();
  const modalOpener = useRef<HTMLElement | null>(null);
  const recycleRequest = useRef<AssetRequest | null>(null);
  useEffect(() => () => recycleRequest.current?.abort(), []);
  useEffect(() => {
    const request = scope.begin(); setLoading(true); setError(undefined);
    if (request.current()) void getAsset(id, request.signal).then(result => {
      if (!request.current()) return;
      setAsset(result);
      setVersionId(current => result.versions.some(version => version.id === current) ? current : [...result.versions].sort((a, b) => b.number - a.number)[0]?.id || '');
    }).catch(reason => {
      if (!request.current()) return;
      setError(assetError(reason));
      if (unavailable(reason)) { setAsset(null); setVersionId(''); setEditor(null); setConfirmRecycle(false); }
    }).finally(() => { if (request.current()) setLoading(false); request.finish(); });
    return request.abort;
  }, [id, scope, refreshKey, retry]);
  const versions = [...(asset?.versions || [])].sort((a, b) => b.number - a.number);
  const selected = versions.find(version => version.id === versionId);
  const canEdit = asset?.ownerId === ownerId;
  const saved = (result: AssetDTO) => {
    setAsset(result);
    if (editor === 'version') setVersionId([...result.versions].sort((a, b) => b.number - a.number)[0]?.id || '');
    setEditor(null); onChanged();
  };
  const recycle = async () => {
    if (!canEdit || recycleRequest.current || !scope.isCurrent()) return;
    const request = scope.begin(); recycleRequest.current = request;
    setRecycling(true); setRecycleError(undefined);
    try {
      await recycleAsset(id, request.signal);
      if (request.current()) onRecycled();
    } catch (reason) { if (request.current()) setRecycleError(assetError(reason, true)); }
    finally { if (request.current()) setRecycling(false); request.finish(); if (recycleRequest.current === request) recycleRequest.current = null; }
  };
  return <Drawer open onOpenChange={open => { if (!open) onClose(); }} title="素材详情" description="文件版本不可变；预览和下载均通过当前登录身份读取。" returnFocusRef={returnFocusRef}
    footer={<Button variant="ghost" onClick={onClose}>关闭详情</Button>}>
    <div className={styles.stack}>
      {loading && <LoadingState label={asset ? '正在刷新素材详情' : '正在加载素材详情'} />}
      {error && <ErrorState title="详情暂不可用" description={error} onRetry={() => setRetry(value => value + 1)} />}
      {asset && <>
        <div className={styles.detailHeading}><h2>{asset.name}</h2><span>{asset.visibility === 'private' ? '私有' : '内部共享'} · {canEdit ? '我的素材' : '共享素材'}</span></div>
        {asset.description && <p className={styles.description}>{asset.description}</p>}
        <Select label="文件版本" value={versionId} onValueChange={setVersionId} options={versions.map(version => ({ value: version.id, label: `v${version.number} · ${version.name}` }))} />
        {selected ? <>
          <AssetImage version={selected} kind="content" label={`${asset.name} · v${selected.number}`} scope={scope} refreshKey={refreshKey + retry} />
          <dl className={styles.facts}>
            <dt>版本名称</dt><dd>{selected.name}</dd><dt>版本说明</dt><dd>{selected.description || '无'}</dd>
            <dt>尺寸</dt><dd>{selected.width} × {selected.height}</dd><dt>格式 / 大小</dt><dd>{selected.mime} · {bytesLabel(selected.bytes)}</dd>
            <dt>创建时间</dt><dd>{new Date(selected.createdAt).toLocaleString()}</dd><dt>版本 ID</dt><dd>{selected.id}</dd>
          </dl>
          <AssetDownload key={selected.id} version={selected} scope={scope} />
        </> : <EmptyState title="没有可读取的文件版本" description="请刷新详情核对服务端状态。" />}
        {canEdit && <div className={styles.ownerActions}>
          <Button variant="secondary" onClick={event => { modalOpener.current = event.currentTarget; setEditor('edit'); }}>编辑信息</Button>
          <Button variant="secondary" onClick={event => { modalOpener.current = event.currentTarget; setEditor('version'); }}>添加版本</Button>
          <Button variant="danger" onClick={event => { modalOpener.current = event.currentTarget; setRecycleError(undefined); setConfirmRecycle(true); }}>回收素材</Button>
        </div>}
        {editor && canEdit && <AssetEditor mode={editor} asset={asset} scope={scope} returnFocusRef={modalOpener} onClose={() => setEditor(null)} onSaved={saved} />}
        {confirmRecycle && canEdit && <Dialog open onOpenChange={open => { if (!open) { recycleRequest.current?.abort(); recycleRequest.current = null; setConfirmRecycle(false); setRecycling(false); } }}
          title="回收素材" description="回收不会删除已有文件或版本；仍被引用时服务端会拒绝操作。" returnFocusRef={modalOpener}
          footer={<Button variant="danger" loading={recycling} onClick={() => void recycle()}>确认回收</Button>}>
          <p>确认回收“{asset.name}”？成功后它将从当前素材列表中隐藏。</p>
          {recycleError && <ErrorState title="回收未完成" description={recycleError} />}
          {recycling && <p className={styles.hint}>关闭不会撤回已经提交的请求；结果不明时请先刷新列表核对。</p>}
        </Dialog>}
      </>}
    </div>
  </Drawer>;
}
