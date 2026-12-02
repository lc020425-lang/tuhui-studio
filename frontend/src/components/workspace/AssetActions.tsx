import { useEffect, useState } from 'react';
import { Brush, Check, Film, Gem, Minimize2, Package, Pin } from 'lucide-react';
import { useInRouterContext, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { getImageModelProviders, getVideoModelProviders } from '../../api';
import { useUserStore } from '../../store';
import { handOffAsset, type AssetHandoffTarget } from '../../services/assetHandoff';
import { useAssetTray } from '../../services/assetTray';
import { toReferenceDataUrl } from '../../services/referenceImages';
import type { TaskView } from '../../api/tasks';
import { subscribeProviderCatalogUpdates } from '../../providerCatalogEvents';
import { isGeminiNativeProvider } from './gptPresets';

interface Props { imageUrl: string; prompt: string; model?: string; width?: number; height?: number; sourceRef?: TaskView['sourceRef'] }
interface HandoffCapabilities {
  mask: boolean;
  video: boolean;
  workspace: boolean;
  geminiStudio: boolean;
}
let catalog: Promise<HandoffCapabilities> | null = null;
useUserStore.subscribe((state, previous) => { if (state.userId !== previous.userId || state.token !== previous.token) catalog = null; });
function capabilities() {
  catalog ??= Promise.all([getImageModelProviders(), getVideoModelProviders()]).then(([images, videos]) => {
    const mask = images.some(provider => provider.models.some(model => provider.capabilities?.[model]?.imageToImage === true));
    const geminiStudio = images.some(provider => isGeminiNativeProvider(provider) && provider.models.length > 0);
    const workspace = images.some(
      provider => !isGeminiNativeProvider(provider) && provider.models.some(model => provider.capabilities?.[model]?.imageToImage === true),
    ) || mask;
    return {
      mask,
      video: videos.some(provider => provider.models.some(model => provider.capabilities?.[model]?.imageToVideo === true)),
      workspace,
      geminiStudio,
    };
  }).catch(() => { catalog = null; return { mask: false, video: false, workspace: false, geminiStudio: false }; });
  return catalog;
}
export function AssetActions(props: Props) {
  const routed = useInRouterContext();
  return routed ? <RoutedAssetActions {...props} /> : null;
}
const TARGET_PATH: Record<AssetHandoffTarget, string> = {
  mask: '/mask-edit',
  video: '/video',
  workspace: '/workspace',
  'gemini-studio': '/gemini-studio',
  compress: '/image-compress',
};
function RoutedAssetActions(props: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const owner = useUserStore(state => state.userId);
  const allowed = useUserStore(state => state.permissions?.canUseWorkspace);
  const token = useUserStore(state => state.token);
  const [available, setAvailable] = useState<HandoffCapabilities>({ mask: false, video: false, workspace: false, geminiStudio: false });
  const [busy, setBusy] = useState(false);
  const { pin, unpin, isPinned } = useAssetTray();
  const pinned = isPinned(props.imageUrl);
  const sourceStudioLabel = location.pathname === '/gemini-studio'
    ? 'Gemini'
    : location.pathname === '/mask-edit'
      ? '重绘'
      : location.pathname === '/model-design'
        ? '模特工坊'
        : location.pathname === '/gallery'
          ? '画廊'
          : 'GPT 工坊';
  useEffect(() => {
    let closed = false;
    const refresh = () => { void capabilities().then(next => { if (!closed) setAvailable(next); }); };
    if (allowed && token) refresh();
    const unsubscribe = subscribeProviderCatalogUpdates(() => { catalog = null; if (allowed && token) refresh(); });
    return () => { closed = true; unsubscribe(); };
  }, [allowed, owner, token]);
  const handoff = async (target: AssetHandoffTarget) => {
    if (!owner || busy) return;
    const account = useUserStore.getState().token;
    setBusy(true);
    try {
      const maxEdge = target === 'compress' ? Infinity : target === 'mask' ? 4096 : undefined;
      const imageDataUrl = await toReferenceDataUrl(props.imageUrl, maxEdge !== undefined ? { maxEdge } : undefined);
      if (useUserStore.getState().userId !== owner || useUserStore.getState().token !== account) return;
      const fromModelDesign = location.pathname === '/model-design';
      handOffAsset(owner, target, {
        imageDataUrl,
        ...(fromModelDesign && target === 'gemini-studio' ? { preferredGeminiRole: 'character' as const } : {}),
        prompt: props.prompt,
        model: props.model,
        width: props.width,
        height: props.height,
        sourceRef: props.sourceRef,
      });
      navigate(TARGET_PATH[target], { state: { assetSource: { prompt: props.prompt, model: props.model, width: props.width, height: props.height, sourceRef: props.sourceRef } } });
    } catch (error) { toast.error(error instanceof Error ? error.message : '图片准备失败，请重试'); }
    finally { setBusy(false); }
  };
  if (!allowed || !props.imageUrl) return null;
  const onWorkspace = location.pathname === '/workspace';
  const onGeminiStudio = location.pathname === '/gemini-studio';
  const onMaskEdit = location.pathname === '/mask-edit';
  return (
    <div className="studio-handoff-actions" aria-label="继续创作">
      {available.geminiStudio && !onGeminiStudio && (
        <button type="button" className="btn-quiet btn-sm is-studio-handoff" disabled={busy} onClick={() => void handoff('gemini-studio')} title="送入 Gemini 创意工坊继续 4K 延展或多轮精修">
          <Gem size={13} />送 Gemini
        </button>
      )}
      {available.workspace && !onWorkspace && (
        <button type="button" className="btn-quiet btn-sm is-studio-handoff" disabled={busy} onClick={() => void handoff('workspace')} title="送入 GPT 电商工坊做透明底免抠或高保真批量精修">
          <Package size={13} />送 GPT 工坊
        </button>
      )}
      {available.mask && !onMaskEdit && (
        <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void handoff('mask')}>
          <Brush size={13} />继续改图
        </button>
      )}
      {available.video && (
        <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void handoff('video')}>
          <Film size={13} />转视频
        </button>
      )}
      <button
        type="button"
        className="btn-quiet btn-sm"
        disabled={busy}
        onClick={() => void handoff('compress')}
        title="送往图片压缩模块一键转为电商主图轻量化 WebP / JPG"
      >
        <Minimize2 size={13} />压缩
      </button>
      <button
        type="button"
        className={'btn-quiet btn-sm' + (pinned ? ' is-studio-handoff' : '')}
        aria-pressed={pinned}
        onClick={() => {
          if (pinned) {
            unpin(props.imageUrl);
            toast('已移出跨工坊托盘');
          } else {
            pin({
              kind: 'image',
              url: props.imageUrl,
              prompt: props.prompt,
              sourceStudio: sourceStudioLabel,
              width: props.width,
              height: props.height,
            });
            toast.success('已收入右侧跨工坊中转托盘');
          }
        }}
        title={pinned ? '已在跨工坊中转托盘中，点击移出' : '暂存至右侧跨工坊托盘，随时组合多图融合或首尾帧视频'}
      >
        {pinned ? <Check size={13} /> : <Pin size={13} />}
        {pinned ? '已入托盘' : '入托盘'}
      </button>
    </div>
  );
}
