ALTER TABLE "User" ADD COLUMN "canUseSalesAnalysis" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "SalesProduct" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyword" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT '',
    "region" TEXT NOT NULL DEFAULT 'CN',
    "currency" TEXT NOT NULL DEFAULT 'CNY',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SalesProduct_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "SalesMetricSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "listingId" TEXT NOT NULL DEFAULT 'aggregate',
    "date" TEXT NOT NULL,
    "priceMinor" INTEGER NOT NULL DEFAULT 0,
    "unitsSold" INTEGER NOT NULL DEFAULT 0,
    "orderCount" INTEGER NOT NULL DEFAULT 0,
    "gmvMinor" INTEGER NOT NULL DEFAULT 0,
    "rating" REAL NOT NULL DEFAULT 0,
    "reviewCount" INTEGER NOT NULL DEFAULT 0,
    "listingCount" INTEGER NOT NULL DEFAULT 0,
    "salesRank" INTEGER NOT NULL DEFAULT 0,
    "searchIndex" REAL NOT NULL DEFAULT 0,
    "competitionIndex" REAL NOT NULL DEFAULT 0,
    "sourceKind" TEXT NOT NULL DEFAULT 'imported',
    "sourceUpdatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "collectedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SalesMetricSnapshot_productId_fkey" FOREIGN KEY ("productId") REFERENCES "SalesProduct" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "SalesSyncRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'all',
    "status" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "recordCount" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "SalesSyncRun_productId_fkey" FOREIGN KEY ("productId") REFERENCES "SalesProduct" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "SalesProduct_userId_updatedAt_idx" ON "SalesProduct"("userId", "updatedAt");
CREATE UNIQUE INDEX "SalesMetricSnapshot_productId_platform_listingId_date_key" ON "SalesMetricSnapshot"("productId", "platform", "listingId", "date");
CREATE INDEX "SalesMetricSnapshot_productId_date_idx" ON "SalesMetricSnapshot"("productId", "date");
CREATE INDEX "SalesMetricSnapshot_productId_platform_date_idx" ON "SalesMetricSnapshot"("productId", "platform", "date");
CREATE INDEX "SalesSyncRun_productId_startedAt_idx" ON "SalesSyncRun"("productId", "startedAt");
CREATE INDEX "SalesSyncRun_productId_status_idx" ON "SalesSyncRun"("productId", "status");
