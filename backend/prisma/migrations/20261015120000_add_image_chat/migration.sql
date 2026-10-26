-- CreateTable
CREATE TABLE "ImageChatSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "aspectRatio" TEXT NOT NULL DEFAULT '1:1',
    "imageSize" TEXT NOT NULL DEFAULT '1K',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImageChatSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImageChatTurn" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "parentTurnId" TEXT,
    "position" INTEGER NOT NULL,
    "userText" TEXT NOT NULL,
    "referenceImages" TEXT NOT NULL DEFAULT '[]',
    "generationId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "modelParts" TEXT NOT NULL DEFAULT '[]',
    "modelText" TEXT NOT NULL DEFAULT '',
    "error" TEXT NOT NULL DEFAULT '',
    "aspectRatio" TEXT NOT NULL DEFAULT '1:1',
    "imageSize" TEXT NOT NULL DEFAULT '1K',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ImageChatTurn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ImageChatSession_userId_updatedAt_idx" ON "ImageChatSession"("userId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ImageChatTurn_generationId_key" ON "ImageChatTurn"("generationId");

-- CreateIndex
CREATE INDEX "ImageChatTurn_sessionId_position_idx" ON "ImageChatTurn"("sessionId", "position");

-- CreateIndex
CREATE INDEX "ImageChatTurn_parentTurnId_idx" ON "ImageChatTurn"("parentTurnId");

-- AddForeignKey
ALTER TABLE "ImageChatSession" ADD CONSTRAINT "ImageChatSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImageChatTurn" ADD CONSTRAINT "ImageChatTurn_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ImageChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImageChatTurn" ADD CONSTRAINT "ImageChatTurn_generationId_fkey" FOREIGN KEY ("generationId") REFERENCES "GeneratedImage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
