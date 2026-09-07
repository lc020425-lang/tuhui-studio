# Release tooling and CI contract

Task 1 only. The dependency-free metadata/manifest tools create and validate
local JSON without remote effects. `check-publication.cjs` is the explicit
exception: when invoked by CI it makes bounded, authenticated, read-only GitHub
GET requests, but never publishes or invokes Docker. Its tests inject fetch and
fixture-only credentials, including when exercising the executable CLI; they
make no real remote calls. Writing/testing workflows does not execute a release.
Run commands below from the repository root.

## Image metadata

The application Dockerfile creates `/app/release.json` in a separate Node 22
stage and sets `APP_BUILD_INFO_FILE=/app/release.json` in the runtime. Its exact
fields are:

- `version`: `0.0.0-dev` locally; `X.Y.Z` for an exact stable `vX.Y.Z` tag.
- `revision`: `unknown` locally; 40 lowercase hexadecimal characters for releases.
- `builtAt`: `null` locally; an ISO 8601 timestamp with timezone for releases. CI
  generates one UTC timestamp and passes that same value into the image build.
- `schemaFingerprint`: always the real 64-character lowercase SHA256 of the
  migration inventory, including development images. Never the string `unknown`.
- `dataEpoch`: a positive safe integer read from the tracked
  `release/compatibility.json`, initially `{ "dataEpoch": 1 }`.

The package.json version is deliberately not consulted. The backend's separate
no-metadata development fallback may use `dataEpoch: null`; generated Docker
metadata reads the real policy even for development. A missing or malformed
policy fails the build, rather than guessing compatibility. There is no
`dataEpoch` build-argument or CLI override.

```sh
node scripts/release/schema-fingerprint.cjs --migrations backend/prisma/migrations
node scripts/release/build-metadata.cjs --output .local/release/development.json
node scripts/release/build-metadata.cjs --tag v1.2.3 --revision 0123456789abcdef0123456789abcdef01234567 --built-at 2026-09-07T08:09:10.123Z --migrations backend/prisma/migrations --policy release/compatibility.json --output .local/release/build-info.json
```

The last command uses an **example** identity and creates only a local fixture;
it is not evidence that v1.2.3 exists or was published. Docker build arguments are
`RELEASE_TAG`, `RELEASE_REVISION`, and `RELEASE_BUILT_AT`. Leave them unset for a
truthful development image. Production builds must supply all three and use the enforced-LF CI checkout. Stable metadata generation refuses CR-containing SQL except for the exact immutable legacy name/checksum documented below; it never converts it.

## Exact schema fingerprint algorithm

1. Read each migration directory's `migration.sql` as bytes. Missing SQL, linked
   directories/files, or a missing migrations root are errors, not omissions.
   Non-directory entries such as `migration_lock.toml` are excluded.
2. Compute the SHA256 byte checksum and construct `{name, checksum}` in that key
   order, where `name` is the exact migration directory name.
3. Sort by `name` using JavaScript code-unit order, **not** locale-sensitive order.
4. Compute the SHA256 of UTF-8 `JSON.stringify(inventory)` with no indentation,
   whitespace suffix, newline conversion, or SQL normalization.

Renames and LF/CRLF byte differences intentionally change the fingerprint. CI
metadata and the image read the same checkout/context; verification must use the
actual image's `/app/backend/prisma/migrations` bytes, not an independently
newline-converted checkout. An empty inventory hashes the compact JSON `[]`.

CommonJS exports for the coordinator:

```js
const { readMigrationInventory, schemaFingerprint } = require('./scripts/release/schema-fingerprint.cjs');
// readMigrationInventory(migrationsDir, {requireLF?: boolean}) -> sorted Array<{name, checksum}>
// schemaFingerprint(migrationsDir, {requireLF?: boolean}) -> 64 lowercase hex characters
const { createBuildInfo, validateBuildInfo, versionFromTag, readDataEpoch } = require('./scripts/release/build-metadata.cjs');
// createBuildInfo({tag?, revision?, builtAt?, migrationsDir?, compatibilityFile?})
// validateBuildInfo(info, {allowDevelopment?: boolean}) -> info or throws
// readDataEpoch(compatibilityFile?) -> positive safe integer
const { createReleaseManifest, validateReleaseManifest, validateRepository } = require('./scripts/release/release-manifest.cjs');
// createReleaseManifest({buildInfo, repository, tag, digest, updaterDigest})
// validateReleaseManifest(value, {repository, tag?}) -> value or throws
```

## Windows history and future LF checkouts

`.gitattributes` declares
`backend/prisma/migrations/**/migration.sql text eol=lf`, together with targeted
shell, Docker, ops, workflow, and release-source LF rules. **This is future Git
text handling/checkout policy, not a conversion of the current working tree or
an existing local database.** No SQL is rewritten and no staging,
`git add --renormalize`, `git renormalize`, migration replay, checksum update, or
local database repair is part of this change.

