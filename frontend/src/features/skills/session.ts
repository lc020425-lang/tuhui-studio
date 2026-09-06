import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import { useUserStore } from '../../store';

interface Session { userId: string | null; token: string | null; rolesKey: string; epoch: number }
export interface SkillsActor { userId: string; token: string; rolesKey: string; epoch: number }
export interface SkillsRequest {
  signal: AbortSignal; current: () => boolean; abort: () => void; finish: () => void;
}
export interface SkillsScope {
  isCurrent: () => boolean; begin: () => SkillsRequest;
  trackCleanup: (cleanup: () => void) => () => void;
}
const rolesKey = () => [...useUserStore.getState().roles].sort().join(',');

/** A numeric epoch resets drafts without using tokens as DOM keys. Subscription
 * observes every transition, including A -> B -> A within a single React batch. */
export function useSkillsSession(): Session {
  const store = useMemo(() => {
    let snapshot: Session = { userId: useUserStore.getState().userId, token: useUserStore.getState().token, rolesKey: rolesKey(), epoch: 0 };
    const getSnapshot = () => {
      const state = useUserStore.getState(); const roles = rolesKey();
      if (state.userId !== snapshot.userId || state.token !== snapshot.token || roles !== snapshot.rolesKey) {
        snapshot = { userId: state.userId, token: state.token, rolesKey: roles, epoch: snapshot.epoch + 1 };
      }
      return snapshot;
    };
    return { getSnapshot, subscribe: (listener: () => void) => useUserStore.subscribe(() => {
      const previous = snapshot; if (getSnapshot() !== previous) listener();
    }) };
  }, []);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Local only: no persistence, query cache, raw URLs or cross-user owner filtering. */
export function useSkillsScope(actor: SkillsActor): SkillsScope {
  const scope = useMemo(() => {
    let active = true;
    const requests = new Set<AbortController>(); const cleanups = new Set<() => void>();
    const matches = () => {
      const state = useUserStore.getState();
      return state.userId === actor.userId && state.token === actor.token && rolesKey() === actor.rolesKey;
    };
    const isCurrent = () => active && matches();
    return {
      isCurrent, matches, activate: () => { active = true; },
      dispose: () => {
        active = false; requests.forEach(request => request.abort()); requests.clear();
        cleanups.forEach(cleanup => cleanup()); cleanups.clear();
      },
      trackCleanup: (cleanup: () => void) => {
        if (!isCurrent()) { cleanup(); return () => {}; }
        cleanups.add(cleanup); return () => { cleanups.delete(cleanup); };
      },
      begin: (): SkillsRequest => {
        const controller = new AbortController(); requests.add(controller);
        if (!isCurrent()) controller.abort();
        return { signal: controller.signal, current: () => isCurrent() && !controller.signal.aborted,
          abort: () => { controller.abort(); requests.delete(controller); }, finish: () => { requests.delete(controller); } };
      },
    };
  }, [actor.userId, actor.token, actor.rolesKey, actor.epoch]);
  useLayoutEffect(() => {
    scope.activate();
    const unsubscribe = useUserStore.subscribe(() => { if (!scope.matches()) scope.dispose(); });
    return () => { unsubscribe(); scope.dispose(); };
  }, [scope]);
  return scope;
}
