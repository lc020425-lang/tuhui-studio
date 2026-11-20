ALTER TABLE "GeneratedVideo" ADD COLUMN "submissionOwner" TEXT, ADD COLUMN "submissionLeaseUntil" TIMESTAMP(3);
-- Pre-idempotency rows have no evidence that dispatch did not happen.
UPDATE "GeneratedVideo" SET "acceptanceState"='unknown_acceptance' WHERE "requestHash" IS NULL AND status='queued' AND "acceptanceState"='not_submitted' AND "remoteTaskId"='' AND "remoteVideoId"='';
CREATE INDEX "GeneratedVideo_acceptanceState_submissionLeaseUntil_idx" ON "GeneratedVideo"("acceptanceState", "submissionLeaseUntil");
ALTER TABLE "GeneratedImage" ADD COLUMN "action" TEXT NOT NULL DEFAULT 'workspace', ADD COLUMN "phase" TEXT, ADD COLUMN "agentMessageId" TEXT;
-- Historical diagnostics were plain text and may be empty or malformed.
CREATE FUNCTION pg_temp.tuhui_json(raw TEXT) RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN RETURN raw::jsonb; EXCEPTION WHEN invalid_text_representation THEN RETURN '{}'::jsonb; END; $$;
WITH old AS MATERIALIZED (SELECT id, pg_temp.tuhui_json("jobPayload") AS j, pg_temp.tuhui_json(diagnostics) AS d FROM "GeneratedImage")
UPDATE "GeneratedImage" g SET "action" = CASE WHEN a."messageId" IS NOT NULL OR old.j->>'agentTurnId' IS NOT NULL THEN 'agent' WHEN old.j->>'action' IS NOT NULL THEN old.j->>'action' WHEN old.j ? 'mask' THEN 'mask' ELSE 'workspace' END,
  "phase" = old.d->>'phase', "agentMessageId" = COALESCE(a."messageId", old.j->>'agentTurnId')
FROM old LEFT JOIN "AgentChatImage" a ON a."generationId" = old.id WHERE g.id = old.id;
CREATE INDEX "GeneratedImage_userId_action_status_createdAt_idx" ON "GeneratedImage"("userId","action","status","createdAt");
CREATE TABLE "WorkspaceReference" (id TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE, digest TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, bytes BYTEA NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL);
CREATE UNIQUE INDEX "WorkspaceReference_userId_digest_key" ON "WorkspaceReference"("userId",digest);
CREATE INDEX "WorkspaceReference_expiresAt_idx" ON "WorkspaceReference"("expiresAt");
CREATE TABLE "GenerationInputReference" ("generationId" TEXT NOT NULL REFERENCES "GeneratedImage"(id) ON DELETE CASCADE ON UPDATE CASCADE, "referenceId" TEXT NOT NULL REFERENCES "WorkspaceReference"(id) ON DELETE CASCADE ON UPDATE CASCADE, PRIMARY KEY("generationId","referenceId"));
CREATE INDEX "GenerationInputReference_referenceId_idx" ON "GenerationInputReference"("referenceId");
