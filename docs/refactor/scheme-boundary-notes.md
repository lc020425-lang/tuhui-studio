# Legacy scheme boundary sidecar

Implemented on September 6, 2026 against approved handoff sections 6, 8 and 11. Main retains ownership of schema, generated client, app wiring and authoritative planning. All edits remain uncommitted.

## Completed boundary

- [x] Wrote and observed failing real-database HTTP regressions before production changes.
- [x] `SchemeDatabase = PrismaClient`; transaction callbacks use `Prisma.TransactionClient`, queries/payloads use generated Prisma types. No broad `any` client stand-ins remain in the scheme service.
- [x] Legacy POST accepts only an absent stage or `requirements`, always persists `requirements`, and derives owner/creator exclusively from the verified actor. A canonical `userId + adminId` administrator may create their own scheme in another owner's private readable project.
- [x] Legacy PUT never writes a stage. A supplied recognized stage must equal the existing legacy stage; changes return 409. Managed records reject authorized legacy writes with exactly `409: Use the authoritative creation workspace`, including metadata-only, stale-revision and archived-record writes. Unauthorized callers still receive 404/403 rather than a workspace-existence hint.
- [x] Updates preserve omitted content, visibility and historical stages. Revision/owner, current access, archive and `workspace IS NULL` predicates are part of the database update. No legacy content is deleted, reset, adopted into a workspace or reinterpreted as authoritative state.
- [x] Non-admin scheme owners must also be able to read the parent project. Both SQL filtering and detail/write checks agree with assets' `schemeFilter`. Private schemes remain hidden from unrelated shared-project owners. Admin access and archived-history reads are retained; archived schemes remain excluded from the legacy list.
- [x] List/detail/create/update responses use an explicit metadata allowlist with `managed` derived solely from workspace existence. Queries select only metadata, parent access fields and `workspace.schemeId/stage`; neither legacy content nor workspace inputs, dependency stamps or snapshots are selected or serialized. Invalid historical draft JSON is retained and does not break reads.
- [x] UUIDs, plain-object bodies, supported/immutable fields and strict value types are checked before database mutation. No array-to-string query coercion. Drafts are bounded to 100,000 UTF-8 bytes, depth 32 and 10,000 values; non-JSON values, custom serialization, cycles and new embedded Base64 media are rejected. Existing stored content remains untouched when omitted. Names and requirements are bounded to 200 and 10,000 characters respectively.

## Changed files

- `backend/src/services/creationSchemes.ts`
- `backend/src/services/projectAccess.ts`
- `backend/src/routes/creationSchemes.ts` (preserves the existing canonical-auth changes)
- `backend/tests/schemeBoundaryHttp.test.ts`
- `backend/tests/projectAccess.test.ts` (only the obsolete owner-bypass predicate expectation changed; three parent-access regressions added)
- `backend/tests/creationSchemes.test.ts` (separately authorized follow-up; all six persistence scenarios retained on real disposable SQLite)
- `docs/refactor/scheme-boundary-notes.md`

## Verification evidence

All paths below are relative to `D:\Projects\ai-drawing-platform`.

- Initial RED: **46 failed / 52 passed**, including illicit stage creation/advancement, managed overwrites, owner/private-parent reads, canonical-admin creation, metadata exposure and validation. Evidence: `.local/test-runs/2026-09-06T13-14-35-832Z-32828/backend.log`.
- Additional RED: **5 failed / 108 passed**, for array-shaped valid UUID queries, managed archive conflict precedence, array serialization and embedded media. Evidence: `.local/test-runs/2026-09-06T13-21-58-198Z-42716/backend.log`.
- Initial boundary GREEN: **141 passed, 4 suites, no skips**: boundary HTTP/service 93, project access 20, creation workflow 15, product projects 13. Evidence: `.local/test-runs/2026-09-06T13-26-26-151Z-22364/summary.json` and `backend.log`.
- Backend `tsc --noEmit` and a separate strict no-emit check of both boundary/access test files: **passed**.
- Scoped `git diff --check`: **passed**.

Reproduce GREEN from the repository root:

```text
node scripts/test-local.cjs backend tests/creationSchemes.test.ts tests/schemeBoundaryHttp.test.ts tests/projectAccess.test.ts tests/creationWorkflow.test.ts tests/productProjects.test.ts tests/creationWorkspace.test.ts tests/creationWorkspaceAcceptance.test.ts
node backend/node_modules/typescript/bin/tsc -p backend/tsconfig.json --noEmit --pretty false
```

