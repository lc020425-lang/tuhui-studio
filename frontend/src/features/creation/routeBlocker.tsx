import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { useBlocker, type BlockerFunction } from 'react-router-dom';
import type { CreationScope } from './scope';
import { DiscardConfirmation } from './ui';

/** One official data-router blocker for links, imperative navigation, and history POP alike. */
export function useCreationRouteBlocker({ scope, workspaceScope, dirty, dirtyValue, onDiscard }: {
  scope: CreationScope;
  workspaceScope: MutableRefObject<CreationScope | null>;
  dirty: MutableRefObject<boolean>;
  dirtyValue: boolean;
  onDiscard: () => void;
}) {
  // Read live refs and the current account at navigation time, not render-time booleans.
  // Logout/role/token/permission changes invalidate scopes synchronously before React rerenders.
  const guarded = useCallback(() => dirty.current && scope.isCurrent()
    && (workspaceScope.current === null || workspaceScope.current.isCurrent()), [dirty, scope, workspaceScope]);
  const predicate = useCallback<BlockerFunction>(({ currentLocation, nextLocation }) => guarded()
    && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search), [guarded]);
  useEffect(()=>{
    const beforeUnload=(event:BeforeUnloadEvent)=>{if(guarded()){event.preventDefault();event.returnValue='';}};
    window.addEventListener('beforeunload',beforeUnload);
    return()=>window.removeEventListener('beforeunload',beforeUnload);
  },[guarded]);
  const blocker = useBlocker(predicate);
  const handled = useRef<typeof blocker | null>(null);

  useEffect(() => {
    // Clearing/revoking a draft is not approval of a previously blocked navigation.
    // Cancel that intent; a fresh auth redirect/navigation is then free to proceed.
    if (blocker.state === 'blocked' && !guarded()) blocker.reset();
  }, [blocker, dirtyValue, guarded]);

  const cancel = () => {
    if (blocker.state !== 'blocked' || handled.current === blocker) return;
    handled.current = blocker;
    blocker.reset();
  };
  const confirm = () => {
    if (blocker.state !== 'blocked' || handled.current === blocker) return;
    handled.current = blocker;
    if (!guarded()) { blocker.reset(); return; }
    // Invalidate the departing workspace and clear dirty BEFORE proceeding. No second prompt.
    onDiscard();
    blocker.proceed();
  };
  const active = blocker.state === 'blocked' && guarded();
  return { active, dialog: <DiscardConfirmation open={active} onCancel={cancel} onConfirm={confirm} /> };
}
