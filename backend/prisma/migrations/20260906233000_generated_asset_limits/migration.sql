-- Preserve all immutable originals; only widen the generated-file metadata bound.
-- Ordinary upload routes and validators remain at 5 MiB. Run on a checked new
-- fixture/development copy with a backup, never by resetting a user database.
PRAGMA foreign_keys=OFF;
PRAGMA legacy_alter_table=ON;
BEGIN IMMEDIATE;
CREATE TABLE "__AssetVersion_size_upgrade" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "assetId" TEXT NOT NULL,
 "number" INTEGER NOT NULL CHECK ("number" > 0),
 "name" TEXT NOT NULL,
 "description" TEXT NOT NULL DEFAULT '',
 "mime" TEXT NOT NULL CHECK ("mime" IN ('image/png', 'image/jpeg', 'image/webp')),
 "width" INTEGER NOT NULL CHECK ("width" > 0),
 "height" INTEGER NOT NULL CHECK ("height" > 0 AND "width" * "height" <= 20000000),
 "bytes" INTEGER NOT NULL CHECK ("bytes" > 0 AND "bytes" <= 67108864),
 "checksum" TEXT NOT NULL,
 "storageKey" TEXT NOT NULL,
 "previewKey" TEXT NOT NULL,
 "createdById" TEXT NOT NULL,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("assetId") REFERENCES "Asset" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "__AssetVersion_size_upgrade" ("id","assetId","number","name","description","mime","width","height","bytes","checksum","storageKey","previewKey","createdById","createdAt") SELECT "id","assetId","number","name","description","mime","width","height","bytes","checksum","storageKey","previewKey","createdById","createdAt" FROM "AssetVersion";
CREATE TEMP TABLE "__AssetVersion_copy_guard" (ok INTEGER NOT NULL CHECK(ok=1));
INSERT INTO "__AssetVersion_copy_guard" SELECT CASE WHEN (SELECT COUNT(*) FROM "AssetVersion")=(SELECT COUNT(*) FROM "__AssetVersion_size_upgrade") THEN 1 ELSE 0 END;
DROP TABLE "AssetVersion";
ALTER TABLE "__AssetVersion_size_upgrade" RENAME TO "AssetVersion";
CREATE UNIQUE INDEX "AssetVersion_storageKey_key" ON "AssetVersion"("storageKey");
CREATE UNIQUE INDEX "AssetVersion_previewKey_key" ON "AssetVersion"("previewKey");
CREATE UNIQUE INDEX "AssetVersion_assetId_number_key" ON "AssetVersion"("assetId", "number");
CREATE INDEX "AssetVersion_createdById_idx" ON "AssetVersion"("createdById");
CREATE TRIGGER "AssetVersion_no_update" BEFORE UPDATE ON "AssetVersion" BEGIN SELECT RAISE(ABORT,'Asset versions are immutable'); END;
CREATE TRIGGER "AssetVersion_no_delete" BEFORE DELETE ON "AssetVersion" BEGIN SELECT RAISE(ABORT,'Asset version history must be retained'); END;
CREATE TRIGGER "AssetVersion_active_asset" BEFORE INSERT ON "AssetVersion" WHEN EXISTS (SELECT 1 FROM "Asset" WHERE "id"=NEW."assetId" AND "deletedAt" IS NOT NULL) BEGIN SELECT RAISE(ABORT,'Deleted assets cannot receive versions'); END;
INSERT INTO "__AssetVersion_copy_guard" SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check) THEN 1 ELSE 0 END;
DROP TABLE "__AssetVersion_copy_guard";
COMMIT;
PRAGMA legacy_alter_table=OFF;
PRAGMA foreign_keys=ON;
