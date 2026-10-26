import type { RedisOptions } from 'bullmq';
import Redis from 'ioredis';

export const DEFAULT_REDIS_URL = 'redis://127.0.0.1:6379';
export const REDIS_COMMAND_TIMEOUT_MS = 2_000;

export function redisUrl(): string {
  return process.env.REDIS_URL?.trim() || DEFAULT_REDIS_URL;
}

/**
 * BullMQ connection options derived from REDIS_URL. Both the API process (producer)
 * and the worker process (consumer) use the same parser so they always agree on
 * the Redis instance and database index.
 */
export function redisConnectionOptions(role: 'producer' | 'consumer' = 'producer'): RedisOptions {
  const raw = redisUrl();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('REDIS_URL is not a valid Redis URL');
  }
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    throw new Error('REDIS_URL must use the redis:// or rediss:// protocol');
  }

  const database = url.pathname.replace(/^\/+/, '');
  if (!url.hostname || (database && !/^\d+$/.test(database)) || !Number.isSafeInteger(Number(database))
    || url.search || url.hash || (url.port && Number(url.port) < 1)) {
    throw new Error('REDIS_URL contains invalid connection options');
  }
  let username: string;
  let password: string;
  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    throw new Error('REDIS_URL contains invalid credentials encoding');
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port ? Number(url.port) : 6379,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    ...(database ? { db: Number(database) } : {}),
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    connectTimeout: REDIS_COMMAND_TIMEOUT_MS,
    retryStrategy: times => Math.min(250 * times, 2_000),
    // Only BullMQ consumers may wait indefinitely for reconnection.
    ...(role === 'consumer'
      ? { maxRetriesPerRequest: null }
      : { maxRetriesPerRequest: 1, enableOfflineQueue: false, commandTimeout: REDIS_COMMAND_TIMEOUT_MS }),
  };
}

/** Also bounds BullMQ's initial waitUntilReady, which ioredis commandTimeout does not cover. */
export async function withQueueDeadline<T>(work: Promise<T>, timeoutMs = REDIS_COMMAND_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Generation queue operation timed out')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Short-lived control/status clients never accumulate offline commands or reconnect handles. */
export async function withControlRedis<T>(work: (client: Redis) => Promise<T>): Promise<T> {
  const client = new Redis({ ...redisConnectionOptions(), lazyConnect: true });
  client.on('error', () => undefined);
  try {
    return await withQueueDeadline((async () => {
      if (client.status === 'wait') await client.connect();
      return work(client);
    })());
  } catch {
    throw new Error('Generation queue is unavailable');
  } finally {
    client.disconnect();
  }
}

export async function subscribeQueueChannel(
  channel: string,
  onMessage: (message: string) => void,
  onReady?: () => void,
): Promise<() => Promise<void>> {
  const client = new Redis({ ...redisConnectionOptions(), lazyConnect: true });
  client.on('error', () => undefined);
  client.on('message', (name, message) => { if (name === channel) onMessage(message); });
  if (onReady) client.on('ready', onReady);
  try {
    await withQueueDeadline((async () => {
      if (client.status === 'wait') await client.connect();
      await client.subscribe(channel);
    })());
  } catch {
    client.disconnect();
    throw new Error('Generation control subscription is unavailable');
  }
  return async () => { client.removeAllListeners(); client.disconnect(); };
}
