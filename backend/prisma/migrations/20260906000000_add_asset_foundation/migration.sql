-- Additive uploaded-asset foundation. Existing tables and records are untouched.
CREATE TABLE "Asset" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "name" TEXT NOT NULL,
 "description" TEXT NOT NULL DEFAULT '',
 "visibility" TEXT NOT NULL DEFAULT 'private' CHECK ("visibility" IN ('private', 'internal')),
 "ownerId" TEXT NOT NULL,
 "createdById" TEXT NOT NULL,
 "projectId" TEXT,
 "schemeId" TEXT,
 "deletedAt" DATETIME,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" DATETIME NOT NULL,
 FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY ("projectId") REFERENCES "ProductProject" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY ("schemeId") REFERENCES "CreationScheme" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE "AssetVersion" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "assetId" TEXT NOT NULL,
 "number" INTEGER NOT NULL CHECK ("number" > 0),
 "name" TEXT NOT NULL,
 "description" TEXT NOT NULL DEFAULT '',
 "mime" TEXT NOT NULL CHECK ("mime" IN ('image/png', 'image/jpeg', 'image/webp')),
 "width" INTEGER NOT NULL CHECK ("width" > 0),
 "height" INTEGER NOT NULL CHECK ("height" > 0 AND "width" * "height" <= 20000000),
 "bytes" INTEGER NOT NULL CHECK ("bytes" > 0 AND "bytes" <= 5242880),
 "checksum" TEXT NOT NULL,
 "storageKey" TEXT NOT NULL,
 "previewKey" TEXT NOT NULL,
 "createdById" TEXT NOT NULL,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("assetId") REFERENCES "Asset" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE "AssetReference" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "assetVersionId" TEXT NOT NULL,
 "role" TEXT NOT NULL CHECK ("role" IN ('product-subject', 'product-detail', 'scene-reference', 'edit-source')),
 "description" TEXT NOT NULL DEFAULT '',
 "assetName" TEXT NOT NULL,
 "assetDescription" TEXT NOT NULL,
 "assetOwnerId" TEXT NOT NULL,
 "assetProjectId" TEXT,
 "assetSchemeId" TEXT,
 "schemeId" TEXT,
 "createdById" TEXT NOT NULL,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("assetVersionId") REFERENCES "AssetVersion" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY ("schemeId") REFERENCES "CreationScheme" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "Asset_ownerId_deletedAt_createdAt_idx" ON "Asset"("ownerId", "deletedAt", "createdAt");
CREATE INDEX "Asset_visibility_deletedAt_createdAt_idx" ON "Asset"("visibility", "deletedAt", "createdAt");
CREATE INDEX "Asset_projectId_idx" ON "Asset"("projectId");
CREATE INDEX "Asset_schemeId_idx" ON "Asset"("schemeId");
CREATE UNIQUE INDEX "AssetVersion_storageKey_key" ON "AssetVersion"("storageKey");
CREATE UNIQUE INDEX "AssetVersion_previewKey_key" ON "AssetVersion"("previewKey");
CREATE UNIQUE INDEX "AssetVersion_assetId_number_key" ON "AssetVersion"("assetId", "number");
CREATE INDEX "AssetVersion_createdById_idx" ON "AssetVersion"("createdById");
CREATE INDEX "AssetReference_assetVersionId_idx" ON "AssetReference"("assetVersionId");
CREATE INDEX "AssetReference_schemeId_idx" ON "AssetReference"("schemeId");
CREATE INDEX "AssetReference_createdById_createdAt_idx" ON "AssetReference"("createdById", "createdAt");

-- Append-only history and snapshots, including callers outside this service.
CREATE TRIGGER "AssetVersion_no_update" BEFORE UPDATE ON "AssetVersion"
BEGIN SELECT RAISE(ABORT, 'Asset versions are immutable'); END;
CREATE TRIGGER "AssetVersion_no_delete" BEFORE DELETE ON "AssetVersion"
BEGIN SELECT RAISE(ABORT, 'Asset version history must be retained'); END;
CREATE TRIGGER "AssetReference_no_update" BEFORE UPDATE ON "AssetReference"
BEGIN SELECT RAISE(ABORT, 'Asset references are immutable'); END;
CREATE TRIGGER "AssetReference_no_delete" BEFORE DELETE ON "AssetReference"
BEGIN SELECT RAISE(ABORT, 'Asset reference history must be retained'); END;
CREATE TRIGGER "Asset_protect_references" BEFORE UPDATE OF "deletedAt" ON "Asset"
WHEN NEW."deletedAt" IS NOT NULL AND EXISTS (
 SELECT 1 FROM "AssetReference" r JOIN "AssetVersion" v ON v."id" = r."assetVersionId" WHERE v."assetId" = NEW."id"
) BEGIN SELECT RAISE(ABORT, 'Referenced assets cannot be recycled'); END;
CREATE TRIGGER "AssetVersion_active_asset" BEFORE INSERT ON "AssetVersion"
WHEN EXISTS (SELECT 1 FROM "Asset" WHERE "id" = NEW."assetId" AND "deletedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Deleted assets cannot receive versions'); END;
CREATE TRIGGER "AssetReference_active_asset" BEFORE INSERT ON "AssetReference"
WHEN EXISTS (
 SELECT 1 FROM "AssetVersion" v JOIN "Asset" a ON a."id" = v."assetId" WHERE v."id" = NEW."assetVersionId" AND a."deletedAt" IS NOT NULL
) BEGIN SELECT RAISE(ABORT, 'Deleted assets cannot be referenced'); END;

-- Origin survives rename, ownership handoff and soft deletion. Same-value writes are allowed.
CREATE TRIGGER "Asset_creation_provenance_immutable" BEFORE UPDATE OF "createdById", "createdAt" ON "Asset"
WHEN NEW."createdById" IS NOT OLD."createdById" OR NEW."createdAt" IS NOT OLD."createdAt"
BEGIN SELECT RAISE(ABORT, 'Asset creation provenance is immutable'); END;
