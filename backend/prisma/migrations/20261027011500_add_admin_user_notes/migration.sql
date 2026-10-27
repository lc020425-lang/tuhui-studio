-- Store administrator-only metadata outside the public User scalar fields.
CREATE TABLE "AdminUserNote" (
    "userId" TEXT NOT NULL,
    "note" VARCHAR(500) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AdminUserNote_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "AdminUserNote"
    ADD CONSTRAINT "AdminUserNote_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
