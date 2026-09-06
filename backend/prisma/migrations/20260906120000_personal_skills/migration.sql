-- Additive: matches the main-owned generated Prisma models. UUIDs and updatedAt
-- are supplied by Prisma. No legacy table, account, or content is rewritten.
CREATE TABLE "PersonalSkill" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "sourceSkillId" TEXT,
    "sourceVersionId" TEXT,
    "sourcePackageHash" TEXT,
    "archivedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PersonalSkill_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PersonalSkill_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE "SkillVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "skillId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "document" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SkillVersion_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "PersonalSkill" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SkillVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE "PersonalPreference" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PersonalPreference_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "PersonalSkill_ownerId_updatedAt_idx" ON "PersonalSkill"("ownerId", "updatedAt");
CREATE UNIQUE INDEX "SkillVersion_skillId_number_key" ON "SkillVersion"("skillId", "number");
CREATE INDEX "PersonalPreference_ownerId_updatedAt_idx" ON "PersonalPreference"("ownerId", "updatedAt");

CREATE TRIGGER "skill_versions_no_update" BEFORE UPDATE ON "SkillVersion"
BEGIN SELECT RAISE(ABORT, 'Skill versions are immutable'); END;
CREATE TRIGGER "skill_versions_no_delete" BEFORE DELETE ON "SkillVersion"
BEGIN SELECT RAISE(ABORT, 'Skill versions are immutable'); END;
-- REPLACE can bypass DELETE triggers with recursive_triggers off. Reject the
-- conflicting INSERT as well, for either immutable identity or version number.
CREATE TRIGGER "skill_versions_no_replace" BEFORE INSERT ON "SkillVersion"
WHEN EXISTS (SELECT 1 FROM "SkillVersion" WHERE "id" = NEW."id" OR ("skillId" = NEW."skillId" AND "number" = NEW."number"))
BEGIN SELECT RAISE(ABORT, 'Skill versions are append-only'); END;
CREATE TRIGGER "personal_skills_immutable_origin" BEFORE UPDATE ON "PersonalSkill"
WHEN OLD."id" IS NOT NEW."id" OR OLD."createdById" IS NOT NEW."createdById"
  OR OLD."createdAt" IS NOT NEW."createdAt" OR OLD."sourceSkillId" IS NOT NEW."sourceSkillId"
  OR OLD."sourceVersionId" IS NOT NEW."sourceVersionId" OR OLD."sourcePackageHash" IS NOT NEW."sourcePackageHash"
BEGIN SELECT RAISE(ABORT, 'Skill identity, creator and import provenance are immutable'); END;
CREATE TRIGGER "personal_skills_no_delete" BEFORE DELETE ON "PersonalSkill"
BEGIN SELECT RAISE(ABORT, 'Archive personal Skills instead of deleting them'); END;
CREATE TRIGGER "personal_skills_no_replace" BEFORE INSERT ON "PersonalSkill"
WHEN EXISTS (SELECT 1 FROM "PersonalSkill" WHERE "id" = NEW."id")
BEGIN SELECT RAISE(ABORT, 'Personal Skills cannot be replaced'); END;
