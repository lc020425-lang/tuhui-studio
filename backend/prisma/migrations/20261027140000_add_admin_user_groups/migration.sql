CREATE TABLE "AdminUserGroup" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(40) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AdminUserGroup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdminUserGroup_name_key" ON "AdminUserGroup"("name");
ALTER TABLE "User" ADD COLUMN "groupId" TEXT;
CREATE INDEX "User_groupId_idx" ON "User"("groupId");
ALTER TABLE "User"
    ADD CONSTRAINT "User_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "AdminUserGroup"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
