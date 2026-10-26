-- Per-user daily generation allowances. Existing accounts retain a sensible
-- default and can be adjusted by an administrator.
ALTER TABLE "User" ADD COLUMN "dailyGenerationQuota" INTEGER NOT NULL DEFAULT 50;

CREATE TABLE "UserDailyGenerationQuota" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "UserDailyGenerationQuota_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "UserDailyGenerationQuota_userId_date_key"
  ON "UserDailyGenerationQuota"("userId", "date");
CREATE INDEX "UserDailyGenerationQuota_date_idx"
  ON "UserDailyGenerationQuota"("date");
