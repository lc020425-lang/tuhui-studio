import type { Prisma } from '@prisma/client';
import { HttpError } from '../utils/httpError';
import { isPersonalEdition } from '../config/applicationEdition';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { isTransientDatabaseError, withDatabaseRetry } from '../utils/databaseRetry';

export type GenerationAction = 'workspace' | 'agent' | 'mask' | 'video' | 'product-suite' | 'model-design' | 'gemini-studio';

// Serialize short quota transactions inside the current Node process to eliminate
// same-process PostgreSQL Serializable (P2034) contention during burst submissions,
// while preserving Serializable + jittered retry for cross-instance concurrency.
let quotaTransactionTail: Promise<void> = Promise.resolve();

export function withGenerationQuotaTransaction<T>(operation: string, action: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const execute = () => withDatabaseRetry(operation, () => prisma.$transaction(action, { isolationLevel: 'Serializable' }), {
    maxAttempts: 10,
    initialDelayMs: 40,
    maxDelayMs: 1200,
    jitter: true,
    isRetryable: error => {
      if (error instanceof HttpError) return false;
      if (isTransientDatabaseError(error)) return true;
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'P2002') return false;
      const meta = 'meta' in error ? error.meta as { modelName?: string; target?: string | string[] } : {};
      const target = Array.isArray(meta?.target) ? meta.target : [meta?.target || ''];
      return ['DailyGenerationQuota', 'UserDailyGenerationQuota'].includes(meta?.modelName || '')
        || target.some(field => field === 'date' || /^UserDailyGenerationQuota_.*date_key$|^DailyGenerationQuota_date_key$/.test(field));
    },
    onRetry: ({ attempt, maxAttempts, delayMs, error }) => {
      if (attempt >= 3) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'transient';
        logger.warn(`${operation} retrying after ${code} in ${delayMs}ms (${attempt}/${maxAttempts})`);
      }
    },
  });

  const run = quotaTransactionTail.then(execute, execute);
  quotaTransactionTail = run.then(() => undefined, () => undefined);
  return run;
}

const DEFAULT_MAX_DAILY_GENERATIONS = 50;

export function localDayBounds(now = new Date()): { date: string; start: Date; end: Date } {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const date = [
    start.getFullYear(),
    String(start.getMonth() + 1).padStart(2, '0'),
    String(start.getDate()).padStart(2, '0'),
  ].join('-');
  return { date, start, end };
}

function generationSettings(configs: Array<{ key: string; value: string }>): {
  allowPublic: boolean;
  maxDailyGenerations: number;
} {
  const values = new Map(configs.map(config => [config.key, config.value]));
  const configuredLimit = Number(values.get('max_daily_gen'));
  return {
    allowPublic: !isPersonalEdition() && values.get('allow_public') !== 'false',
    maxDailyGenerations: Number.isInteger(configuredLimit) && configuredLimit > 0
      ? configuredLimit
      : DEFAULT_MAX_DAILY_GENERATIONS,
  };
}

async function existingGenerationCount(
  tx: Prisma.TransactionClient,
  userId: string | null,
  start: Date,
  end: Date,
): Promise<number> {
  const where = userId ? { userId, createdAt: { gte: start, lt: end } } : { createdAt: { gte: start, lt: end } };
  const [images, videos] = await Promise.all([
    tx.generatedImage.count({ where }),
    tx.generatedVideo.count({ where: userId ? { userId, createdAt: { gte: start, lt: end } } : { createdAt: { gte: start, lt: end } } }),
  ]);
  return images + videos;
}

export async function releaseGenerationSlot(
  tx: Prisma.TransactionClient,
  userId: string | null,
  now = new Date(),
): Promise<void> {
  const day = localDayBounds(now);
  await Promise.all([
    tx.dailyGenerationQuota.updateMany({
      where: { date: day.date, count: { gt: 0 } },
      data: { count: { decrement: 1 } },
    }),
    // Retained image tasks survive account deletion with userId = null. Their
    // site reservation still exists even though the personal quota row does not.
    ...(userId ? [tx.userDailyGenerationQuota.updateMany({
      where: { userId, date: day.date, count: { gt: 0 } },
      data: { count: { decrement: 1 } },
    })] : []),
  ]);
}

