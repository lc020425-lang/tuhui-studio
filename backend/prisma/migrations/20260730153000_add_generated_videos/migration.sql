CREATE TABLE "GeneratedVideo" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "negativePrompt" TEXT NOT NULL DEFAULT '',
    "mode" TEXT NOT NULL DEFAULT 'text',
    "sourceImageUrl" TEXT NOT NULL DEFAULT '',
    "keyframeUrls" TEXT NOT NULL DEFAULT '[]',
    "remoteTaskId" TEXT NOT NULL DEFAULT '',
    "remoteVideoId" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "videoUrl" TEXT NOT NULL DEFAULT '',
    "error" TEXT,
    "width" INTEGER NOT NULL DEFAULT 1152,
    "height" INTEGER NOT NULL DEFAULT 768,
    "numFrames" INTEGER NOT NULL DEFAULT 121,
    "frameRate" INTEGER NOT NULL DEFAULT 24,
    "numInferenceSteps" INTEGER,
    "seed" INTEGER,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "GeneratedVideo_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "GeneratedVideo_userId_createdAt_idx" ON "GeneratedVideo"("userId", "createdAt");
CREATE INDEX "GeneratedVideo_userId_status_idx" ON "GeneratedVideo"("userId", "status");
CREATE INDEX "GeneratedVideo_remoteVideoId_idx" ON "GeneratedVideo"("remoteVideoId");
