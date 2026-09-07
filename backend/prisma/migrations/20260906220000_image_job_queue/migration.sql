-- Additive only. No existing rows, ownership, rules or files are changed.
CREATE TABLE "ImageJobBatch" (
 "id" TEXT NOT NULL PRIMARY KEY, "schemeId" TEXT NOT NULL, "inputRevision" INTEGER NOT NULL CHECK("inputRevision">0),
 "directionChoiceId" TEXT NOT NULL, "createdById" TEXT NOT NULL, "sessionVersion" INTEGER NOT NULL,
 "requestKey" TEXT NOT NULL, "requestFingerprint" TEXT NOT NULL, "inputSnapshot" TEXT NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY("schemeId") REFERENCES "CreationWorkspace"("schemeId") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY("directionChoiceId") REFERENCES "CreationDirectionChoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ImageJobBatch_schemeId_createdById_requestKey_key" ON "ImageJobBatch"("schemeId","createdById","requestKey");
CREATE INDEX "ImageJobBatch_schemeId_createdAt_idx" ON "ImageJobBatch"("schemeId","createdAt");
CREATE TABLE "ImageJob" (
 "id" TEXT NOT NULL PRIMARY KEY, "batchId" TEXT NOT NULL, "ownerId" TEXT NOT NULL, "ordinal" INTEGER NOT NULL CHECK("ordinal">=0),
 "provider" TEXT NOT NULL, "descriptor" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'queued' CHECK("status" IN ('queued','generating','saving','succeeded','failed','interrupted')),
 "holdsModelSlot" BOOLEAN NOT NULL DEFAULT false, "modelAttempts" INTEGER NOT NULL DEFAULT 0 CHECK("modelAttempts" BETWEEN 0 AND 1),
 "storageAttempts" INTEGER NOT NULL DEFAULT 0 CHECK("storageAttempts">=0), "leaseToken" TEXT, "leaseExpiresAt" DATETIME, "modelStartedAt" DATETIME,
 "notBefore" DATETIME NOT NULL, "stagingReceipt" TEXT, "resultAssetVersionId" TEXT, "errorCode" TEXT,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "finishedAt" DATETIME,
 FOREIGN KEY("batchId") REFERENCES "ImageJobBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY("resultAssetVersionId") REFERENCES "AssetVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CHECK("holdsModelSlot"=0 OR "status" IN ('generating','interrupted')),
 CHECK("status"!='succeeded' OR "resultAssetVersionId" IS NOT NULL),
 CHECK("status"!='saving' OR "stagingReceipt" IS NOT NULL),
 CHECK(("leaseToken" IS NULL)=("leaseExpiresAt" IS NULL))
);
CREATE UNIQUE INDEX "ImageJob_batchId_ordinal_key" ON "ImageJob"("batchId","ordinal");
CREATE INDEX "ImageJob_status_notBefore_createdAt_idx" ON "ImageJob"("status","notBefore","createdAt");
CREATE INDEX "ImageJob_holdsModelSlot_provider_ownerId_idx" ON "ImageJob"("holdsModelSlot","provider","ownerId");
CREATE INDEX "ImageJob_status_leaseExpiresAt_idx" ON "ImageJob"("status","leaseExpiresAt");
CREATE TABLE "ImageQueuePolicy" (
 "id" TEXT NOT NULL PRIMARY KEY CHECK("id"='default'),
 "globalLimit" INTEGER NOT NULL DEFAULT 3 CHECK("globalLimit" BETWEEN 1 AND 30),
 "providerLimit" INTEGER NOT NULL DEFAULT 2 CHECK("providerLimit" BETWEEN 1 AND 30),
 "userLimit" INTEGER NOT NULL DEFAULT 1 CHECK("userLimit" BETWEEN 1 AND 10),
 "storageLimit" INTEGER NOT NULL DEFAULT 2 CHECK("storageLimit" BETWEEN 1 AND 10),
 "leaseMs" INTEGER NOT NULL DEFAULT 120000 CHECK("leaseMs" BETWEEN 1000 AND 300000),
 "maxStorageAttempts" INTEGER NOT NULL DEFAULT 3 CHECK("maxStorageAttempts" BETWEEN 1 AND 5),
 "dispatchSequence" INTEGER NOT NULL DEFAULT 0
);
INSERT INTO "ImageQueuePolicy"("id") VALUES ('default');
CREATE TABLE "ImageProviderCapacity" ("provider" TEXT NOT NULL PRIMARY KEY,"limit" INTEGER NOT NULL CHECK("limit" BETWEEN 1 AND 30));
CREATE TABLE "ImageJobTurn" ("ownerId" TEXT NOT NULL PRIMARY KEY,"sequence" INTEGER NOT NULL DEFAULT 0, FOREIGN KEY("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE TRIGGER "ImageJobBatch_immutable" BEFORE UPDATE ON "ImageJobBatch" BEGIN SELECT RAISE(ABORT,'Image task batch snapshots are immutable'); END;
CREATE TRIGGER "ImageJobBatch_direction_scope" BEFORE INSERT ON "ImageJobBatch" WHEN NOT EXISTS (
 SELECT 1 FROM "CreationDirectionChoice" WHERE "id"=NEW."directionChoiceId" AND "schemeId"=NEW."schemeId" AND "inputRevision"=NEW."inputRevision"
) BEGIN SELECT RAISE(ABORT,'Image direction scope mismatch'); END;
CREATE TRIGGER "ImageJob_creator_scope" BEFORE INSERT ON "ImageJob" WHEN NOT EXISTS (
 SELECT 1 FROM "ImageJobBatch" WHERE "id"=NEW."batchId" AND "createdById"=NEW."ownerId"
) BEGIN SELECT RAISE(ABORT,'Image task creator mismatch'); END;
CREATE TRIGGER "ImageJob_input_immutable" BEFORE UPDATE ON "ImageJob" WHEN
 NEW."id" IS NOT OLD."id" OR NEW."batchId" IS NOT OLD."batchId" OR NEW."ownerId" IS NOT OLD."ownerId" OR
 NEW."ordinal" IS NOT OLD."ordinal" OR NEW."provider" IS NOT OLD."provider" OR NEW."descriptor" IS NOT OLD."descriptor" OR NEW."createdAt" IS NOT OLD."createdAt"
 BEGIN SELECT RAISE(ABORT,'Image task inputs are immutable'); END;
-- Each retry creates another explicit task/round; task history is never reset.
CREATE TRIGGER "ImageJobBatch_no_delete" BEFORE DELETE ON "ImageJobBatch" BEGIN SELECT RAISE(ABORT,'Image task history is retained'); END;
CREATE TRIGGER "ImageJob_no_delete" BEFORE DELETE ON "ImageJob" BEGIN SELECT RAISE(ABORT,'Image task history is retained'); END;
CREATE TRIGGER "ImageJob_output_immutable" BEFORE UPDATE ON "ImageJob" WHEN
 OLD."stagingReceipt" IS NOT NULL AND NEW."stagingReceipt" IS NOT OLD."stagingReceipt"
 BEGIN SELECT RAISE(ABORT,'Durable image output receipt is immutable'); END;
CREATE TRIGGER "ImageJob_terminal_immutable" BEFORE UPDATE ON "ImageJob" WHEN OLD."status" IN ('succeeded','failed')
 BEGIN SELECT RAISE(ABORT,'Completed image tasks cannot be rewritten'); END;
