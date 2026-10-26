-- AlterTable
ALTER TABLE "GeneratedImage" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "jobPayload" TEXT NOT NULL DEFAULT '{}',
ADD COLUMN     "schemaVersion" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE UNIQUE INDEX "GeneratedImage_userId_idempotencyKey_key" ON "GeneratedImage"("userId", "idempotencyKey");
