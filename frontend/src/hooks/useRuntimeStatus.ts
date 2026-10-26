import { useEffect, useState } from 'react';
import { getRuntimeStatus, type RuntimeStatus } from '../api';
import { useUserStore } from '../store';

const POLL_INTERVAL_MS = 2_000;

let cachedStatus: RuntimeStatus | null = null;
let request: Promise<RuntimeStatus | null> | null = null;
let timer: number | undefined;
const subscribers = new Set<(status: RuntimeStatus | null) => void>();

function publish(status: RuntimeStatus | null) {
  cachedStatus = status;
  subscribers.forEach(subscriber => subscriber(status));
}

function refresh() {
  if (request) return request;
  request = getRuntimeStatus()
    .then(status => {
      publish(status);
      return status;
    })
    .catch(() => {
      publish(null);
      return null;
    })
    .finally(() => {
      request = null;
      if (subscribers.size > 0) {
        timer = window.setTimeout(() => {
          timer = undefined;
          void refresh();
        }, POLL_INTERVAL_MS);
      }
    });
  return request;
}

function subscribe(subscriber: (status: RuntimeStatus | null) => void) {
  const wasEmpty = subscribers.size === 0;
  subscribers.add(subscriber);
  subscriber(cachedStatus);
  if (wasEmpty) void refresh();
  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size === 0 && timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  };
}

export function useRuntimeStatus() {
  const token = useUserStore(state => state.token);
  const [status, setStatus] = useState<RuntimeStatus | null>(cachedStatus);

  useEffect(() => {
    if (!token) {
      setStatus(null);
      return;
    }
    return subscribe(setStatus);
  }, [token]);

  return token ? status : null;
}
