import { randomUUID } from 'node:crypto';
import { withControlRedis } from './redis';
import { getGenerationQueue } from './generationQueue';
import { reconcilePendingGenerations } from './generationReconciler';
const lock = 'tuhui:generation:repair:leader';
const cursorKey = 'tuhui:generation:repair:cursor';
const leaseMs = 30_000;
export async function reconcileAsLeader(stopping: () => boolean) {
  const owner = randomUUID();
  if (!(await withControlRedis((c) => c.set(lock, owner, 'PX', leaseMs, 'NX')))) return;
  let lost = false;
  let renewing = false;
  const renew = setInterval(() => {
    if (renewing) return;
    renewing = true;
    void withControlRedis((c) =>
      c.eval(
        "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) end return 0",
        1,
        lock,
        owner,
        leaseMs,
      ),
    )
      .then(
        (ok) => {
          if (!ok) lost = true;
        },
        () => {
          lost = true;
        },
      )
      .finally(() => {
        renewing = false;
      });
  }, leaseMs / 3);
  renew.unref();
  let next: string | undefined;
  try {
    const afterId = await withControlRedis((c) => c.get(cursorKey));
    await reconcilePendingGenerations(getGenerationQueue(), {
      afterId: afterId || '',
      shouldStop: () => lost || stopping(),
      onPage: (value) => {
        next = value;
      },
    });
  } finally {
    clearInterval(renew);
    await withControlRedis((c) =>
      c.eval(
        "if redis.call('get',KEYS[1])~=ARGV[1] then return 0 end if ARGV[2]=='1' then redis.call('set',KEYS[2],ARGV[3]) end return redis.call('del',KEYS[1])",
        2,
        lock,
        cursorKey,
        owner,
        next !== undefined && !lost && !stopping() ? '1' : '0',
        next ?? '',
      ),
    );
  }
}
