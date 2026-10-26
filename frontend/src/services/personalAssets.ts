import { useUserStore } from '../store';
import { assertCanvasAccount, getCanvasAccount, selectCanvasAccount, useCanvasAccountState } from '@ic/lib/canvas-account';
import { useAssetStore } from '@ic/stores/use-asset-store';
import { uploadImage } from '@ic/services/image-storage';
import { uploadMediaFile } from '@ic/services/file-storage';
// Register the same private stores before hydration, whether opened from assets or canvas.
import '@ic/stores/canvas/use-canvas-store';
import '@ic/stores/canvas/use-plugin-store';
import '@ic/stores/use-prompt-source-store';
import '@ic/stores/use-agent-store';

const syncAccount = () => {
  const { token, userId } = useUserStore.getState();
  selectCanvasAccount(token, userId);
};
syncAccount();
const unsubscribe = useUserStore.subscribe((state, previous) => {
  if (state.token !== previous.token || state.userId !== previous.userId) syncAccount();
});
if (import.meta.hot) import.meta.hot.dispose(unsubscribe);

export async function ensurePersonalAssets() {
  const scope = getCanvasAccount();
  assertCanvasAccount(scope);
  await new Promise<void>((resolve, reject) => {
    let stop = () => {};
    const check = () => {
      try {
        assertCanvasAccount(scope);
        const { ready, error } = useCanvasAccountState.getState();
        if (error) throw new Error(error);
        if (ready) { stop(); resolve(); }
      } catch (error) { stop(); reject(error); }
    };
    stop = useCanvasAccountState.subscribe(check);
    check();
  });
  assertCanvasAccount(scope);
  return scope;
}

export type PersonalAssetInput = {
  kind: 'image' | 'video' | 'text';
  title: string;
  content: string | File;
  source: string;
};

export async function savePersonalAsset(input: PersonalAssetInput) {
  const scope = await ensurePersonalAssets();
  const base = { title: input.title.trim() || '未命名资产', tags: [], coverUrl: '', source: input.source };
  const reference = typeof input.content === 'string' && /^https?:\/\//i.test(input.content) ? input.content : undefined;
  const existing = useAssetStore.getState().assets.find(asset => asset.kind === input.kind && (
    reference ? asset.metadata?.sourceUrl === reference : input.kind === 'text' && asset.kind === 'text' && asset.data.content === input.content
  ));
  let id = existing?.id;
  if (!id) {
    if (input.kind === 'text') {
      if (typeof input.content !== 'string' || !input.content.trim()) throw new Error('请输入文本内容');
      id = await useAssetStore.getState().addAssetAndWait({ ...base, kind: 'text', data: { content: input.content.trim() } });
    } else if (input.kind === 'image') {
      const image = await uploadImage(input.content, { signal: scope.signal });
      assertCanvasAccount(scope);
      id = await useAssetStore.getState().addAssetAndWait({ ...base, kind: 'image', coverUrl: image.url, data: { ...image, dataUrl: image.url }, metadata: { sourceUrl: reference } });
    } else {
      const video = await uploadMediaFile(input.content, 'video');
      assertCanvasAccount(scope);
      id = await useAssetStore.getState().addAssetAndWait({ ...base, kind: 'video', data: { ...video, width: video.width || 0, height: video.height || 0 }, metadata: { sourceUrl: reference } });
    }
  }
  assertCanvasAccount(scope);
  return id;
}
