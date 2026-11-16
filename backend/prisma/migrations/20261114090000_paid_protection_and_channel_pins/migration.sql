-- Paid image at-most-once dispatch, human reconciliation, and immutable channel pins.
-- Additive only: no existing row is rewritten and both feature switches stay off by default.

CREATE TABLE "GenerationChannelSnapshot" (
  revision TEXT PRIMARY KEY,
  "keyId" TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "GenerationChannelSnapshot_revision_format" CHECK (revision ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "GenerationChannelSnapshot_ciphertext_present" CHECK (length(ciphertext) > 0)
);

CREATE TABLE "PaidImageDispatch" (
  "taskId" TEXT PRIMARY KEY,
  "requestHash" TEXT NOT NULL,
  "channelRevision" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'prepared',
  version INTEGER NOT NULL DEFAULT 0,
  "safeToRetry" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaidImageDispatch_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "GeneratedImage"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaidImageDispatch_channelRevision_fkey" FOREIGN KEY ("channelRevision") REFERENCES "GenerationChannelSnapshot"(revision) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaidImageDispatch_state_check" CHECK (state IN ('prepared','sending','accepted','unknown','rejected')),
  CONSTRAINT "PaidImageDispatch_version_check" CHECK (version >= 0),
  CONSTRAINT "PaidImageDispatch_safe_to_retry_check" CHECK (NOT "safeToRetry" OR state = 'rejected')
);

CREATE UNIQUE INDEX "PaidImageDispatch_requestId_key" ON "PaidImageDispatch"("requestId");
CREATE INDEX "PaidImageDispatch_state_updatedAt_idx" ON "PaidImageDispatch"(state, "updatedAt");

CREATE TABLE "PaidImageReview" (
  "taskId" TEXT PRIMARY KEY,
  "adminId" TEXT NOT NULL,
  decision TEXT NOT NULL,
  evidence TEXT NOT NULL,
  "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaidImageReview_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "GeneratedImage"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaidImageReview_decision_check" CHECK (decision IN ('confirmed_no_charge','confirmed_charged_unrecoverable')),
  CONSTRAINT "PaidImageReview_evidence_check" CHECK (length(evidence) BETWEEN 12 AND 1000)
);

CREATE TABLE "VideoChannelPin" (
  "videoId" TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VideoChannelPin_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "GeneratedVideo"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "VideoChannelPin_revision_fkey" FOREIGN KEY (revision) REFERENCES "GenerationChannelSnapshot"(revision) ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Snapshot revocation is one-way; a revoked channel can never be silently revived
-- (and therefore cannot be replayed) by a later configuration write.
CREATE OR REPLACE FUNCTION "generation_channel_snapshot_immutable"() RETURNS trigger AS $$
BEGIN
  IF OLD.revision <> NEW.revision OR OLD."keyId" <> NEW."keyId" OR OLD.ciphertext <> NEW.ciphertext THEN
    RAISE EXCEPTION 'GenerationChannelSnapshot is immutable';
  END IF;
  IF OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS NULL THEN
    RAISE EXCEPTION 'GenerationChannelSnapshot revocation is final';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "GenerationChannelSnapshot_immutable"
  BEFORE UPDATE ON "GenerationChannelSnapshot"
  FOR EACH ROW EXECUTE FUNCTION "generation_channel_snapshot_immutable"();

-- A pin cannot be swapped after insertion: only the owning task deletion removes it.
CREATE OR REPLACE FUNCTION "video_channel_pin_update_guard"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'VideoChannelPin is immutable';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "VideoChannelPin_immutable"
  BEFORE UPDATE ON "VideoChannelPin"
  FOR EACH ROW EXECUTE FUNCTION "video_channel_pin_update_guard"();
