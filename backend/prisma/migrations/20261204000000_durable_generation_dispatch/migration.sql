BEGIN;
ALTER TABLE "GeneratedImage" ADD COLUMN "providerDispatchStarted" BOOLEAN NOT NULL DEFAULT false;
-- An older worker may already have sent a running task.
UPDATE "GeneratedImage" SET "providerDispatchStarted" = true
WHERE status = 'running' AND execution = 'server';

ALTER TABLE "GeneratedVideo"
  ADD COLUMN "duration" INTEGER,
  ADD COLUMN "aspectRatio" TEXT,
  ADD COLUMN "resolution" TEXT,
  ADD COLUMN "generateAudio" BOOLEAN,
  ADD COLUMN "cameraFixed" BOOLEAN,
  ADD COLUMN "previousInteractionId" TEXT,
  ADD COLUMN "stripAudio" BOOLEAN;
COMMIT;
