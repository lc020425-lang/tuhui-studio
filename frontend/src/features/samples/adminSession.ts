import { useEffect, useMemo, useState } from 'react';
import { useAdminStore } from '../../store';
import { sessionIdentity, useCreationScope, useSessionEpoch, type CreationScope } from '../creation/scope';

export const adminTaskIdentity = () => JSON.stringify([useAdminStore.getState().token, useAdminStore.getState().username]);
export function useAdminTaskEpoch() {
  const userEpoch = useSessionEpoch(); const [adminEpoch, setAdminEpoch] = useState(0);
  useEffect(() => {
    let previous = adminTaskIdentity();
    return useAdminStore.subscribe(() => { const next = adminTaskIdentity(); if (previous !== next) { previous = next; setAdminEpoch(value => value + 1); } });
  }, []);
  return `${userEpoch}:${adminEpoch}`;
}
export function useAdminTaskScope(identity: string): CreationScope {
  const base = useCreationScope(sessionIdentity());
  useEffect(() => useAdminStore.subscribe(() => { if (adminTaskIdentity() !== identity) base.invalidate(); }), [base, identity]);
  return useMemo(() => ({ ...base,
    isCurrent: () => base.isCurrent() && adminTaskIdentity() === identity,
    begin: () => { const ticket = base.begin(); return { ...ticket, current: () => ticket.current() && adminTaskIdentity() === identity }; },
  }), [base, identity]);
}
