-- 无损分支仅扩展会话字段，不变更历史消息、附件或图片任务。
ALTER TABLE "AgentChatSession"
  ADD COLUMN "branchRequestKey" TEXT,
  ADD COLUMN "branchRequestHash" TEXT,
  ADD COLUMN "branchMeta" TEXT NOT NULL DEFAULT '{}';

CREATE UNIQUE INDEX "AgentChatSession_userId_branchRequestKey_key"
  ON "AgentChatSession"("userId", "branchRequestKey");