export async function reserveGenerationSlot(
  tx: Prisma.TransactionClient,
  userId: string,
  actionOrDate: GenerationAction | Date = 'workspace',
  now = new Date(),
): Promise<{ allowPublic: boolean }> {
  const action = actionOrDate instanceof Date ? 'workspace' : actionOrDate;
  const day = localDayBounds(actionOrDate instanceof Date ? actionOrDate : now);
  const configs = await tx.siteConfig.findMany({
    where: { key: { in: ['allow_public', 'max_daily_gen'] } },
    select: { key: true, value: true },
  });
  const { allowPublic, maxDailyGenerations } = generationSettings(configs);

  const user = await tx.user.findUnique({
    where: { id: userId },
    select: {
      dailyGenerationQuota: true,
      isActive: true,
      approvalStatus: true,
      canUseWorkspace: true,
      canUseProductSuite: true,
    },
  });
  if (!user) throw new HttpError(401, 'Your account is no longer available');
  if (!user.isActive) throw new HttpError(403, '账户已停用');
  if (user.approvalStatus && user.approvalStatus !== 'approved') {
    throw new HttpError(403, '账户注册申请尚未通过管理员审核');
  }
  if (typeof user.dailyGenerationQuota === 'number' && user.dailyGenerationQuota <= 0) {
    throw new HttpError(403, '当前账户尚未分配可用额度，请联系管理员分配额度后再使用');
  }
  const permitted = action === 'product-suite' ? user.canUseProductSuite : user.canUseWorkspace;
  if (!permitted) throw new HttpError(403, '当前账户没有此生成操作的使用权限');
  // 锁住权限记录直到受理事务提交，撤权与受理有明确的数据库先后顺序。
  const locked = await tx.user.updateMany({
    where: { id: userId, isActive: true, ...(action === 'product-suite' ? { canUseProductSuite: true } : { canUseWorkspace: true }) },
    data: { dailyGenerationQuota: { increment: 0 } },
  });
  if (locked.count !== 1) throw new HttpError(403, '当前账户没有此生成操作的使用权限');

  const existingQuota = await tx.dailyGenerationQuota.findUnique({ where: { date: day.date } });
  if (!existingQuota) {
    await tx.dailyGenerationQuota.create({
      data: {
        date: day.date,
        count: await existingGenerationCount(tx, null, day.start, day.end),
      },
    });
  }

  const reservation = await tx.dailyGenerationQuota.updateMany({
    where: { date: day.date, count: { lt: maxDailyGenerations } },
    data: { count: { increment: 1 } },
  });
  if (reservation.count !== 1) {
    throw new HttpError(429, `全站今日生成额度（${maxDailyGenerations} 次）已用完，请明天再试或联系管理员`);
  }

  const existingUserQuota = await tx.userDailyGenerationQuota.findUnique({
    where: { userId_date: { userId, date: day.date } },
  });
  if (!existingUserQuota) {
    await tx.userDailyGenerationQuota.create({
      data: {
        userId,
        date: day.date,
        count: await existingGenerationCount(tx, userId, day.start, day.end),
      },
    });
  }

  const userReservation = await tx.userDailyGenerationQuota.updateMany({
    where: { userId, date: day.date, count: { lt: user.dailyGenerationQuota } },
    data: { count: { increment: 1 } },
  });
  if (userReservation.count !== 1) {
    await tx.dailyGenerationQuota.updateMany({
      where: { date: day.date, count: { gt: 0 } },
      data: { count: { decrement: 1 } },
    });
    throw new HttpError(429, `你的今日生成额度（${user.dailyGenerationQuota} 次）已用完`);
  }

  return { allowPublic };
}
