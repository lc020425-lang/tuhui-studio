ALTER TABLE "AgentChatMessage" ADD COLUMN "requestKey" TEXT, ADD COLUMN "cancelRequestedAt" TIMESTAMP(3), ADD COLUMN "leaseExpiresAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "AgentChatMessage_sessionId_requestKey_key" ON "AgentChatMessage"("sessionId", "requestKey");
CREATE INDEX "AgentChatMessage_status_leaseExpiresAt_idx" ON "AgentChatMessage"("status", "leaseExpiresAt");
