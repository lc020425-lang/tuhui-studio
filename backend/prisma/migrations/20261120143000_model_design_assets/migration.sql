-- CreateTable
CREATE TABLE "ModelDesignAsset" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT '',
    "subCategory" TEXT NOT NULL DEFAULT '',
    "tags" TEXT NOT NULL DEFAULT '[]',
    "promptHint" TEXT NOT NULL DEFAULT '',
    "imageFile" TEXT NOT NULL,
    "thumbFile" TEXT NOT NULL DEFAULT '',
    "depthFile" TEXT NOT NULL DEFAULT '',
    "mimeType" TEXT NOT NULL DEFAULT 'image/webp',
    "width" INTEGER NOT NULL DEFAULT 0,
    "height" INTEGER NOT NULL DEFAULT 0,
    "sizeBytes" INTEGER NOT NULL DEFAULT 0,
    "storageDir" TEXT NOT NULL DEFAULT '',
    "scope" TEXT NOT NULL DEFAULT 'team',
    "isNsfw" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ModelDesignAsset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ModelDesignAsset_kind_createdAt_idx" ON "ModelDesignAsset"("kind", "createdAt");

-- CreateIndex
CREATE INDEX "ModelDesignAsset_userId_kind_createdAt_idx" ON "ModelDesignAsset"("userId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "ModelDesignAsset_scope_kind_isNsfw_idx" ON "ModelDesignAsset"("scope", "kind", "isNsfw");

-- AddForeignKey
ALTER TABLE "ModelDesignAsset" ADD CONSTRAINT "ModelDesignAsset_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