### One immutable legacy byte-preservation exception

After the generic LF rule, `.gitattributes` contains exactly this path override:

```gitattributes
backend/prisma/migrations/20260822120000_remove_sales_analysis/migration.sql -text
```

It disables text/EOL conversion for that file, preserving the historical bytes
on every checkout/check-in rather than silently changing a recorded Prisma
checksum. Its inherited `eol=lf` attribute does not enable text conversion when
`text` is unset. The tests exercise Git's real attribute and hash-object filters
with `core.autocrlf=true`, without writing objects, the index, or source SQL.

The coordinator-approved exception is fixed in the strict fingerprint policy:

- Migration directory name: `20260822120000_remove_sales_analysis`.
- SHA256 of the exact `migration.sql` bytes:
  `40658adf5bc1f0da5150b387349eb9cae3fb9e2078874ede7d8f41ccdc6c708f`.
- Verified against HEAD, the index, and the working file on September 7, 2026;
  all three had the same checksum and exactly eight CR bytes.

`--line-endings lf` / `requireLF: true` allow that **exact name plus checksum**,
not an arbitrary CRLF file. Any mutation under that legacy name is rejected,
**including LF normalization that removes every CR byte**. Copying the same
bytes under another name does not transfer the exception. All other migration
files must contain no CR bytes. There is no runtime/environment/CLI option to
broaden the exception. The fingerprint algorithm still hashes the original SQL
bytes and the same sorted compact JSON; the exception never normalizes input.

A current Windows checkout can still contain other CRLF SQL whose original
checksums are recorded in its local SQLite history. Default development
fingerprinting continues to hash exactly those bytes. Do not edit that history
to make it match a release. Formal production images come only from the clean
CI checkout with LF attributes plus the one immutable passthrough exception.
CI runs the read-only policy check below **before** installing packages; formal
metadata generation independently enforces the same policy:

```sh
node scripts/release/schema-fingerprint.cjs --line-endings lf
```

This check is expected to fail on an unchanged development checkout containing
CR outside the approved legacy migration. It prints no replacement SQL and
writes nothing. Additional historical stored blobs with CR are not implicitly
allowed: they require a separate maintainer decision, not silent normalization
in Git or the Dockerfile. The updater must compare applied migrations with the
exact image bytes and stop on a mismatch; release byte reproducibility does not
authorize adopting an arbitrary CRLF-checksummed local database into production.

## Maintainer-owned data/semantic compatibility

**Schema equality is not proof of rollback compatibility.** SQL fingerprints do
not capture data representation, interpretation, invariants, irreversible
business operations, or application semantics.

Maintainers own the compatibility assertion and release tests. Increment the
tracked `dataEpoch` before releasing incompatible data/semantic behavior, **even
if no SQL changes**. Do not silently reset/reuse epochs to permit a downgrade.
Before a release, review schema history, semantic changes, and representative
forward/rollback tests with current data. The tooling validates the declared
integer; it cannot prove the maintainer's declaration is correct.

A rollback requires **both** equal `schemaFingerprint` **and** equal `dataEpoch`,
plus the updater's recorded compatible prior digest/pair. Even both equalities
are necessary declarations, not a substitute for release review/tests. The
updater retains the current database; it must not restore an old database merely
to make a previous image run. Different schemas or data epochs need separately
reviewed recovery. The coordinator owns enforcement and the operator/UI docs.

## Exact release-manifest.json contract

Required keys only (no unknown keys):

| Field | Required value |
| --- | --- |
| `format` | integer `1` |
| `version` | stable `X.Y.Z`, without `v`, prerelease suffix, build suffix, or leading zeros |
| `revision` | 40 lowercase hex characters |
| `builtAt` | valid ISO 8601 timestamp with timezone |
| `schemaFingerprint` | 64 lowercase hex characters |
| `dataEpoch` | positive safe integer from the same build metadata/policy |
| `image` | configured `ghcr.io/owner/app@sha256:` plus 64 lowercase hex characters |
| `updaterImage` | that exact app repository plus `-updater@sha256:` and 64 lowercase hex characters |

Pass a trusted configured app `repository` to validation; never infer trust from
manifest contents. Pass the actual `tag` when consuming a GitHub release so it
must equal `v` plus the manifest version. Offline installer validation can omit
`tag`; it still rejects nonstable versions and requires **both** immutable
images. Notes, published date, and release URL belong to the GitHub release,
not this manifest. Manifest format remains 1 under the approved refinements.

