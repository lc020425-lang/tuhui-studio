-- Keep the physical storage root for an image so a later upload directory
-- change does not orphan existing media.
ALTER TABLE "GeneratedImage" ADD COLUMN "storageDir" TEXT NOT NULL DEFAULT '';

-- One row per server-local day provides an atomic generation quota counter.
CREATE TABLE "DailyGenerationQuota" (
    "date" TEXT NOT NULL PRIMARY KEY,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);
