# Asset storage root contract

The root is the **parent upload directory**; immutable files keep their existing
`assets/<opaque UUID>/original.*` and `assets/<opaque UUID>/preview.webp` layout.
No schema or migration changes are required.

## Selection and persistence

- `createApp()` / `createAssetService()` do not capture a directory or perform
  storage I/O at construction. Metadata-only requests do not create a pin.
- On first storage access, use the persisted `SiteConfig.upload_dir` when nonblank,
  otherwise the deployment fallback (`UPLOAD_DIR`, then `./uploads`). An injected
  service fallback is available for fixtures and is also evaluated lazily.
- Persist the absolute parent path as internal `SiteConfig.asset_storage_root`
  **and commit it before original/preview file I/O**. Every instance sharing that
  database uses the pin, including instances with different environment defaults.
- Pin creation and generic `upload_dir` updates take the same SQLite writer
  reservation before reading configuration. The internal coordination row is
  `asset_storage_coordination`; this is not a process-local mutex. Contention or
  transaction expiry may produce a retryable HTTP 409, never an automatic upload
  replay. Existing committed pins can be read without taking a writer reservation.

## Configuration changes

`PUT /api/admin/site-config` is the generic settings writer. A root change after
pinning must resolve to the same path (including a clear-to-default request).
Equivalent normalized paths are allowed; Windows comparisons are case-insensitive.
Relocation returns 409 **before directory preparation, any settings in the batch,
or the runtime image-storage cache are changed**. The pin and coordination keys
cannot be submitted to this endpoint or the shared guarded writer.
Other configuration endpoints write fixed unrelated keys, not arbitrary SiteConfig
keys. Direct database edits are outside this contract.

## Retention and tradeoffs

- Original version keys, previews, references and checksums are unchanged. There
  is no automatic move, copy, history conversion, root reset or schema migration.
- A failed/compensated upload keeps the committed pin, even when no AssetVersion
  was committed. Retrying must not silently switch storage after I/O began.
- Pre-fix unpinned rows have no stored locator. When the configured root differs
  from the legacy deployment fallback, refuse to guess with a recovery conflict
  and do not touch files or pin a new location. Matching roots can be adopted
  without changing any version. Ambiguous adoption requires explicit offline
  verification/recovery; no live recovery command is provided here.
- One database has one absolute asset root. Moving installations, changing mount
  paths or freeing a failed first-upload pin requires a separately authorized
  offline procedure preserving the files and pin together. All processes must
  have access to that same path; changing an environment default does not move it.

## Verification

From the project root:

```powershell
node backend/tests/run-asset-storage-config.cjs
node backend/node_modules/typescript/bin/tsc --project backend/tsconfig.json --noEmit
```

The scoped runner reuses `scripts/testing/process-environment.cjs` and the offline
network guard, but puts its evidence in a new OS-temporary fixture directory,
not the application's `.local` tree. It accepts optional `tests/*.test.ts` paths.
All DB work uses fresh allocated SQLite fixtures and checked repository migrations;
no application database is read, reset, migrated or reused. Fixtures are retained.
