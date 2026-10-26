import { useEffect, useMemo, useReducer } from 'react';
import { useUserStore } from '../store';
import { createCompanionFetch } from '../services/companion';
import { AttachmentQueue } from '../services/chatAttachments';
export function useChatAttachments() {
  const userId = useUserStore(state => state.userId);
  const token = useUserStore(state => state.token);
  const [, render] = useReducer(value => value + 1, 0);
  const request = useMemo(() => createCompanionFetch(userId || '', token || ''), [userId, token]);
  const queue = useMemo(() => new AttachmentQueue(request, render), [request]);
  useEffect(() => { queue.activate(); return () => queue.dispose(); }, [queue]);
  return { queue, request };
}
