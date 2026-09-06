import { useCallback, useEffect, useRef } from 'react';
import { useUserStore } from '../../store';

/** Cancels view-owned work and also rejects late results from a previous account. */
export function useRequestScope(sessionToken?: string) {
  const mounted = useRef(true);
  const controllers = useRef(new Set<AbortController>());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controllers.current.forEach(controller => controller.abort());
      controllers.current.clear();
    };
  }, []);
  return useCallback(() => {
    const controller = new AbortController();
    controllers.current.add(controller);
    return {
      signal: controller.signal,
      current: () => mounted.current && !controller.signal.aborted
        && (sessionToken === undefined || useUserStore.getState().token === sessionToken),
      finish: () => controllers.current.delete(controller),
      cancel: () => { controller.abort(); controllers.current.delete(controller); },
    };
  }, [sessionToken]);
}
