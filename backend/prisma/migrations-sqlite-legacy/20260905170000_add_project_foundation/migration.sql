-- Additive foundation. No existing accounts or images are rewritten.
CREATE TABLE "CommercePlatform" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "name" TEXT NOT NULL,
 "description" TEXT NOT NULL DEFAULT '',
 "rules" TEXT NOT NULL DEFAULT '{}',
 "rulesVersion" INTEGER NOT NULL DEFAULT 1,
 "sortOrder" INTEGER NOT NULL DEFAULT 0,
 "isActive" BOOLEAN NOT NULL DEFAULT true,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "ProductProject" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "sku" TEXT NOT NULL,
 "name" TEXT NOT NULL,
 "description" TEXT NOT NULL DEFAULT '',
 "productRules" TEXT NOT NULL DEFAULT '{}',
 "visibility" TEXT NOT NULL DEFAULT 'internal',
 "ownerId" TEXT NOT NULL,
 "createdById" TEXT NOT NULL,
 "revision" INTEGER NOT NULL DEFAULT 1,
 "archivedAt" DATETIME,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" DATETIME NOT NULL,
 CONSTRAINT "ProductProject_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "ProductProject_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE "CreationScheme" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "projectId" TEXT NOT NULL,
 "platformId" TEXT NOT NULL,
 "name" TEXT NOT NULL,
 "ownerId" TEXT NOT NULL,
 "createdById" TEXT NOT NULL,
 "visibility" TEXT NOT NULL DEFAULT 'inherit',
 "stage" TEXT NOT NULL DEFAULT 'requirements',
 "revision" INTEGER NOT NULL DEFAULT 1,
 "requirements" TEXT NOT NULL DEFAULT '',
 "draft" TEXT NOT NULL DEFAULT '{}',
 "archivedAt" DATETIME,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" DATETIME NOT NULL,
 CONSTRAINT "CreationScheme_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "ProductProject" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "CreationScheme_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "CommercePlatform" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "CreationScheme_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "CreationScheme_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CommercePlatform_name_key" ON "CommercePlatform"("name");
CREATE INDEX "CommercePlatform_isActive_sortOrder_idx" ON "CommercePlatform"("isActive", "sortOrder");
CREATE UNIQUE INDEX "ProductProject_sku_key" ON "ProductProject"("sku");
CREATE INDEX "ProductProject_ownerId_archivedAt_idx" ON "ProductProject"("ownerId", "archivedAt");
CREATE INDEX "ProductProject_visibility_updatedAt_idx" ON "ProductProject"("visibility", "updatedAt");
CREATE INDEX "CreationScheme_projectId_archivedAt_updatedAt_idx" ON "CreationScheme"("projectId", "archivedAt", "updatedAt");
CREATE INDEX "CreationScheme_platformId_idx" ON "CreationScheme"("platformId");
CREATE INDEX "CreationScheme_ownerId_idx" ON "CreationScheme"("ownerId");