```sh
node scripts/release/release-manifest.cjs create --metadata .local/release/build-info.json --repository ghcr.io/owner/app --tag v1.2.3 --digest "sha256:<64 lowercase hex from app build>" --updater-digest "sha256:<64 lowercase hex from updater build>" --output .local/release/release-manifest.json
node scripts/release/release-manifest.cjs validate --manifest .local/release/release-manifest.json --repository ghcr.io/owner/app --tag v1.2.3
```

Digest placeholders above must be replaced; they are intentionally not valid
image identities. CI obtains both values from Buildx action `digest` outputs,
never by resolving a mutable tag. `updaterImage` is for initial/manual updater
installation; an app upgrade must **not** update the updater or restart it in the
middle of an operation.

Coordinator paths remain:

- Updater image: `deploy/updater/Dockerfile`, repository-root build context,
  separate `-updater` image. The coordinator owns its Docker CLI/runtime policy.
- Runtime helper copies: `docker/ops/sqlite-snapshot.py` and
  `docker/ops/migration-preflight.cjs` into `/app/ops/`.
- The coordinator's setup entrypoint is
  `node deploy/setup.cjs --directory newLinuxDir --manifest localReleaseManifestJson --repository owner/repo`;
  its stated default repository is `lc020425-lang/ai-drawing-platform`.
  This release tooling does not call setup, create install secrets, or inspect
  any credential files.

## Check and publication workflows

The `.yml` files use JSON syntax, a YAML subset, so the dependency-free tooling
tests can parse and check the actual job graph without adding a YAML package.

`checks.yml` runs on **every push and pull request**, with no path/branch filters,
and can be called as a reusable workflow. It has only `contents: read` and no
registry login/publication. On Ubuntu 24.04, application/test commands use Node
22. Both packages use precisely:

```sh
npm ci --ignore-scripts --include=dev --include=optional
node ../docker/build-dependency-policy.cjs backend
# For the frontend working directory, the final argument is frontend.
```

The existing reviewed per-package helper remains unchanged. No npm dependency
upgrades, blanket lifecycle approval, or replacement policy is introduced.
The checks run `node scripts/test-local.cjs` (all isolated suites, fresh fixtures,
outbound network guard), then `node scripts/build-local.cjs`. Setup-node's
automatic package-manager cache is disabled. Local Windows Node 24 development
remains separate from Linux Node 22 policy. Actions' own bundled Node 24 runtime
does not select the application Node version.

`release.yml` triggers only on pushed `v*` tags; strict metadata validation then
rejects anything except stable `vX.Y.Z` before publication/authentication steps.
It calls `checks.yml` from the **same commit**, and the publication job needs
those checks to succeed. There is no workflow-dispatch/release-event bypass.

The publication job:

1. Checks out `github.sha` with credential persistence disabled and verifies HEAD.
2. Generates one metadata file, schema fingerprint, and policy epoch via
   `prepare-release.cjs`, exporting validated scalar outputs to `GITHUB_OUTPUT`.
3. Runs `check-publication.cjs` before registry login or either image push. It
   verifies the exact tested commit, requires an explicit release HTTP 404,
   and checks the authenticated inventory for any matching release/draft.
4. Builds/pushes app and updater from explicit root **path** contexts, with the
   verified stable identity. Initial image target is `linux/amd64`. No `latest`
   image alias is produced, consumed, or deployed.
5. Creates and independently validates `release-manifest.json` using both build
   digests and the identical metadata.
6. Repeats the same fail-closed publication check immediately before
   `gh release create ... --verify-tag --generate-notes`, attaching the exact
   asset name. The CLI must not create a missing tag or overwrite a release.

Only that job requests `contents: write` and `packages: write`. No secrets are
inherited by the reusable checks. Publish concurrency does not cancel an active
release. Protect stable tags against deletion/movement in repository rules; the
remote checks narrow, but cannot make atomic, the tag-check/publication window.
If either build or manifest validation fails, no GitHub release asset is created;
a previously pushed image may remain in GHCR and is not a deployable release by
itself. Reruns do not overwrite a successfully published manifest. There is no
installation, app replacement, server access, or actual publication in the local
verification commands below.

## Fail-closed publication preflight

The former `gh release view` shell conditional could mistake an authentication,
network, rate-limit, or server failure for an absent release. It is replaced by
`scripts/release/check-publication.cjs` at **both** publication boundaries:
before GHCR login/image writes, and again before `gh release create`.

CI invokes exactly:

```sh
node scripts/release/check-publication.cjs --repository "$GITHUB_REPOSITORY" --tag "$RELEASE_TAG" --revision "$SOURCE_REVISION"
```

This is a **remote read command**, not a local verification command. Do not run
it during an offline/no-remote task. It reads only `GH_TOKEN` from its environment
for authentication; there is no token flag, token file, credential discovery,
custom API-origin option, or inherited `GITHUB_TOKEN` fallback. The workflow
supplies its job-scoped token with `contents: write`, needed for publication and
the authenticated release view. No auth values are printed.

