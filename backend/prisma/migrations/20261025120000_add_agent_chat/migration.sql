-- CreateTable
CREATE TABLE "AgentChatSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "provider" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentChatSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentChatMessage" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "trace" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'completed',
    "error" TEXT NOT NULL DEFAULT '',
    "imageCount" INTEGER NOT NULL DEFAULT 0,
    "provider" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "AgentChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentChatImage" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "generationId" TEXT,
    "prompt" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentChatImage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentChatSession_userId_updatedAt_idx" ON "AgentChatSession"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "AgentChatMessage_sessionId_position_idx" ON "AgentChatMessage"("sessionId", "position");

-- CreateIndex
CREATE INDEX "AgentChatMessage_sessionId_createdAt_idx" ON "AgentChatMessage"("sessionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgentChatImage_generationId_key" ON "AgentChatImage"("generationId");

-- CreateIndex
CREATE INDEX "AgentChatImage_messageId_idx" ON "AgentChatImage"("messageId");

-- CreateIndex
CREATE INDEX "AgentChatImage_status_idx" ON "AgentChatImage"("status");

-- CreateIndex
CREATE UNIQUE INDEX "AgentChatImage_messageId_position_key" ON "AgentChatImage"("messageId", "position");

-- AddForeignKey
ALTER TABLE "AgentChatSession" ADD CONSTRAINT "AgentChatSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentChatMessage" ADD CONSTRAINT "AgentChatMessage_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentChatImage" ADD CONSTRAINT "AgentChatImage_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "AgentChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentChatImage" ADD CONSTRAINT "AgentChatImage_generationId_fkey" FOREIGN KEY ("generationId") REFERENCES "GeneratedImage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

