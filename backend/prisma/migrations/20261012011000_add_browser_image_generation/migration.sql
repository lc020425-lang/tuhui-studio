ALTER TABLE "User" ADD COLUMN "imageApiKeys" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "GeneratedImage" ADD COLUMN "execution" TEXT NOT NULL DEFAULT 'server';
ALTER TABLE "GeneratedImage" ADD COLUMN "browserToken" TEXT NOT NULL DEFAULT '';