The only request paths are generated under `https://api.github.com/repos/` and
the validated owner/repository:

1. `/commits/refs%2Ftags%2FvX.Y.Z`: requires HTTP 200, valid JSON, and **exact**
   `sha` equality with the already validated 40-lowercase-hex tested revision.
2. `/releases/tags/vX.Y.Z`: HTTP 200 always rejects (regardless of draft state).
   **Only an actual HTTP 404 response** permits checking the inventory. Any
   other status or thrown lookup error blocks; no catch/failure means absent.
3. `/releases?per_page=100&page=N`: each page requires HTTP 200 and a valid release
   array. Any matching `tag_name` rejects, including drafts and prereleases.
   Pages use generated integer paths; response Link URLs are never followed.
   An unexhausted ten-page bound is an error, never a successful absence check.

All requests are GET with redirects disabled. One **15-second overall deadline**
covers response headers, body reads, and pagination; abort plus a promise race
also bounds a stalled injected transport. Each JSON body is capped at 2 MiB.
Malformed data, oversized bodies, redirects, HTTP 401/403/429/5xx, network errors,
and timeouts all fail closed. Errors expose fixed codes/messages only, without
raw provider responses, exceptions, URLs, or token values. The helper itself has
no filesystem, image, tag, or release write effects.

`checkPublication({repository, tag, revision}, {fetchImpl?, env?, timeoutMs?})` is
the CommonJS test seam. Tests supply a fixture `env.GH_TOKEN` and deterministic
fetch responses; `timeoutMs` can only shorten the 15-second ceiling. Tests cover
positive 404 evidence, existing releases/drafts, HTTP failures, mismatched SHA,
malformed/oversized responses, bounded pagination/deadlines, fixed request paths,
CLI exit codes, and secret-free diagnostics. Workflow tests require this guard
to succeed before every publishing step, with no continue-on-error/always bypass.

The preflight does not make checking and publication atomic. Protected immutable
release tags and appropriate repository permissions remain required. It prevents
**uncertain or already-existing** release lookups from reaching image pushes; it
is not an authorization to move an existing release/tag or retry an overwrite.

## Verified action pins and primary documentation

Verified on **September 7, 2026** against unauthenticated public endpoints in each
action's own repository: `/releases/latest`, `/git/ref/tags/<version>`, annotated
tag dereferencing where needed, and `action.yml` at the resolved commit. These
are observed release versions, not inferred major tags.

| Action | Release | Verified commit SHA |
| --- | --- | --- |
| actions/checkout | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| actions/setup-node | v7.0.0 | `820762786026740c76f36085b0efc47a31fe5020` |
| docker/setup-buildx-action | v4.3.0 | `37fe631027851001ddb9b187196cc803df7f5f0e` |
| docker/login-action | v4.6.0 | `dbcb813823bdd20940b903addbd779551569679f` |
| docker/build-push-action | v7.3.0 | `53b7df96c91f9c12dcc8a07bcb9ccacbed38856a` |

Primary sources read live (no local credential files were inspected):

- GitHub Actions hardening and full-length SHA pinning:
  `https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions`
- Same-commit local reusable workflows:
  `https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows`
- Docker's GitHub Actions tags/labels guide:
  `https://docs.docker.com/build/ci/github-actions/manage-tags-labels/`
- Docker's pinned action documentation: explicit `context: .` includes the
  checkout, and `digest` is a build output:
  `https://github.com/docker/build-push-action/tree/53b7df96c91f9c12dcc8a07bcb9ccacbed38856a`
- GitHub CLI existing-tag verification and asset upload:
  `https://cli.github.com/manual/gh_release_create`

## Verification and limits

```sh
node scripts/test-local.cjs tooling
```

Release test files are `scripts/testing/release-metadata.test.cjs`,
`release-manifest.test.cjs`, `release-pipeline.test.cjs`, and
`release-publication.test.cjs`. They cover golden
fingerprint vectors, real CLI JSON output, invalid/missing policy, immutable
repository boundaries, required updater digests, stable identity, CI job gating,
action pins, and Docker instruction wiring. Existing `docker-script-policy`
tests also protect the pre-existing dirty Docker installation policy.

Tooling evidence is emitted by the existing runner under `.local/test-runs`;
its fixtures are retained and no application database is reset. Workflow/job
contract tests and instruction checks are **not** Docker image builds, GitHub
Actions execution, GHCR publication, or installation/upgrade smoke tests. The
Docker engine is unavailable in this session; do not try WSL, restart it, or
invoke containers. Those runtime checks remain the coordinator's separate,
explicitly authorized integration work.
