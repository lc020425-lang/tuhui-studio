CREATE TABLE "ProductCategoryPreset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "templates" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "ProductCategoryPreset_name_key" ON "ProductCategoryPreset"("name");
CREATE INDEX "ProductCategoryPreset_isActive_idx" ON "ProductCategoryPreset"("isActive");
