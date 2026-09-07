# Image job local storage — implementation / verification notes

## Scope and dependency ownership

Edits in this subtask are limited to:

- `backend/src/imageJobs/storage.ts` — new local staging / atomic save adapter.
- `backend/src/assets/storage.ts` — backward-compatible generated-image validation and bounded reads only.
- `backend/tests/imageJobStorage.test.ts` — synthetic-image, isolated-database integration tests.
- This note.

No schema/migration/client generation, production/model/sub2api/container operation, development-database access/reset, commit or push is performed by this subtask. Existing uncommitted work is retained. Test entry-point reports and exclusively allocated disposable fixtures are retained rather than cleaned up.

The main thread supplied the Prisma 5.22 client and `20260906230000_sample_results`, including immutable `ImageJobStoredResult(jobId PK/FK, assetVersionId UNIQUE/FK, receiptKey, checksum, createdAt)` with `job` / `version` relations. The main thread also changed `queue.complete` to reuse the precise protection reference. It subsequently supplied `20260906233000_generated_asset_limits`, a checked table-copy migration that raises the AssetVersion storage bound to 64 MiB while preserving existing column values, indexes, foreign keys, immutable-version and active-asset protections. Ordinary upload validation remains 5 MiB.

## Execution plan followed

1. Author tests before the storage adapter. Wait for the main thread's generated client.
2. Observe the missing module, then a behavioral red run against the initial non-durable adapter boundary.
3. Implement persistent staging, bounded generated-image handling and the atomic private save.
4. Add the user-requested same-transaction protection reference; exercise lease races, failed writes, commit uncertainty and compensation ownership with real filesystem/Prisma operations.
5. Run the approved offline test entry point and a no-output TypeScript check. Record integration dependencies rather than modifying out-of-scope files or skipping failing tests.

## API and durable staging

`createImageJobStorage(db, options = {}, now = () => new Date())` exports:

- `stage(job, bytes, mime)` validates and snapshots caller bytes, durably publishes a receipt and never changes the job row. It verifies the authoritative immutable job/batch and requires an already-started, one-attempt model job. Recovery does **not** depend on its old lease token.
- `findStaged(job)` reads and validates a completed manifest and image using only the fixed job ID and immutable input fingerprints. It returns `null` only when no completion manifest/location exists; malformed manifests, missing referenced images and corrupt content are errors, not invitations to regenerate.
- `read(job)` also compares the supplied receipt with the immutable DB receipt, then returns the original bytes plus detected/validated MIME.
- `store(job)` requires a **current live saving lease**, even when replaying an existing mapping. An expired caller first needs a fresh storage claim. A completed job is not a saving lease and cannot initiate another save.

The pinned root always comes from `resolveAssetStorageRoot(db, options)`; configured root / existing pin / fallback precedence is unchanged and is not replaced by a module-local cache.

Layout beneath that root:

```text
.image-job-staging/<job UUID>/
  <random data UUID>.image
  complete.json
assets/<opaque upload UUID>/
  original.png | original.jpg | original.webp
  preview.webp
```

`complete.json` is at most 8 KiB and contains a schema version, job ID, SHA-256 descriptor and immutable job/batch fingerprints, a validated data UUID (not a pathname), and the receipt `{key: job.id, checksum, mime, bytes}`. It contains no prompt, raw image, base64, external URL, or old lease token. A temporary manifest is exclusively created, synced and atomically published with a no-clobber hard link. A competing caller can reuse the matching winner but cannot overwrite another result. Unpublished abandoned files are neither mistaken for completion nor deleted/adopted by another call.

Directories are checked component-by-component before child creation, with `lstat`, canonical path and device/inode identity checks; no recursive mkdir through unchecked ancestors. Reads reject links/non-files and check identities around bounded file-handle IO. All new payload/manifest files use exclusive `wx`, mode `0600`, and file-handle sync. New staging/parent directories use mode `0700`. POSIX publication also syncs directory entries. Windows does not execute the directory-handle sync branch; it still syncs every file before publication.

The existing trusted-root/OS-administrator assumption remains explicit: this is not an OS sandbox against an administrator concurrently replacing arbitrary directories. Hard-link publication requires filesystem support; there is no unsafe copy/overwrite fallback.

## Bounds and original-image preservation

- Ordinary `validateAssetImage` remains **5 MiB**. No multipart limit or ordinary-upload entry point changes.
- Separate server-side `validateGeneratedAssetImage`: at most **64 MiB**, **20,000,000 pixels**, one frame, actual PNG/JPEG/WebP decoding and MIME agreement.
- Original bytes are not re-encoded. A WebP thumbnail is derived separately using the existing bounded thumbnail pipeline.
- Asset reads without an expected length retain the 5 MiB cap. A trusted, positive integer exact byte count can opt into larger reads, still capped at 64 MiB. Allocation/read length is bounded even if a file grows after inspection; exact length and an optional trusted checksum are checked.

**Resolved by the main thread:** `20260906233000_generated_asset_limits` raises the AssetVersion metadata bound from 5 MiB to **64 MiB** using a checked table copy, retaining existing data and protection constraints. The enabled >5 MiB generated-image formal-save test now passes against a freshly allocated isolated database. Ordinary uploads still reject files above **5 MiB**. This resolution was verified from the supplied test artifacts only; this subtask did not generate a client, execute the migration, or access a real database in this follow-up.

## Atomic save, recycle protection, and compensation

