-- CreateIndex
CREATE INDEX "GeneratedImage_userId_status_galleryGroupId_createdAt_idx" ON "GeneratedImage"("userId", "status", "galleryGroupId", "createdAt");

-- CreateIndex
CREATE INDEX "GeneratedImage_isPublic_accessToken_idx" ON "GeneratedImage"("isPublic", "accessToken");

-- CreateIndex
CREATE INDEX "GeneratedImage_userId_style_status_idx" ON "GeneratedImage"("userId", "style", "status");
