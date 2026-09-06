import { useEffect, useRef, useState } from 'react';
import { Button, ErrorState } from '../../components/studio-ui';
import { getAssetBlob } from './api';
import type { AssetRequest, AssetRequestScope } from './session';
import type { AssetVersionDTO } from './types';
import { assetError } from './validation';
import styles from './assets.module.css';

interface AssetImageProps {
  version: AssetVersionDTO;
  kind?: 'preview' | 'content';
  label: string;
  scope: AssetRequestScope;
  refreshKey?: number;
}
export function AssetImage({ version, kind = 'preview', label, scope, refreshKey = 0 }: AssetImageProps) {
  const [retry, setRetry] = useState(0);
  const key = `${version.assetId}/${version.id}/${kind}/${refreshKey}/${retry}`;
  const [view, setView] = useState<{ key: string; url?: string; error?: string }>({ key: '' });
  useEffect(() => {
    const request = scope.begin();
    let objectUrl: string | undefined;
    setView({ key });
    if (request.current()) void getAssetBlob(version, kind, request.signal).then(blob => {
      if (!request.current()) return;
      objectUrl = URL.createObjectURL(blob);
      setView({ key, url: objectUrl });
    }).catch(error => { if (request.current()) setView({ key, error: assetError(error) }); }).finally(request.finish);
    return () => { request.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [key, scope, version.assetId, version.id, version.previewPath, version.contentPath, kind]);
  const current = view.key === key ? view : undefined;
  return <div className={styles.imageFrame}>
    {current?.error ? <div className={styles.imageError} role="alert"><p>{current.error}</p><Button variant="ghost" size="sm" onClick={() => setRetry(value => value + 1)}>重试图片</Button></div>
      : current?.url ? <img src={current.url} alt={label} onError={() => { URL.revokeObjectURL(current.url!); setView({ key, error: '图片无法显示，请重试读取该版本。' }); }} />
        : <span role="status" className={styles.imagePlaceholder}>正在读取图片…</span>}
  </div>;
}

export function AssetDownload({ version, scope }: { version: AssetVersionDTO; scope: AssetRequestScope }) {
  const [state, setState] = useState<{ id: string; busy: boolean; error?: string }>({ id: '', busy: false });
  const pending = useRef<AssetRequest | null>(null);
  const objectUrl = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const releaseUrl = () => { if (timer.current) clearTimeout(timer.current); if (objectUrl.current) URL.revokeObjectURL(objectUrl.current); objectUrl.current = null; };
  useEffect(() => () => { pending.current?.abort(); pending.current = null; releaseUrl(); }, [scope, version.id]);
  const download = async () => {
    if (pending.current || !scope.isCurrent()) return;
    const request = scope.begin(); pending.current = request;
    setState({ id: version.id, busy: true });
    try {
      const blob = await getAssetBlob(version, 'content', request.signal);
      if (!request.current()) return;
      releaseUrl();
      const url = URL.createObjectURL(blob); objectUrl.current = url;
      const anchor = document.createElement('a');
      const extension = version.mime === 'image/jpeg' ? 'jpg' : version.mime === 'image/webp' ? 'webp' : 'png';
      const name = version.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 120) || 'asset';
      anchor.href = url; anchor.download = `${name}-v${version.number}.${extension}`;
      document.body.appendChild(anchor);
      try { anchor.click(); } finally { anchor.remove(); }
      // Let the browser begin consuming the URL; unmount/selection changes also release it.
      timer.current = setTimeout(releaseUrl, 1000);
      setState({ id: version.id, busy: false });
    } catch (error) {
      if (request.current()) setState({ id: version.id, busy: false, error: assetError(error) });
    } finally { request.finish(); if (pending.current === request) pending.current = null; }
  };
  const current = state.id === version.id ? state : undefined;
  return <div className={styles.stack}>
    <Button variant="secondary" loading={current?.busy} onClick={() => void download()}>下载原文件</Button>
    {current?.error && <ErrorState title="下载未完成" description={current.error} onRetry={() => void download()} retryLabel="重试下载" />}
  </div>;
}
