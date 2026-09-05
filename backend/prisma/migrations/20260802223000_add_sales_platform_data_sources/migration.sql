CREATE TABLE "SalesPlatformDataSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "platform" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "database" TEXT NOT NULL,
    "schema" TEXT NOT NULL,
    "tableName" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password" TEXT NOT NULL DEFAULT '',
    "sslMode" TEXT NOT NULL DEFAULT 'disable',
    "sourceKind" TEXT NOT NULL DEFAULT 'estimated',
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "lastTestStatus" TEXT NOT NULL DEFAULT 'untested',
    "lastTestAt" DATETIME,
    "lastTestMessage" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "SalesPlatformDataSource_platform_key" ON "SalesPlatformDataSource"("platform");
CREATE INDEX "SalesPlatformDataSource_isActive_idx" ON "SalesPlatformDataSource"("isActive");
