import { useMemo, useSyncExternalStore } from 'react';
import { useAdminStore, useUserStore } from '../../store';

function credentials() {
  const user = useUserStore.getState();
  return { userId: user.userId, userToken: user.token, adminToken: useAdminStore.getState().token,
    roles: [...user.roles].sort().join(',') };
}

/** Observe both stores and every transition, including logout/login to the same
 * credentials in one React batch. Tokens never become DOM keys or persisted drafts. */
export function usePlatformSession() {
  const source = useMemo(() => {
    let snapshot = { ...credentials(), epoch: 0 };
    const getSnapshot = () => {
      const next = credentials();
      if (next.userId !== snapshot.userId || next.userToken !== snapshot.userToken
        || next.adminToken !== snapshot.adminToken || next.roles !== snapshot.roles) {
        snapshot = { ...next, epoch: snapshot.epoch + 1 };
      }
      return snapshot;
    };
    const subscribe = (listener: () => void) => {
      const notify = () => { getSnapshot(); listener(); };
      const user = useUserStore.subscribe(notify), admin = useAdminStore.subscribe(notify);
      return () => { user(); admin(); };
    };
    return { getSnapshot, subscribe };
  }, []);
  const snapshot = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
  return useMemo(() => ({
    epoch: snapshot.epoch,
    allowed: Boolean(snapshot.userId && snapshot.userToken && snapshot.adminToken === snapshot.userToken
      && snapshot.roles.split(',').includes('admin')),
    current: () => source.getSnapshot() === snapshot,
  }), [snapshot, source]);
}
export type PlatformSession = ReturnType<typeof usePlatformSession>;
