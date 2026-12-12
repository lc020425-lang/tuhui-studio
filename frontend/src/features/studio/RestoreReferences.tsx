import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { getWorkspaceReference } from '../../modules/workspace/privateMedia';
import { toReferenceDataUrl } from '../../services/referenceImages';
import { useGenerateStore, useUserStore } from '../../store';

interface Props {
  ids: string[];
  taskId: string;
  userId: string | null;
  onRestore: (images: string[], ids: string[]) => void;
}

/** Load the whole set or nothing. Never mix in images from another draft or a previous login. */
export function RestoreReferences({ ids, taskId, userId, onRestore }: Props) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => request.current?.abort(), [ids, taskId, userId]);

  const restore = async () => {
    if (!userId || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    const stillCurrent = () => {
      const state = useGenerateStore.getState();
      return !controller.signal.aborted && useUserStore.getState().userId === userId
        && state.activeTaskId === taskId && state.params.stagedReferenceIds === ids;
    };
    try {
      const images = new Map<string, string>();
      for (const id of new Set(ids)) {
        if (!stillCurrent()) return;
        const blob = await getWorkspaceReference(id, controller.signal);
        images.set(id, await toReferenceDataUrl(blob, { maxEdge: Infinity }));
      }
      if (stillCurrent()) onRestore(ids.map(id => images.get(id)!), ids);
    } catch (error) {
      if (stillCurrent()) {
        const status = (error as { response?: { status?: number } }).response?.status;
        toast.error(status === 404 ? '参考图已过期或不可用，请重新添加' : '恢复失败，请重试或重新添加参考图');
      }
    } finally {
      request.current = null;
      setBusy(false);
    }
  };

  return (
    <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void restore()}>
      {busy ? '正在恢复…' : '恢复参考图'}
    </button>
  );
}
