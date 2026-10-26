-- Use the server worker for every account, including legacy browser accounts.
ALTER TABLE "User" ALTER COLUMN "imageExecution" SET DEFAULT 'server';
UPDATE "User" SET "imageExecution" = 'server' WHERE "imageExecution" IS DISTINCT FROM 'server';
