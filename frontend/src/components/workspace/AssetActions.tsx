import { useEffect, useState } from 'react';
import { Brush, Film } from 'lucide-react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { getImageModelProviders, getVideoModelProviders } from '../../api';
import { useUserStore } from '../../store';
import { handOffAsset } from '../../services/assetHandoff';
import { toReferenceDataUrl } from '../../services/referenceImages';
import type { TaskView } from '../../api/tasks';
import { subscribeProviderCatalogUpdates } from '../../providerCatalogEvents';

interface Props { imageUrl: string; prompt: string; model?: string; width?: number; height?: number; sourceRef?: TaskView['sourceRef'] }
let catalog: Promise<{ mask: boolean; video: boolean }> | null = null;
useUserStore.subscribe((state, previous) => { if (state.userId !== previous.userId || state.token !== previous.token) catalog = null; });
function capabilities() {
  catalog ??= Promise.all([getImageModelProviders(), getVideoModelProviders()]).then(([images, videos]) => ({
    mask: images.some(provider => provider.models.some(model => provider.capabilities?.[model]?.imageToImage === true)),
    video: videos.some(provider => provider.models.some(model => provider.capabilities?.[model]?.imageToVideo === true)),
  })).catch(() => { catalog = null; return { mask: false, video: false }; });
  return catalog;
}
export function AssetActions(props: Props) {
  const routed = useInRouterContext();
  return routed ? <RoutedAssetActions {...props} /> : null;
}
function RoutedAssetActions(props: Props) {
  const navigate = useNavigate();
  const owner = useUserStore(state => state.userId);
  const allowed = useUserStore(state => state.permissions?.canUseWorkspace);
  const token = useUserStore(state => state.token);
  const [available, setAvailable] = useState({ mask: false, video: false });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let closed = false;
    const refresh = () => { void capabilities().then(next => { if (!closed) setAvailable(next); }); };
    if (allowed && token) refresh();
    const unsubscribe = subscribeProviderCatalogUpdates(() => { catalog = null; if (allowed && token) refresh(); });
    return () => { closed = true; unsubscribe(); };
  }, [allowed, owner, token]);
  const handoff = async (target: 'mask' | 'video') => {
    if (!owner || busy) return;
    const account = useUserStore.getState().token;
    setBusy(true);
    try {
      const imageDataUrl = await toReferenceDataUrl(props.imageUrl);
      if (useUserStore.getState().userId !== owner || useUserStore.getState().token !== account) return;
      handOffAsset(owner, target, { imageDataUrl, prompt: props.prompt, model: props.model, width: props.width, height: props.height, sourceRef: props.sourceRef });
      navigate(target === 'mask' ? '/mask-edit' : '/video', { state: { assetSource: { prompt: props.prompt, model: props.model, width: props.width, height: props.height, sourceRef: props.sourceRef } } });
    } catch (error) { toast.error(error instanceof Error ? error.message : '图片准备失败，请重试'); }
    finally { setBusy(false); }
  };
  if (!allowed || !props.imageUrl) return null;
  return <div className="flex flex-wrap gap-1" aria-label="继续创作">{available.mask && <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void handoff('mask')}><Brush size={13} />继续改图</button>}{available.video && <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void handoff('video')}><Film size={13} />转视频</button>}</div>;
}
