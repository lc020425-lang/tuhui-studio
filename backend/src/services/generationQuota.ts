import type { Prisma } from '@prisma/client';
import { HttpError } from '../utils/httpError';
import { isPersonalEdition } from '../config/applicationEdition';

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
  now = new Date(),
): Promise<{ allowPublic: boolean }> {
  const day = localDayBounds(now);
  const configs = await tx.siteConfig.findMany({
    where: { key: { in: ['allow_public', 'max_daily_gen'] } },
    select: { key: true, value: true },
  });
  const { allowPublic, maxDailyGenerations } = generationSettings(configs);

  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { dailyGenerationQuota: true, isActive: true, canUseWorkspace: true, canUseProductSuite: true },
  });
  if (!user) throw new HttpError(401, 'Your account is no longer available');
  if (!user.isActive) throw new HttpError(403, '账户已停用');
  if (!user.canUseWorkspace && !user.canUseProductSuite) throw new HttpError(403, '当前账户没有图像生成模块使用权限');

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
