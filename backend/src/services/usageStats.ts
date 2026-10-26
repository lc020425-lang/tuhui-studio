import { Prisma, PrismaClient } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';

type DatabaseClient = PrismaClient | Prisma.TransactionClient;

export async function recordGenerationSuccess(
  database: DatabaseClient,
  date: string,
  provider: string,
  duration: number,
): Promise<void> {
  await database.$executeRaw`
    INSERT INTO "UsageStat" ("id", "date", "provider", "count", "success", "failed", "avgDuration")
    VALUES (${uuidv4()}, ${date}, ${provider}, 1, 1, 0, ${duration})
    ON CONFLICT ("date", "provider") DO UPDATE SET
      -- PostgreSQL needs the target row qualified inside DO UPDATE (excluded.* shares the column names).
      "avgDuration" = (("UsageStat"."avgDuration" * "UsageStat"."success") + excluded."avgDuration") / ("UsageStat"."success" + 1.0),
      "count" = "UsageStat"."count" + 1,
      "success" = "UsageStat"."success" + 1
  `;
}

export async function recordGenerationFailure(
  database: DatabaseClient,
  date: string,
  provider: string,
): Promise<void> {
  await database.$executeRaw`
    INSERT INTO "UsageStat" ("id", "date", "provider", "count", "success", "failed", "avgDuration")
    VALUES (${uuidv4()}, ${date}, ${provider}, 1, 0, 1, 0)
    ON CONFLICT ("date", "provider") DO UPDATE SET
      "count" = "UsageStat"."count" + 1,
      "failed" = "UsageStat"."failed" + 1
  `;
}
