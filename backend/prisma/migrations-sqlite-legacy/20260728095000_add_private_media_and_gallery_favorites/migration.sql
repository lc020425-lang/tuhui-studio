ALTER TABLE "GeneratedImage" ADD COLUMN "accessToken" TEXT NOT NULL DEFAULT '';

CREATE TABLE "GalleryFavorite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "imageId" TEXT NOT NULL,
    "visitorId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GalleryFavorite_imageId_fkey"
      FOREIGN KEY ("imageId") REFERENCES "GeneratedImage" ("id")
      ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "GalleryFavorite_imageId_visitorId_key"
  ON "GalleryFavorite"("imageId", "visitorId");
CREATE INDEX "GalleryFavorite_visitorId_idx"
  ON "GalleryFavorite"("visitorId");
