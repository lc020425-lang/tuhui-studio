import { useEffect, useMemo, useState } from 'react';
import { useUserStore } from '../../store';
import type { AssetRequest, AssetRequestScope } from '../assets/session';
export function sessionIdentity() {
  const s = useUserStore.getState();
  return JSON.stringify([s.userId, s.token, [...s.roles].sort(), s.permissions]);
}
export function useSessionEpoch() {
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    let previous = sessionIdentity();
    return useUserStore.subscribe(() => { const next = sessionIdentity(); if (next !== previous) { previous = next; setEpoch(value => value + 1); } });
  }, []);
  return epoch;
}
export interface CreationScope extends AssetRequestScope { invalidate: () => void; invalidatePending: () => void }
/** Each mount/transition owns a monotonic epoch; A→B→A never revives a request. Compatible with protected AssetImage. */
export function useCreationScope(identity: string): CreationScope {
  const scope = useMemo(() => {
    let active = true; let epoch = 0;
    const controllers = new Set<AbortController>();
    const isCurrent = () => active && identity === sessionIdentity();
    const invalidate = () => { active = false; epoch++; controllers.forEach(c => c.abort()); controllers.clear(); };
    return {
      isCurrent, invalidate, invalidatePending: () => { epoch++; controllers.forEach(c => c.abort()); controllers.clear(); }, activate: () => { if (!active) { epoch++; active = true; } },
      begin(): AssetRequest {
        const controller = new AbortController(); const generation = epoch; controllers.add(controller);
        if (!isCurrent()) controller.abort();
        return { signal: controller.signal, current: () => isCurrent() && generation === epoch && !controller.signal.aborted,
          abort: () => { controller.abort(); controllers.delete(controller); }, finish: () => { controllers.delete(controller); } };
      },
    };
  }, [identity]);
  useEffect(() => {
    scope.activate();
    const unsubscribe = useUserStore.subscribe(() => { if (!scope.isCurrent()) scope.invalidate(); });
    return () => { unsubscribe(); scope.invalidate(); };
  }, [scope]);
  return scope;
}
