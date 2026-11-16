-- Add only archive bookkeeping. Never infer generation, billing or playability
-- from a historical remote URL, and never rewrite a task's status/IDs/URL.
BEGIN;
ALTER TABLE "GeneratedVideo"
  ADD COLUMN "archiveSourceUrl" TEXT,
  ADD COLUMN "archiveAttempts" INTEGER NOT NULL DEFAULT 0 CHECK ("archiveAttempts" >= 0),
  ADD COLUMN "archiveNextAttemptAt" TIMESTAMP(3),
  ADD COLUMN "archiveReviewRequired" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "archiveErrorCode" TEXT;
CREATE INDEX "GeneratedVideo_archive_due_idx"
  ON "GeneratedVideo" (status, "archiveReviewRequired", "archiveNextAttemptAt");
COMMIT;
