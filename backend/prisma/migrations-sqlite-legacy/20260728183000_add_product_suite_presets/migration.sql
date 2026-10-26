CREATE TABLE "ProductSuitePreset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "referenceImages" TEXT NOT NULL,
    "templates" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE INDEX "ProductSuitePreset_region_idx" ON "ProductSuitePreset"("region");
CREATE INDEX "ProductSuitePreset_platform_idx" ON "ProductSuitePreset"("platform");
CREATE INDEX "ProductSuitePreset_isActive_idx" ON "ProductSuitePreset"("isActive");
