-- 模型路由：逻辑模型（用户可见的稳定模型名）、渠道绑定（优先级/故障切换）与渠道健康状态。
-- CreateTable
CREATE TABLE "LogicalModel" (
    "id" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "managed" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LogicalModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LogicalModelBinding" (
    "id" TEXT NOT NULL,
    "logicalModelId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "upstreamModel" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LogicalModelBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelChannelHealth" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "upstreamModel" TEXT NOT NULL,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "cooldownUntil" TIMESTAMP(3),
    "lastError" TEXT NOT NULL DEFAULT '',
    "lastFailureAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ModelChannelHealth_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LogicalModel_capability_enabled_sortOrder_idx" ON "LogicalModel"("capability", "enabled", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "LogicalModel_capability_slug_key" ON "LogicalModel"("capability", "slug");

-- CreateIndex
CREATE INDEX "LogicalModelBinding_provider_idx" ON "LogicalModelBinding"("provider");

-- CreateIndex
CREATE UNIQUE INDEX "LogicalModelBinding_logicalModelId_provider_upstreamModel_key" ON "LogicalModelBinding"("logicalModelId", "provider", "upstreamModel");

-- CreateIndex
CREATE UNIQUE INDEX "ModelChannelHealth_provider_upstreamModel_key" ON "ModelChannelHealth"("provider", "upstreamModel");

-- AddForeignKey
ALTER TABLE "LogicalModelBinding" ADD CONSTRAINT "LogicalModelBinding_logicalModelId_fkey" FOREIGN KEY ("logicalModelId") REFERENCES "LogicalModel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LogicalModelBinding" ADD CONSTRAINT "LogicalModelBinding_provider_fkey" FOREIGN KEY ("provider") REFERENCES "ApiConfig"("provider") ON DELETE CASCADE ON UPDATE CASCADE;

