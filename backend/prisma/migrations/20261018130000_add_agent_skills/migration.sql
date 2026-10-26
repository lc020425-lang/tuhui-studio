-- Agent Skill 库：统一保存创作 Agent、工作台和电商套图使用的 Skill。
-- CreateTable
CREATE TABLE "AgentSkill" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "plannerSummary" TEXT NOT NULL DEFAULT '',
    "instructions" TEXT NOT NULL,
    "promptSuffix" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "keywords" TEXT NOT NULL DEFAULT '[]',
    "workspaces" TEXT NOT NULL DEFAULT '["agent"]',
    "action" TEXT NOT NULL DEFAULT 'generate',
    "requiresReference" BOOLEAN NOT NULL DEFAULT false,
    "defaultConfig" TEXT NOT NULL DEFAULT '{}',
    "analysisFocus" TEXT NOT NULL DEFAULT '[]',
    "taskPlan" TEXT NOT NULL DEFAULT '[]',
    "qualityRules" TEXT NOT NULL DEFAULT '[]',
    "source" TEXT NOT NULL DEFAULT 'custom',
    "sourceUrl" TEXT NOT NULL DEFAULT '',
    "sourceRepository" TEXT NOT NULL DEFAULT '',
    "sourcePath" TEXT NOT NULL DEFAULT '',
    "sourceCommit" TEXT NOT NULL DEFAULT '',
    "sourceContentHash" TEXT NOT NULL DEFAULT '',
    "license" TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentSkill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentSkill_enabled_sortOrder_idx" ON "AgentSkill"("enabled", "sortOrder");

