-- 创作 Agent：会话、消息、运行（Run）与任务（Task）。图片结果引用 GeneratedImage。
-- CreateTable
CREATE TABLE "CreativeConversation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreativeConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreativeMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "attachments" TEXT NOT NULL DEFAULT '[]',
    "runId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreativeMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreativeRun" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userMessageId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "prompt" TEXT NOT NULL,
    "skillIds" TEXT NOT NULL DEFAULT '[]',
    "skillSnapshot" TEXT NOT NULL DEFAULT '[]',
    "smartPlanning" BOOLEAN NOT NULL DEFAULT true,
    "requestedModel" TEXT NOT NULL DEFAULT '',
    "preferences" TEXT NOT NULL DEFAULT '{}',
    "referenceImages" TEXT NOT NULL DEFAULT '[]',
    "plannerModel" TEXT NOT NULL DEFAULT '',
    "plan" TEXT NOT NULL DEFAULT '{}',
    "reply" TEXT NOT NULL DEFAULT '',
    "error" TEXT NOT NULL DEFAULT '',
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "CreativeRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreativeTask" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "provider" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "prompt" TEXT NOT NULL DEFAULT '',
    "negativePrompt" TEXT NOT NULL DEFAULT '',
    "params" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "generationIds" TEXT NOT NULL DEFAULT '[]',
    "reviews" TEXT NOT NULL DEFAULT '{}',
    "result" TEXT NOT NULL DEFAULT '',
    "error" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "CreativeTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CreativeConversation_userId_updatedAt_idx" ON "CreativeConversation"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "CreativeMessage_conversationId_createdAt_idx" ON "CreativeMessage"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "CreativeMessage_runId_idx" ON "CreativeMessage"("runId");

-- CreateIndex
CREATE INDEX "CreativeRun_conversationId_createdAt_idx" ON "CreativeRun"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "CreativeRun_status_updatedAt_idx" ON "CreativeRun"("status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CreativeRun_userId_idempotencyKey_key" ON "CreativeRun"("userId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "CreativeTask_runId_status_idx" ON "CreativeTask"("runId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CreativeTask_runId_position_key" ON "CreativeTask"("runId", "position");

-- AddForeignKey
ALTER TABLE "CreativeConversation" ADD CONSTRAINT "CreativeConversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreativeMessage" ADD CONSTRAINT "CreativeMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "CreativeConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreativeRun" ADD CONSTRAINT "CreativeRun_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "CreativeConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreativeTask" ADD CONSTRAINT "CreativeTask_runId_fkey" FOREIGN KEY ("runId") REFERENCES "CreativeRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

