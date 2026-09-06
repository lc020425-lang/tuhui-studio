import { useCallback, useEffect, useRef, useState } from 'react';
import type { SkillsRequest, SkillsScope } from './session';
import { errorStatus, skillError, unavailable } from './validation';

/** Old same-query data is visibly stale/read-only during a failed refresh. Query
 * changes never show the prior page; 401/403/404 discard prior data altogether. */
export function useResource<T>(scope: SkillsScope, key: string | null, load: (signal: AbortSignal) => Promise<T>) {
  const [generation, setGeneration] = useState(0);
  const requestKey = `${key}:${generation}`;
  const [state, setState] = useState<{ key: string | null; requestKey: string; data?: T; loading: boolean; error?: string }>({ key: null, requestKey: '', loading: false });
  const reload = useCallback(() => setGeneration(value => value + 1), []);
  useEffect(() => {
    if (key === null) return;
    const request = scope.begin();
    if (!request.current()) return request.abort;
    setState(previous => ({ key, requestKey, data: previous.key === key ? previous.data : undefined, loading: true }));
    void load(request.signal).then(data => {
      if (request.current()) setState({ key, requestKey, data, loading: false });
    }).catch(error => {
      if (request.current()) setState(previous => ({ key, requestKey, loading: false, error: skillError(error), data: unavailable(error) ? undefined : previous.data }));
    }).finally(request.finish);
    return request.abort;
  }, [scope, key, requestKey, load]);
  return { data: key !== null && state.key === key ? state.data : undefined,
    loading: key !== null && (state.requestKey !== requestKey || state.loading),
    error: state.requestKey === requestKey ? state.error : undefined, reload, generation };
}

/** View-owned mutation lock: no double submission, automatic CAS retry or late
 * callback. Escape/unmount cancels transport even if the server already wrote. */
export function useAction(scope: SkillsScope) {
  const active = useRef<SkillsRequest>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; conflict: boolean; unavailable: boolean }>();
  useEffect(() => () => { active.current?.abort(); active.current = undefined; }, [scope]);
  const run = async <T,>(work: (request: SkillsRequest) => Promise<T>, done: (result: T) => void = () => {}) => {
    if (active.current || !scope.isCurrent()) return;
    const request = scope.begin(); if (!request.current()) { request.finish(); return; }
    active.current = request; setPending(true); setFailure(undefined);
    try {
      const result = await work(request);
      if (request.current()) done(result);
    } catch (error) {
      if (request.current()) setFailure({ message: skillError(error), conflict: errorStatus(error) === 409, unavailable: unavailable(error) });
    } finally {
      if (request.current()) setPending(false);
      request.finish(); if (active.current === request) active.current = undefined;
    }
  };
  return { run, pending, error: failure?.message, conflict: Boolean(failure?.conflict), unavailable: Boolean(failure?.unavailable),
    reset: () => { if (!active.current) setFailure(undefined); } };
}
