import { useCallback, useSyncExternalStore } from 'react';
import { getRuntimeStatus, type RuntimeStatus } from '../api';
import { useUserStore } from '../store';

const BUSY_INTERVAL_MS = 2_000;
const IDLE_INTERVAL_MS = 10_000;
const RETRY_INTERVAL_MS = 15_000;

let cachedStatus: RuntimeStatus | null = null;
let sessionToken: string | null = null;
let request: Promise<RuntimeStatus | null> | null = null;
let controller: AbortController | null = null;
let timer: number | undefined;
let generation = 0;
const subscribers = new Set<() => void>();

function publish(status: RuntimeStatus | null) {
  cachedStatus = status;
  subscribers.forEach(subscriber => subscriber());
}

function clearTimer() {
  if (timer !== undefined) window.clearTimeout(timer);
  timer = undefined;
}

function cancelRequest() {
  generation += 1;
  controller?.abort();
  controller = null;
  request = null;
}

function pollInterval() {
  if (!cachedStatus || cachedStatus.degraded || cachedStatus.failure) return RETRY_INTERVAL_MS;
  return cachedStatus.active > 0 || cachedStatus.queued > 0
    || (cachedStatus.images?.active ?? 0) > 0 || (cachedStatus.images?.queued ?? 0) > 0
    ? BUSY_INTERVAL_MS : IDLE_INTERVAL_MS;
}

function refresh() {
  if (request) return request;
  if (!sessionToken || !subscribers.size || document.visibilityState === 'hidden') return Promise.resolve(null);
  const currentGeneration = ++generation;
  const token = sessionToken;
  controller = new AbortController();
  const current = () => currentGeneration === generation && token === useUserStore.getState().token && subscribers.size > 0;
  request = getRuntimeStatus(controller.signal)
    .then(status => {
      if (!current()) return null;
      publish(status);
      return status;
    })
    .catch(() => {
      if (current()) publish(null);
      return null;
    })
    .finally(() => {
      if (currentGeneration !== generation) return;
      request = null;
      controller = null;
      if (current() && document.visibilityState !== 'hidden') {
        clearTimer();
        timer = window.setTimeout(() => {
          timer = undefined;
          void refresh();
        }, pollInterval());
      }
    });
  return request;
}

function resume() {
  clearTimer();
  if (document.visibilityState === 'hidden') {
    cancelRequest();
  } else {
    void refresh();
  }
}

function subscribe(token: string, subscriber: () => void) {
  if (sessionToken !== token) {
    clearTimer();
    cancelRequest();
    sessionToken = token;
    publish(null);
  }
  const wasEmpty = subscribers.size === 0;
  subscribers.add(subscriber);
  if (wasEmpty) {
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    void refresh();
  }
  return () => {
    subscribers.delete(subscriber);
    if (!subscribers.size) {
      clearTimer();
      cancelRequest();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      sessionToken = null;
      cachedStatus = null;
    }
  };
}

export function useRuntimeStatus() {
  const token = useUserStore(state => state.token);
  const subscribeForSession = useCallback((subscriber: () => void) => token ? subscribe(token, subscriber) : () => {}, [token]);
  const snapshot = useCallback(() => token && token === sessionToken ? cachedStatus : null, [token]);
  return useSyncExternalStore(subscribeForSession, snapshot, () => null);
}
