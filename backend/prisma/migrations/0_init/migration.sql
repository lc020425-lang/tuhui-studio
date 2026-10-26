-- CreateTable
CREATE TABLE "Admin" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "isBootstrap" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Admin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "dailyGenerationQuota" INTEGER NOT NULL DEFAULT 50,
    "canUseWorkspace" BOOLEAN NOT NULL DEFAULT true,
    "canUseProductTools" BOOLEAN NOT NULL DEFAULT true,
    "canUseProductSuite" BOOLEAN NOT NULL DEFAULT true,
    "canUseGallery" BOOLEAN NOT NULL DEFAULT true,
    "canUseSharedPresets" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserDailyGenerationQuota" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserDailyGenerationQuota_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiConfig" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "displayName" TEXT,
    "apiProtocol" TEXT NOT NULL DEFAULT 'openai-images',
    "apiKey" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "models" TEXT NOT NULL,
    "capabilities" TEXT,
    "baseUrl" TEXT,
    "proxyUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApiConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GeneratedImage" (
    "id" TEXT NOT NULL,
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
    "diagnostics" TEXT NOT NULL DEFAULT '{}',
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
    "lifecycle" TEXT NOT NULL DEFAULT 'active',
    "keptAt" TIMESTAMP(3),
    "discardedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GeneratedImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GeneratedVideo" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "negativePrompt" TEXT NOT NULL DEFAULT '',
    "mode" TEXT NOT NULL DEFAULT 'text',
    "sourceImageUrl" TEXT NOT NULL DEFAULT '',
    "keyframeUrls" TEXT NOT NULL DEFAULT '[]',
    "remoteTaskId" TEXT NOT NULL DEFAULT '',
    "remoteVideoId" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "videoUrl" TEXT NOT NULL DEFAULT '',
    "storageDir" TEXT NOT NULL DEFAULT '',
    "error" TEXT,
    "width" INTEGER NOT NULL DEFAULT 1152,
    "height" INTEGER NOT NULL DEFAULT 768,
    "numFrames" INTEGER NOT NULL DEFAULT 121,
    "frameRate" INTEGER NOT NULL DEFAULT 24,
    "numInferenceSteps" INTEGER,
    "seed" INTEGER,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GeneratedVideo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GalleryGroup" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "coverImageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GalleryGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GalleryFavorite" (
    "id" TEXT NOT NULL,
    "imageId" TEXT NOT NULL,
    "visitorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GalleryFavorite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyGenerationQuota" (
    "date" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyGenerationQuota_pkey" PRIMARY KEY ("date")
);

-- CreateTable
CREATE TABLE "SiteConfig" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductSuitePreset" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "referenceImages" TEXT NOT NULL,
    "templates" TEXT NOT NULL,
    "storageDir" TEXT NOT NULL DEFAULT '',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductSuitePreset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductCategoryPreset" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "templates" TEXT NOT NULL,
    "subcategories" TEXT NOT NULL DEFAULT '[]',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductCategoryPreset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommercePlatform" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "rules" TEXT NOT NULL DEFAULT '{}',
    "rulesVersion" INTEGER NOT NULL DEFAULT 1,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommercePlatform_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductProject" (
    "id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "productRules" TEXT NOT NULL DEFAULT '{}',
    "visibility" TEXT NOT NULL DEFAULT 'internal',
    "ownerId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreationScheme" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "platformId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "visibility" TEXT NOT NULL DEFAULT 'inherit',
    "stage" TEXT NOT NULL DEFAULT 'requirements',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "requirements" TEXT NOT NULL DEFAULT '',
    "draft" TEXT NOT NULL DEFAULT '{}',
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreationScheme_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageStat" (
    "id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "success" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "avgDuration" DOUBLE PRECISION NOT NULL DEFAULT 0,

    CONSTRAINT "UsageStat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Admin_username_key" ON "Admin"("username");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE INDEX "User_createdAt_idx" ON "User"("createdAt");

-- CreateIndex
CREATE INDEX "User_isActive_idx" ON "User"("isActive");

-- CreateIndex
CREATE INDEX "UserDailyGenerationQuota_date_idx" ON "UserDailyGenerationQuota"("date");

-- CreateIndex
CREATE UNIQUE INDEX "UserDailyGenerationQuota_userId_date_key" ON "UserDailyGenerationQuota"("userId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "ApiConfig_provider_key" ON "ApiConfig"("provider");

-- CreateIndex
CREATE INDEX "GeneratedImage_createdAt_idx" ON "GeneratedImage"("createdAt");

-- CreateIndex
CREATE INDEX "GeneratedImage_provider_idx" ON "GeneratedImage"("provider");

-- CreateIndex
CREATE INDEX "GeneratedImage_status_idx" ON "GeneratedImage"("status");

-- CreateIndex
CREATE INDEX "GeneratedImage_imageUrl_idx" ON "GeneratedImage"("imageUrl");

-- CreateIndex
CREATE INDEX "GeneratedImage_thumbnailUrl_idx" ON "GeneratedImage"("thumbnailUrl");

-- CreateIndex
CREATE INDEX "GeneratedImage_userId_idx" ON "GeneratedImage"("userId");

-- CreateIndex
CREATE INDEX "GeneratedImage_userId_createdAt_idx" ON "GeneratedImage"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "GeneratedImage_galleryGroupId_idx" ON "GeneratedImage"("galleryGroupId");

-- CreateIndex
CREATE INDEX "GeneratedImage_userId_galleryGroupId_createdAt_idx" ON "GeneratedImage"("userId", "galleryGroupId", "createdAt");

-- CreateIndex
CREATE INDEX "GeneratedImage_userId_status_galleryGroupId_createdAt_idx" ON "GeneratedImage"("userId", "status", "galleryGroupId", "createdAt");

-- CreateIndex
CREATE INDEX "GeneratedImage_isPublic_accessToken_idx" ON "GeneratedImage"("isPublic", "accessToken");

-- CreateIndex
CREATE INDEX "GeneratedImage_userId_style_status_idx" ON "GeneratedImage"("userId", "style", "status");

-- CreateIndex
CREATE INDEX "GeneratedImage_lifecycle_idx" ON "GeneratedImage"("lifecycle");

-- CreateIndex
CREATE INDEX "GeneratedImage_status_lifecycle_createdAt_idx" ON "GeneratedImage"("status", "lifecycle", "createdAt");

-- CreateIndex
CREATE INDEX "GeneratedVideo_userId_createdAt_idx" ON "GeneratedVideo"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "GeneratedVideo_userId_status_idx" ON "GeneratedVideo"("userId", "status");

-- CreateIndex
CREATE INDEX "GeneratedVideo_remoteVideoId_idx" ON "GeneratedVideo"("remoteVideoId");

-- CreateIndex
CREATE INDEX "GalleryGroup_userId_updatedAt_idx" ON "GalleryGroup"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "GalleryFavorite_visitorId_idx" ON "GalleryFavorite"("visitorId");

-- CreateIndex
CREATE UNIQUE INDEX "GalleryFavorite_imageId_visitorId_key" ON "GalleryFavorite"("imageId", "visitorId");

-- CreateIndex
CREATE UNIQUE INDEX "SiteConfig_key_key" ON "SiteConfig"("key");

-- CreateIndex
CREATE INDEX "ProductSuitePreset_region_idx" ON "ProductSuitePreset"("region");

-- CreateIndex
CREATE INDEX "ProductSuitePreset_platform_idx" ON "ProductSuitePreset"("platform");

-- CreateIndex
CREATE INDEX "ProductSuitePreset_isActive_idx" ON "ProductSuitePreset"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ProductCategoryPreset_name_key" ON "ProductCategoryPreset"("name");

-- CreateIndex
CREATE INDEX "ProductCategoryPreset_isActive_idx" ON "ProductCategoryPreset"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "CommercePlatform_name_key" ON "CommercePlatform"("name");

-- CreateIndex
CREATE INDEX "CommercePlatform_isActive_sortOrder_idx" ON "CommercePlatform"("isActive", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "ProductProject_sku_key" ON "ProductProject"("sku");

-- CreateIndex
CREATE INDEX "ProductProject_ownerId_archivedAt_idx" ON "ProductProject"("ownerId", "archivedAt");

-- CreateIndex
CREATE INDEX "ProductProject_visibility_updatedAt_idx" ON "ProductProject"("visibility", "updatedAt");

-- CreateIndex
CREATE INDEX "CreationScheme_projectId_archivedAt_updatedAt_idx" ON "CreationScheme"("projectId", "archivedAt", "updatedAt");

-- CreateIndex
CREATE INDEX "CreationScheme_platformId_idx" ON "CreationScheme"("platformId");

-- CreateIndex
CREATE INDEX "CreationScheme_ownerId_idx" ON "CreationScheme"("ownerId");

-- CreateIndex
CREATE INDEX "UsageStat_date_idx" ON "UsageStat"("date");

-- CreateIndex
CREATE UNIQUE INDEX "UsageStat_date_provider_key" ON "UsageStat"("date", "provider");

-- AddForeignKey
ALTER TABLE "UserDailyGenerationQuota" ADD CONSTRAINT "UserDailyGenerationQuota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GeneratedImage" ADD CONSTRAINT "GeneratedImage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GeneratedImage" ADD CONSTRAINT "GeneratedImage_galleryGroupId_fkey" FOREIGN KEY ("galleryGroupId") REFERENCES "GalleryGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GeneratedVideo" ADD CONSTRAINT "GeneratedVideo_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GalleryGroup" ADD CONSTRAINT "GalleryGroup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GalleryFavorite" ADD CONSTRAINT "GalleryFavorite_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "GeneratedImage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductProject" ADD CONSTRAINT "ProductProject_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductProject" ADD CONSTRAINT "ProductProject_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreationScheme" ADD CONSTRAINT "CreationScheme_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "ProductProject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreationScheme" ADD CONSTRAINT "CreationScheme_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "CommercePlatform"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreationScheme" ADD CONSTRAINT "CreationScheme_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreationScheme" ADD CONSTRAINT "CreationScheme_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
