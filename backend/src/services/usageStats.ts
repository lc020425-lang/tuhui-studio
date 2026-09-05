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
      "avgDuration" = (("avgDuration" * "success") + excluded."avgDuration") / ("success" + 1.0),
      "count" = "count" + 1,
      "success" = "success" + 1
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
      "count" = "count" + 1,
      "failed" = "failed" + 1
  `;
}
