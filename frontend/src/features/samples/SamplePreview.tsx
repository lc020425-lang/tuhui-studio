import { useEffect, useState } from 'react';
import { Button } from '../../components/studio-ui';
import { getAsset, getAssetBlob } from '../assets/api';
import type { CreationScope } from '../creation/scope';
import type { SampleResult } from './types';
import { SampleNotice } from './ui';
import styles from './samples.module.css';

export const resultKey = (result: SampleResult) => JSON.stringify([result.assetId, result.assetVersionId, result.previewPath, result.contentPath]);
/** Reuses the shared exact-version, authenticated Blob reader. DTO paths never become image URLs. */
export function SamplePreview({ result, scope, label, onAvailability, unavailableLabel = '无法读取此试样的私有图片或确切版本。' }: {
  result: SampleResult; scope: CreationScope; label: string; unavailableLabel?: string; onAvailability?: (key: string, available: boolean) => void;
}) {
  const key = resultKey(result);
  const [reload, setReload] = useState(0);
  const [state, setState] = useState<{ key: string; url?: string; error?: boolean }>({ key: '' });
  useEffect(() => {
    const request = scope.begin(); let objectUrl: string | undefined;
    setState({ key }); onAvailability?.(key, false);
    void (async () => {
      const base = `/api/assets/${result.assetId}/versions/${result.assetVersionId}`;
      if (result.previewPath !== `${base}/preview` || result.contentPath !== `${base}/content`) throw new Error('unsafe-sample-path');
      const asset = await getAsset(result.assetId, request.signal);
      if (!request.current()) return;
      const version = asset.id === result.assetId ? asset.versions.find(item => item.id === result.assetVersionId && item.assetId === result.assetId) : undefined;
      if (!version || version.previewPath !== result.previewPath || version.contentPath !== result.contentPath) throw new Error('sample-version-unavailable');
      const blob = await getAssetBlob(version, 'preview', request.signal);
      if (!request.current()) return;
      objectUrl = URL.createObjectURL(blob);
      setState({ key, url: objectUrl }); onAvailability?.(key, true);
    })().catch(() => { if (request.current()) { setState({ key, error: true }); onAvailability?.(key, false); } }).finally(request.finish);
    return () => { request.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [scope, key, reload, onAvailability]);
  const current = state.key === key ? state : undefined;
  return <div className={styles.stack}>
    {current?.url ? <img className={styles.image} src={current.url} alt={label} onError={() => {
      URL.revokeObjectURL(current.url!); setState({ key, error: true }); onAvailability?.(key, false);
    }} /> : current?.error ? <SampleNotice error>{unavailableLabel}<Button variant="secondary" onClick={() => setReload(value => value + 1)}>重新读取试样图片</Button></SampleNotice> : <p role="status">正在授权读取试样图片…</p>}
  </div>;
}
