-- RedefineTable
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

UPDATE "GeneratedImage"
SET "galleryGroupId" = NULL
WHERE "galleryGroupId" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "GalleryGroup"
    WHERE "GalleryGroup"."id" = "GeneratedImage"."galleryGroupId"
  );

CREATE TABLE "new_GeneratedImage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "prompt" TEXT NOT NULL,
    "negPrompt" TEXT NOT NULL DEFAULT '',
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "style" TEXT NOT NULL DEFAULT 'default',
    "width" INTEGER NOT NULL DEFAULT 1024,
    "height" INTEGER NOT NULL DEFAULT 1024,
    "quality" TEXT NOT NULL DEFAULT 'standard',
    "imageUrl" TEXT NOT NULL,
    "thumbnailUrl" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'completed',
    "error" TEXT,
    "duration" INTEGER NOT NULL DEFAULT 0,
    "ipAddress" TEXT NOT NULL DEFAULT '',
    "mode" TEXT NOT NULL DEFAULT 'txt2img',
    "sourceImageUrl" TEXT NOT NULL DEFAULT '',
    "storageDir" TEXT NOT NULL DEFAULT '',
    "accessToken" TEXT NOT NULL DEFAULT '',
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "isFavorite" BOOLEAN NOT NULL DEFAULT false,
    "tags" TEXT NOT NULL DEFAULT '',
    "userId" TEXT,
    "galleryGroupId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GeneratedImage_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "GeneratedImage_galleryGroupId_fkey"
      FOREIGN KEY ("galleryGroupId") REFERENCES "GalleryGroup" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

INSERT INTO "new_GeneratedImage" (
    "accessToken", "createdAt", "duration", "error", "galleryGroupId", "height", "id",
    "imageUrl", "ipAddress", "isFavorite", "isPublic", "mode", "model", "negPrompt",
    "prompt", "provider", "quality", "sourceImageUrl", "status", "storageDir", "style",
    "tags", "thumbnailUrl", "userId", "width"
)
SELECT
    "accessToken", "createdAt", "duration", "error", "galleryGroupId", "height", "id",
    "imageUrl", "ipAddress", "isFavorite", "isPublic", "mode", "model", "negPrompt",
    "prompt", "provider", "quality", "sourceImageUrl", "status", "storageDir", "style",
    "tags", "thumbnailUrl", "userId", "width"
FROM "GeneratedImage";

DROP TABLE "GeneratedImage";
ALTER TABLE "new_GeneratedImage" RENAME TO "GeneratedImage";

CREATE INDEX "GeneratedImage_createdAt_idx" ON "GeneratedImage"("createdAt");
CREATE INDEX "GeneratedImage_provider_idx" ON "GeneratedImage"("provider");
CREATE INDEX "GeneratedImage_status_idx" ON "GeneratedImage"("status");
CREATE INDEX "GeneratedImage_imageUrl_idx" ON "GeneratedImage"("imageUrl");
CREATE INDEX "GeneratedImage_thumbnailUrl_idx" ON "GeneratedImage"("thumbnailUrl");
CREATE INDEX "GeneratedImage_userId_idx" ON "GeneratedImage"("userId");
CREATE INDEX "GeneratedImage_userId_createdAt_idx" ON "GeneratedImage"("userId", "createdAt");
CREATE INDEX "GeneratedImage_galleryGroupId_idx" ON "GeneratedImage"("galleryGroupId");
CREATE INDEX "GeneratedImage_userId_galleryGroupId_createdAt_idx"
  ON "GeneratedImage"("userId", "galleryGroupId", "createdAt");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
