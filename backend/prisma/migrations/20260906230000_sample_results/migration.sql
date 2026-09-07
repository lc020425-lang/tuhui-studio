-- Additive only. No alteration or adoption of existing workspaces or image rows.
CREATE TABLE "ImageJobStoredResult" (
 "jobId" TEXT NOT NULL PRIMARY KEY,"assetVersionId" TEXT NOT NULL,"receiptKey" TEXT NOT NULL,"checksum" TEXT NOT NULL,"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY("jobId") REFERENCES "ImageJob"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY("assetVersionId") REFERENCES "AssetVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ImageJobStoredResult_assetVersionId_key" ON "ImageJobStoredResult"("assetVersionId");
CREATE TRIGGER "ImageJobStoredResult_no_update" BEFORE UPDATE ON "ImageJobStoredResult" BEGIN SELECT RAISE(ABORT,'Stored task result is immutable'); END;
CREATE TRIGGER "ImageJobStoredResult_no_delete" BEFORE DELETE ON "ImageJobStoredResult" BEGIN SELECT RAISE(ABORT,'Stored task result is retained'); END;
CREATE TRIGGER "ImageJobStoredResult_scope" BEFORE INSERT ON "ImageJobStoredResult" WHEN NOT EXISTS (
 SELECT 1 FROM "ImageJob" j JOIN "ImageJobBatch" b ON b.id=j.batchId JOIN "CreationScheme" s ON s.id=b.schemeId
 JOIN "AssetVersion" v ON v.id=NEW.assetVersionId JOIN "Asset" a ON a.id=v.assetId
 WHERE j.id=NEW.jobId AND j.status='saving' AND a.ownerId=j.ownerId AND a.createdById=j.ownerId AND a.schemeId=b.schemeId AND a.projectId=s.projectId AND a.visibility='private' AND a.deletedAt IS NULL AND v.checksum=NEW.checksum AND json_extract(j.stagingReceipt,'$.key')=NEW.receiptKey AND json_extract(j.stagingReceipt,'$.checksum')=NEW.checksum
) BEGIN SELECT RAISE(ABORT,'Stored task result scope mismatch'); END;
CREATE TABLE "CreationSampleChoice" (
 "id" TEXT NOT NULL PRIMARY KEY,"schemeId" TEXT NOT NULL,"jobId" TEXT NOT NULL,"assetVersionId" TEXT NOT NULL,
 "inputRevision" INTEGER NOT NULL CHECK("inputRevision">0),"directionChoiceId" TEXT NOT NULL,"createdById" TEXT NOT NULL,"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY("schemeId") REFERENCES "CreationWorkspace"("schemeId") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY("jobId") REFERENCES "ImageJob"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY("assetVersionId") REFERENCES "AssetVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY("directionChoiceId") REFERENCES "CreationDirectionChoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "CreationSampleChoice_schemeId_createdAt_idx" ON "CreationSampleChoice"("schemeId","createdAt");
CREATE TRIGGER "CreationSampleChoice_no_update" BEFORE UPDATE ON "CreationSampleChoice" BEGIN SELECT RAISE(ABORT,'Sample choices are immutable'); END;
CREATE TRIGGER "CreationSampleChoice_no_delete" BEFORE DELETE ON "CreationSampleChoice" BEGIN SELECT RAISE(ABORT,'Sample history is retained'); END;
CREATE TRIGGER "CreationSampleChoice_scope" BEFORE INSERT ON "CreationSampleChoice" WHEN NOT EXISTS (
 SELECT 1 FROM "ImageJob" j JOIN "ImageJobBatch" b ON b.id=j.batchId WHERE j.id=NEW.jobId AND j.status='succeeded'
 AND j.resultAssetVersionId=NEW.assetVersionId AND b.schemeId=NEW.schemeId AND b.inputRevision=NEW.inputRevision AND b.directionChoiceId=NEW.directionChoiceId
) BEGIN SELECT RAISE(ABORT,'Only a successful scoped task can become a sample'); END;
CREATE TABLE "CreationSampleCursor" (
 "schemeId" TEXT NOT NULL PRIMARY KEY,"choiceId" TEXT NOT NULL,"updatedAt" DATETIME NOT NULL,
 FOREIGN KEY("schemeId") REFERENCES "CreationWorkspace"("schemeId") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY("choiceId") REFERENCES "CreationSampleChoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CreationSampleCursor_choiceId_key" ON "CreationSampleCursor"("choiceId");
CREATE TRIGGER "CreationSampleCursor_insert_scope" BEFORE INSERT ON "CreationSampleCursor" WHEN NOT EXISTS (SELECT 1 FROM "CreationSampleChoice" c WHERE c.id=NEW.choiceId AND c.schemeId=NEW.schemeId) BEGIN SELECT RAISE(ABORT,'Sample cursor scope mismatch'); END;
CREATE TRIGGER "CreationSampleCursor_update_scope" BEFORE UPDATE ON "CreationSampleCursor" WHEN NEW.schemeId IS NOT OLD.schemeId OR NOT EXISTS (SELECT 1 FROM "CreationSampleChoice" c WHERE c.id=NEW.choiceId AND c.schemeId=NEW.schemeId) BEGIN SELECT RAISE(ABORT,'Sample cursor scope mismatch'); END;