The new HTTP suite calls `allocateDatabaseFixture` in `vi.hoisted` before Prisma/auth imports. It uses the real canonical bearer-session middleware and database-backed roles, including forged role/header/body claims, disabled/revoked sessions and permission denial. It applies repository migrations (including Main's `20260906210000_creation_workspace`) only to newly allocated SQLite fixtures. No reset, application-database migration, environment-file access, model request, production action, commit or push was performed.

## Main-owned integration adjustments / limitations

1. **Keep the workspace relation/client/migration available.** The boundary depends on the generated optional `CreationScheme.workspace` relation. Main's migration was available for fixture validation; Main still owns application-database migration and authoritative workspace lifecycle.
2. **App wiring is compatible without a shim.** The exported alias remains for the existing import; Main may simplify `createCreationSchemeService(prisma as unknown as SchemeDatabase)` to `createCreationSchemeService(prisma)` when editing the app.
3. **Use metadata as metadata.** Response fields are `id, projectId, platformId, name, ownerId, createdById, visibility, stage, revision, archivedAt, createdAt, updatedAt, managed`. No `draft`, `requirements`, nested `project` or workspace payload is returned. `stage` comes from the authoritative workspace when managed and from the stored legacy scheme otherwise. `revision` remains legacy scheme metadata, not the authoritative workspace revision. Managed clients must use Main's workspace API for inputs, current state and all mutations. No read-time auto-adoption or legacy-content backfill is performed.
4. **Send only supported write fields.** POST accepts `projectId, platformId, name, visibility, stage, requirements, draft`; PUT accepts `revision, name, visibility, stage, requirements, draft`. Ownership/admin fields and other unknown fields now return 400, rather than being silently ignored. Omitted PUT fields preserve stored values.
5. **Legacy mock-suite adjustment resolved in the separately authorized follow-up.** `backend/tests/creationSchemes.test.ts` now retains all six original persistence scenarios against genuine Prisma and freshly migrated disposable SQLite, using UUID-backed records and safe stage/access expectations. No tests are skipped or deleted. The earlier six-failure evidence remains historical; current old-plus-new results are recorded below.
6. The follow-up focused run also includes Main's workspace service tests and two real-app catalog authentication/configuration smoke tests. This is not full-app, browser, live-model, production or load/concurrency acceptance. Review was local; no independent reviewer tool was available.

## Legacy-test alignment follow-up — September 6, 2026

Write scope for this follow-up was only `backend/tests/creationSchemes.test.ts` and this note. No production service, router, app, schema, identity, asset or other test file was edited. Existing uncommitted work was preserved.

All six original scenarios remain, with real database outcomes instead of partial-mock call shapes:

| Original scenario | Retained/updated regression |
| --- | --- |
| Initial stage and draft persistence | Default/explicit `requirements` is persisted with the supplied draft; every later initial stage is rejected without creating a row. |
| Forged ownership and active platforms | Owner/creator injection is rejected; inactive-platform rejection is exercised independently; successful records belong to the authenticated actor. |
| Private-project creation | Unrelated members receive 404 without writes; a canonical administrator can create their own scheme, and the project owner can create normally. |
| List access filtering | Actual list/detail results respect scheme privacy, project scope, archive state and private-parent access even for a scheme owner; admin reads remain available. |
| Owner/revision-guarded updates | Non-owner writes fail unchanged; owner/admin same-stage edits increment revisions, preserve omitted historical content and never transfer ownership/attribution. |
| Stale edits and invalid stages | A real successful update makes the previous revision stale; invalid, forward and backward stages fail without mutation; subsequent workspace management blocks legacy edits and preserves both records. |

Isolation uses `allocateDatabaseFixture` in `vi.hoisted`, before constructing a genuine `PrismaClient` explicitly bound to the allocated database URL. Each scenario gets a fresh UUID-backed project; no existing data is cleared or reset, no mock client cast remains, and all six tests run.

Evidence:

- Before adaptation: **6 failed / 6**, safe-run evidence `.local/test-runs/2026-09-06T13-31-07-477Z-30212/backend.log`.
- Adapted suite alone: **6 passed / 6**, evidence `.local/test-runs/2026-09-06T13-34-22-364Z-15968/summary.json`.
- Focused old-plus-new run: **161 passed, 7 suites, no skips** — legacy persistence 6, boundary HTTP/service 93, project access 20, creation workflow 15, product projects 13, Main workspace service 12, Main app acceptance 2. Evidence `.local/test-runs/2026-09-06T13-35-35-978Z-35860/summary.json` and `backend.log`.
- Separate strict no-emit type check of the adapted legacy, boundary HTTP and project-access test files: **passed**. Scoped `git diff --check`: **passed**.

No production bug surfaced in this focused validation. No production fix or further app integration adjustment was needed for this test alignment. The full repository suite was not rerun; the earlier warning about six failing obsolete scheme tests is now resolved.

## F4 — authoritative managed metadata stage

- Selected only `workspace.stage` in addition to `workspace.schemeId`; DTO stage uses the workspace stage when present, with the stored legacy stage as the unmanaged fallback. Workspace inputs, dependency stamps and snapshots remain unselected/unexposed. No legacy stage, draft or workspace row is written by these reads.
- Added real-DB list/detail/admin-detail regressions for legacy `requirements` versus authoritative `directions`, and legacy `results` versus a newly created workspace's default `requirements`. Both assert the metadata allowlist, narrow workspace selection and unchanged full database records. An unmanaged `results` fallback regression remains explicit.
- RED: **2 failed / 94 passed**, evidence `.local/test-runs/2026-09-06T13-57-14-379Z-36400/backend.log`.
- GREEN: **164 passed across 7 suites** (including all six adapted legacy persistence tests), evidence `.local/test-runs/2026-09-06T13-58-04-931Z-41604/summary.json`. Backend and boundary-test strict no-emit checks passed.
- F1 lease and F3 selection/completion changes remain Main-owned and untouched by this sidecar.
