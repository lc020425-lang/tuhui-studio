-- AlterTable
ALTER TABLE "GeneratedImage" ADD COLUMN "lifecycle" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "GeneratedImage" ADD COLUMN "keptAt" DATETIME;
ALTER TABLE "GeneratedImage" ADD COLUMN "discardedAt" DATETIME;

-- Preserve existing completed images as kept so production galleries are not treated as waste.
UPDATE "GeneratedImage"
SET "lifecycle" = 'kept', "keptAt" = "createdAt"
WHERE "status" = 'completed';

-- CreateIndex
CREATE INDEX "GeneratedImage_lifecycle_idx" ON "GeneratedImage"("lifecycle");

-- CreateIndex
CREATE INDEX "GeneratedImage_status_lifecycle_createdAt_idx" ON "GeneratedImage"("status", "lifecycle", "createdAt");
