ALTER TABLE "User" ADD COLUMN "imageExecution" TEXT NOT NULL DEFAULT 'browser';
ALTER TABLE "GeneratedImage" ADD COLUMN "completedAt" TIMESTAMP(3);
ALTER TABLE "GeneratedImage" ADD COLUMN "firstViewMs" INTEGER;
