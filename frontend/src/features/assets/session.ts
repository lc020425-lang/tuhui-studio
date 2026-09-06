import { useEffect, useMemo } from 'react';
import { useUserStore } from '../../store';

export interface AssetActor { userId: string; token: string }
export interface AssetRequest {
  signal: AbortSignal;
  current: () => boolean;
  abort: () => void;
  finish: () => void;
}
export interface AssetRequestScope { isCurrent: () => boolean; begin: () => AssetRequest }

/** No storage or module-global cache. Abort synchronously on identity OR token changes. */
export function useAssetRequestScope(actor: AssetActor): AssetRequestScope {
  const scope = useMemo(() => {
    const controllers = new Set<AbortController>();
    let active = true;
    const isCurrent = () => {
      const session = useUserStore.getState();
      return active && session.userId === actor.userId && session.token === actor.token;
    };
    return {
      isCurrent,
      activate: () => { active = true; },
      dispose: () => { active = false; controllers.forEach(controller => controller.abort()); controllers.clear(); },
      begin: (): AssetRequest => {
        const controller = new AbortController(); controllers.add(controller);
        if (!isCurrent()) controller.abort();
        return {
          signal: controller.signal, current: () => isCurrent() && !controller.signal.aborted,
          abort: () => { controller.abort(); controllers.delete(controller); },
          finish: () => { controllers.delete(controller); },
        };
      },
    };
  }, [actor.userId, actor.token]);
  useEffect(() => {
    scope.activate();
    const unsubscribe = useUserStore.subscribe(() => { if (!scope.isCurrent()) scope.dispose(); });
    return () => { unsubscribe(); scope.dispose(); };
  }, [scope]);
  return scope;
}