1. Compare the supplied immutable job/batch and receipt with current DB values and check the saving token/deadline. Check for an existing mapping and validate its receipt, version MIME/bytes/checksum, private asset ownership/provenance/scheme/project, and precise protection reference.
2. If a mapping exists, enter `identityWrite`, recheck the current live saving lease/receipt/mapping and return that exact version. Staging need not still be available for this replay; no new asset or version is created.
3. Otherwise decode/verify staging and exclusively write/sync original plus preview **outside** the DB writer transaction.
4. In a short `identityWrite` transaction, reload the authoritative job/batch/receipt and live saving token/deadline, recheck for a competing mapping, read the project from the batch's scheme, and create the private Asset, immutable AssetVersion, StoredResult and protection AssetReference together. Check lease expiry again just before returning for commit.
5. The reference is `role: 'edit-source'`, `description: 'Image task result ' + job.id`, with the scheme, creator, asset name/description/owner/project/scheme snapshot fully populated. It prevents recycling **before** `queue.complete`; completion reuses it rather than duplicating it.

The module never calls `createAssetService.create`, changes job status, issues a model call, or performs fresh account/quota admission. Deactivation after model execution does not discard an already-created private output for its original owner.

Normal failures compensate only the current exclusive formal-file lease after a DB check confirms no committed version owns either key. A lost commit acknowledgement or unavailable compensation check retains possible committed files rather than risking data loss. A losing concurrent saver deletes only its own identity-matching uncommitted originals/previews. Replacement files and unrelated content are preserved; no recursive removal is used. Staging is retained after both success and failure. Orphan garbage collection is intentionally outside this task.

## Verification evidence

All image-job cases exclusively copy a freshly migrated empty fixture to a new per-case `case.db` using `COPYFILE_EXCL`; a second independent PrismaClient connects only to the same new case database. All images are generated by local Sharp. The approved runner supplies its offline environment/network guard; no application database is reset or reused.

- Initial module-missing red: `.local/test-runs/2026-09-06T20-15-18-900Z-32648/`.
- Behavioral red (not just import failure): `.local/test-runs/2026-09-06T20-15-50-826Z-30256/` — **26 failed / 5 passed**. The restart recovery assertion received `null` rather than the expected durable receipt; formal saves were not implemented yet.
- Intermediate integration: `.local/test-runs/2026-09-06T20-29-41-687Z-45336/` — **41 passed / 1 failed**, solely the real >5 MiB AssetVersion DB constraint. Exact reference reuse, lease-token replacement before transaction start, animation rejection and commit-uncertainty tests passed.
- Existing storage/multipart regressions: `.local/test-runs/2026-09-06T20-28-16-884Z-31512/` — **4 passed**, via `node scripts/test-local.cjs backend tests/assetsStorage.test.ts tests/assetsMultipart.test.ts`.
- `node backend/node_modules/typescript/bin/tsc --noEmit --project backend/tsconfig.json` — exit **0** (no generated or build artifacts).

Historical expanded verification before the main-thread limit migration:

- Exact requested command `node scripts/test-local.cjs backend tests/imageJobStorage.test.ts`: `.local/test-runs/2026-09-06T20-40-09-018Z-3052/` — **42 passed / 1 failed (43)**, exit 1. The sole failure is `saves a generated image above 5 MiB through the real AssetVersion database constraint`, with `CHECK constraint failed: bytes`. The test is not skipped, and no database check is bypassed.
- Combined new tests plus existing storage/multipart regressions: `.local/test-runs/2026-09-06T20-33-51-021Z-36348/` — **46 passed / 1 failed (47)**, with the same single database-cap failure. Large-image staging, generated-file validation/read limits, ordinary 5 MiB rejection and all other storage cases passed.
- Final TypeScript no-emit check immediately before the exact requested test command: exit **0**. Whitespace checks on all four authorized files passed.

The failure above is retained as historical red evidence, not a current blocker. It was resolved by the main-thread limit migration; no failing test was skipped or weakened.

### Current status — main-thread resolution verified from retained artifacts

- Read and checked `.local/test-runs/2026-09-06T20-50-12-198Z-24648/summary.json` and `backend.log`: backend exit **0**, **3 test files / 46 tests passed**.
- Breakdown: `tests/imageJobStorage.test.ts` **43/43 passed**, `tests/generatedAssetMigration.test.ts` **1/1 passed**, and `tests/creationMigration.test.ts` **2/2 passed**. The formerly failing >5 MiB formal AssetVersion save is explicitly green. Migration coverage verifies retained version/reference data, immutability and foreign keys; existing creation migration coverage also passes.
- The main thread additionally reports **6 passing** real service + adapter + storage integration checks with a **mocked upstream**, including crash recovery through `findStaged` without repeating the model request. These are main-thread results, not real-model/production verification or a rerun performed by this subtask.
- This follow-up updates **this note only**. Source/test files are unchanged; no tests, client generation, migrations or real-database operations were rerun.

**The database-size integration blocker is resolved.** The storage suite is now fully green on isolated new databases, while ordinary uploads remain capped at 5 MiB. Platform/power-loss and real-provider limitations below remain in force.

## Explicitly not verified / not implemented

- No real product data, real model calls, provider/HTTP/frontend end-to-end execution, production/sub2api or containers.
- Tests ran on Windows; junction checks are exercised, while POSIX directory-fsync and Unix permission branches have not been executed here.
- Restart recovery uses a fresh adapter/Prisma client; pre-manifest crashes and lost commit acknowledgements are simulated deterministically, not a power-cut or process-kill durability experiment. Cross-client contention is exercised, not multi-host/network-filesystem operation.
- No automatic staging/orphan retention cleanup, no migration of a real database, no relaxation of ordinary-upload limits, no edits outside the four authorized source/document paths.
