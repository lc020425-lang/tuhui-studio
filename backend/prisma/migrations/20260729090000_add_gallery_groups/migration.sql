ALTER TABLE "GeneratedImage" ADD COLUMN "galleryGroupId" TEXT;

CREATE TABLE "GalleryGroup" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "coverImageId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "GalleryGroup_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "GeneratedImage_galleryGroupId_idx" ON "GeneratedImage"("galleryGroupId");
CREATE INDEX "GeneratedImage_userId_galleryGroupId_createdAt_idx"
  ON "GeneratedImage"("userId", "galleryGroupId", "createdAt");
CREATE INDEX "GalleryGroup_userId_updatedAt_idx" ON "GalleryGroup"("userId", "updatedAt");
