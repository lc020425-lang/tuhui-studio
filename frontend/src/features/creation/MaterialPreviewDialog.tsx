import { useEffect, useRef, useState } from 'react';
import { Button, Dialog } from '../../components/studio-ui';
import { getAsset } from '../assets/api';
import { AssetImage } from '../assets/blob';
import type { AssetVersionDTO } from '../assets/types';
import { assetError, bytesLabel } from '../assets/validation';
import { useCreationScope } from './scope';
import type { MaterialInput } from './types';
import { Notice } from './ui';
import styles from './creation.module.css';

/** Read-only, exact-reference lookup; snapshot paths are never rendered or fetched directly. */
export function MaterialPreviewDialog({ identity, assetId, reference, available, onClose }: {
  identity: string; assetId: string; reference: MaterialInput; available: boolean; onClose: () => void;
}) {
  const scope = useCreationScope(identity); const closeRef = useRef<HTMLButtonElement>(null);
  const [version, setVersion] = useState<AssetVersionDTO | null>(null);
  const [error, setError] = useState(''); const [reload, setReload] = useState(0);
  useEffect(() => {
    setVersion(null); setError('');
    if (!available || !assetId) return;
    const request = scope.begin();
    void getAsset(assetId, request.signal).then(asset => {
      if (!request.current()) return;
      const exact = asset.id === assetId ? asset.versions.find(item => item.id === reference.assetVersionId && item.assetId === assetId) : undefined;
      if (!exact) { setError('引用的确切版本当前不可读取，不会以最新版本替代。'); return; }
      setVersion(exact);
    }).catch(e => { if (request.current()) { setVersion(null); setError(assetError(e)); } }).finally(request.finish);
    return request.abort;
  }, [scope, assetId, reference.assetVersionId, available, reload]);
  const close = () => { scope.invalidate(); onClose(); };
  return <Dialog open onOpenChange={open => { if (!open) close(); }} title="素材引用预览" description="只读取本次引用的确切版本；预览不会保存或更改需求、产品事实、用途。" size="lg" initialFocusRef={closeRef}
    footer={<Button ref={closeRef} variant="secondary" onClick={close}>关闭预览</Button>}>
    <div className={styles.stack}>
      {!available ? <Notice error>此素材已不可用，不能读取预览。</Notice> : error ? <Notice error>{error}<Button variant="secondary" onClick={() => setReload(value => value + 1)}>重新读取预览</Button></Notice>
        : version ? <><h3>{version.name} · 版本 {version.number}</h3><AssetImage version={version} scope={scope} label={`${version.name} · 版本 ${version.number}`} /><p>{version.width} × {version.height} · {bytesLabel(version.bytes)}</p></>
          : <p role="status">正在授权读取引用版本…</p>}
      <code className={styles.code}>引用版本 ID：{reference.assetVersionId}</code>
      <p>本次用途：{reference.role === 'product-subject' ? '产品主体（事实基准）' : reference.role === 'product-detail' ? '产品细节（局部补充）' : '场景参考（不是产品事实）'}</p>
      <p>{reference.description || '未填写用途说明'}</p>
    </div>
  </Dialog>;
}
