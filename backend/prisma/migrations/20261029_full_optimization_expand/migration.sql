-- 仅扩展字段；所有历史记录保留，新幂等键为 NULL 时允许同一用户多行。
ALTER TABLE "ApiConfig" ADD COLUMN "capabilityVerification" TEXT;

ALTER TABLE "AgentChatMessage"
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "textOffset" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "requestHash" TEXT;

ALTER TABLE "GeneratedImage" ADD COLUMN "requestHash" TEXT;
CREATE INDEX "GeneratedImage_userId_requestHash_idx" ON "GeneratedImage"("userId", "requestHash");

ALTER TABLE "GeneratedVideo"
  ADD COLUMN "requestKey" TEXT,
  ADD COLUMN "requestHash" TEXT,
  ADD COLUMN "providerRequestId" TEXT,
  ADD COLUMN "acceptanceState" TEXT NOT NULL DEFAULT 'not_submitted',
  ADD COLUMN "pollOwner" TEXT,
  ADD COLUMN "pollLeaseUntil" TIMESTAMP(3),
  ADD COLUMN "pollEpoch" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "GeneratedVideo_userId_requestKey_key" ON "GeneratedVideo"("userId", "requestKey");
CREATE INDEX "GeneratedVideo_status_pollLeaseUntil_idx" ON "GeneratedVideo"("status", "pollLeaseUntil");
