import { hostname } from 'os';
import { randomUUID } from 'crypto';
import { withControlRedis, withQueueDeadline } from './redis';

export const WORKER_HEARTBEAT_KEY = 'generation:workers:heartbeat';
export const WORKER_HEARTBEAT_INTERVAL_MS = 5_000;
export const WORKER_HEARTBEAT_TTL_MS = 20_000;
const identity = () => process.env.GENERATION_WORKER_ID?.trim() || hostname();

export async function getLiveGenerationWorkerCount(): Promise<number> {
  return withControlRedis(client => client.zcount(WORKER_HEARTBEAT_KEY, Date.now() + 1, '+inf'));
}

/** Live workers and the job protocol each one can execute, for upgrade gating. */
export async function getLiveGenerationWorkerSchemas(): Promise<Array<{identity:string;version:number}>> {
  const members = await withControlRedis(client => client.zrangebyscore(WORKER_HEARTBEAT_KEY, Date.now() + 1, '+inf'));
  return members.map(member => {
    const version = Number(/;v=(\d+)$/.exec(member)?.[1] ?? 0);
    return { identity: member.replace(/;v=\d+$/, ''), version: Number.isSafeInteger(version) ? version : 0 };
  });
}

/** The health script checks only this container/explicit instance, never a different healthy replica. */
export async function isLocalGenerationWorkerHealthy(): Promise<boolean> {
  const members = await withControlRedis(client => client.zrangebyscore(WORKER_HEARTBEAT_KEY, Date.now() + 1, '+inf'));
  return members.some(member => member.startsWith(`${identity()}:`));
}

export async function startWorkerHeartbeat(
  probe: () => Promise<void>,
  schemaVersion: number,
): Promise<() => Promise<void>> {
  const member = `${identity()}:${process.pid}:${randomUUID()};v=${schemaVersion}`;
  let stopped = false;
  let running: Promise<void> | undefined;
  const remove = () => withControlRedis(client => client.zrem(WORKER_HEARTBEAT_KEY, member));
  const beat = async () => {
    try {
      await withQueueDeadline(probe());
      if (stopped) return;
      await withControlRedis(async client => {
        const now = Date.now();
        await client.zremrangebyscore(WORKER_HEARTBEAT_KEY, '-inf', now);
        if (!stopped) await client.zadd(WORKER_HEARTBEAT_KEY, now + WORKER_HEARTBEAT_TTL_MS, member);
      });
    } catch {
      await remove().catch(() => undefined);
      throw new Error('Generation worker heartbeat is unavailable');
    }
  };
  await beat();
  const timer = setInterval(() => {
    if (running || stopped) return;
    running = beat().catch(() => undefined).finally(() => { running = undefined; });
  }, WORKER_HEARTBEAT_INTERVAL_MS);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    if (running) await running;
    await remove().catch(() => undefined);
  };
}
