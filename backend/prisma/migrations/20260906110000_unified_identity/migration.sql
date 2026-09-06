-- Additive only. Do not associate legacy Admin/User rows by username.
ALTER TABLE "User" ADD COLUMN "identityRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "User" ADD COLUMN "isBootstrap" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "UserRole" ("userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE, "role" TEXT NOT NULL CHECK ("role" IN ('operator','designer','reviewer','admin')), "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("userId", "role"));
CREATE INDEX "UserRole_role_idx" ON "UserRole"("role");
-- Preserve ordinary existing account functionality, never infer administrator privileges.
INSERT INTO "UserRole" ("userId", "role") SELECT "id", 'operator' FROM "User";
CREATE TABLE "LegacyAdminIdentity" ("adminId" TEXT NOT NULL PRIMARY KEY REFERENCES "Admin"("id") ON DELETE RESTRICT ON UPDATE CASCADE, "userId" TEXT NOT NULL UNIQUE REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE, "provenance" TEXT NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE "MemberInvitation" ("id" TEXT NOT NULL PRIMARY KEY, "tokenHash" TEXT NOT NULL UNIQUE, "roles" TEXT NOT NULL, "expiresAt" DATETIME NOT NULL, "revokedAt" DATETIME, "usedAt" DATETIME, "usedById" TEXT UNIQUE REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE, "createdById" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "MemberInvitation_createdAt_id_idx" ON "MemberInvitation"("createdAt", "id");
CREATE TABLE "IdentityEvent" ("id" TEXT NOT NULL PRIMARY KEY, "type" TEXT NOT NULL, "actorId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE, "subjectId" TEXT REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE, "detail" TEXT NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "IdentityEvent_subjectId_createdAt_idx" ON "IdentityEvent"("subjectId", "createdAt");
CREATE INDEX "IdentityEvent_createdAt_idx" ON "IdentityEvent"("createdAt");
CREATE TABLE "IdentityWriteLock" ("id" TEXT NOT NULL PRIMARY KEY, "revision" INTEGER NOT NULL DEFAULT 0);
INSERT INTO "IdentityWriteLock" ("id") VALUES ('identity');
CREATE TRIGGER "identity_events_no_update" BEFORE UPDATE ON "IdentityEvent" BEGIN SELECT RAISE(ABORT, 'Identity events are immutable'); END;
CREATE TRIGGER "identity_events_no_delete" BEFORE DELETE ON "IdentityEvent" BEGIN SELECT RAISE(ABORT, 'Identity events are immutable'); END;
CREATE TRIGGER "identity_mapping_no_update" BEFORE UPDATE ON "LegacyAdminIdentity" BEGIN SELECT RAISE(ABORT, 'Identity mapping is immutable'); END;
CREATE TRIGGER "identity_mapping_no_delete" BEFORE DELETE ON "LegacyAdminIdentity" BEGIN SELECT RAISE(ABORT, 'Identity mapping is immutable'); END;
CREATE TRIGGER "identity_last_admin_active" BEFORE UPDATE OF "isActive" ON "User" WHEN OLD."isActive" = 1 AND NEW."isActive" = 0 AND EXISTS (SELECT 1 FROM "UserRole" WHERE "userId" = OLD."id" AND "role" = 'admin') AND (SELECT count(*) FROM "UserRole" r JOIN "User" u ON r."userId" = u."id" WHERE r."role" = 'admin' AND u."isActive" = 1) <= 1 BEGIN SELECT RAISE(ABORT, 'Cannot disable the last active administrator'); END;
CREATE TRIGGER "identity_last_admin_role" BEFORE DELETE ON "UserRole" WHEN OLD."role" = 'admin' AND EXISTS (SELECT 1 FROM "User" WHERE "id" = OLD."userId" AND "isActive" = 1) AND (SELECT count(*) FROM "UserRole" r JOIN "User" u ON r."userId" = u."id" WHERE r."role" = 'admin' AND u."isActive" = 1) <= 1 BEGIN SELECT RAISE(ABORT, 'Cannot remove the last active administrator'); END;
CREATE TRIGGER "identity_roles_no_update" BEFORE UPDATE ON "UserRole" BEGIN SELECT RAISE(ABORT, 'Replace roles through the identity service'); END;
