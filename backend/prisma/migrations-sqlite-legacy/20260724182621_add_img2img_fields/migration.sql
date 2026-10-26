-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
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
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "isFavorite" BOOLEAN NOT NULL DEFAULT false,
    "tags" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_GeneratedImage" ("createdAt", "duration", "error", "height", "id", "imageUrl", "ipAddress", "isFavorite", "isPublic", "model", "negPrompt", "prompt", "provider", "quality", "status", "style", "tags", "thumbnailUrl", "width") SELECT "createdAt", "duration", "error", "height", "id", "imageUrl", "ipAddress", "isFavorite", "isPublic", "model", "negPrompt", "prompt", "provider", "quality", "status", "style", "tags", "thumbnailUrl", "width" FROM "GeneratedImage";
DROP TABLE "GeneratedImage";
ALTER TABLE "new_GeneratedImage" RENAME TO "GeneratedImage";
CREATE INDEX "GeneratedImage_createdAt_idx" ON "GeneratedImage"("createdAt");
CREATE INDEX "GeneratedImage_provider_idx" ON "GeneratedImage"("provider");
CREATE INDEX "GeneratedImage_status_idx" ON "GeneratedImage"("status");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
