import { useCallback, useLayoutEffect, useRef } from 'react';
import { CanceledError } from 'axios';
import { api } from '../../api';
import { useAdminStore, useUserStore } from '../../store';
import type { PlatformSession } from './session';

/** The existing helpers do not accept request options, and their shared auth
 * interceptor runs asynchronously. Attach only a cancellation signal while each
 * helper synchronously constructs its request; never override authentication.
 * Eject immediately: no persistent/global platform interceptor is left behind. */
export function usePlatformRequests(session: PlatformSession) {
  const active = useRef(false), controllers = useRef(new Set<AbortController>());
  useLayoutEffect(() => {
    active.current = true;
    const abort = () => { controllers.current.forEach(controller => controller.abort()); controllers.current.clear(); };
    const changed = () => { if (!session.current()) abort(); };
    const user = useUserStore.subscribe(changed), admin = useAdminStore.subscribe(changed);
    return () => { active.current = false; user(); admin(); abort(); };
  }, [session]);
  return useCallback(<T,>(operation: () => Promise<T>): Promise<T> => {
    if (!active.current || !session.current()) return Promise.reject(new CanceledError('Platform session changed'));
    const controller = new AbortController(); controllers.current.add(controller);
    const interceptor = api.interceptors.request.use(config => {
      if (!active.current || !session.current()) controller.abort();
      return { ...config, signal: controller.signal };
    });
    try {
      // All three existing helpers call api.get/post/put synchronously. Axios
      // captures this one request's interceptor chain before operation returns.
      return operation().finally(() => { controllers.current.delete(controller); });
    } catch (error) {
      controllers.current.delete(controller); return Promise.reject(error);
    } finally {
      api.interceptors.request.eject(interceptor);
    }
  }, [session]);
}
