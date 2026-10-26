-- CreateTable
CREATE TABLE "AgentRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT,
    "schemeId" TEXT,
    "packId" TEXT,
    "packVersion" INTEGER,
    "skillId" TEXT NOT NULL,
    "skillVersion" INTEGER,
    "skillSnapshot" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "product" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "requirement" TEXT NOT NULL DEFAULT '',
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "mainCount" INTEGER NOT NULL,
    "detailCount" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "strength" DOUBLE PRECISION,
    "webSearch" BOOLEAN NOT NULL DEFAULT false,
    "productImageRefs" TEXT NOT NULL DEFAULT '[]',
    "referenceImageRefs" TEXT NOT NULL DEFAULT '[]',
    "requestMetadata" TEXT NOT NULL DEFAULT '{}',
    "trendBrief" TEXT NOT NULL DEFAULT '{}',
    "error" TEXT NOT NULL DEFAULT '',
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "AgentRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentShot" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "imageType" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "prompt" TEXT NOT NULL DEFAULT '',
    "negativePrompt" TEXT NOT NULL DEFAULT '',
    "size" TEXT NOT NULL DEFAULT '',
    "conversionDriver" TEXT NOT NULL DEFAULT 'visual',
    "onImageHeadline" TEXT NOT NULL DEFAULT '',
    "supportLabels" TEXT NOT NULL DEFAULT '[]',
    "styleLock" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "imageUrl" TEXT NOT NULL DEFAULT '',
    "generationId" TEXT NOT NULL DEFAULT '',
    "error" TEXT NOT NULL DEFAULT '',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "reviewerScore" DOUBLE PRECISION,
    "reviewerResult" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "AgentShot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentRun_userId_idempotencyKey_key" ON "AgentRun"("userId", "idempotencyKey");
CREATE INDEX "AgentRun_userId_createdAt_idx" ON "AgentRun"("userId", "createdAt");
CREATE INDEX "AgentRun_userId_status_updatedAt_idx" ON "AgentRun"("userId", "status", "updatedAt");
CREATE INDEX "AgentRun_status_updatedAt_idx" ON "AgentRun"("status", "updatedAt");
CREATE INDEX "AgentRun_projectId_createdAt_idx" ON "AgentRun"("projectId", "createdAt");
CREATE INDEX "AgentRun_schemeId_createdAt_idx" ON "AgentRun"("schemeId", "createdAt");
CREATE UNIQUE INDEX "AgentShot_runId_position_key" ON "AgentShot"("runId", "position");
CREATE INDEX "AgentShot_runId_status_idx" ON "AgentShot"("runId", "status");
CREATE INDEX "AgentShot_generationId_idx" ON "AgentShot"("generationId");

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentShot" ADD CONSTRAINT "AgentShot_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
