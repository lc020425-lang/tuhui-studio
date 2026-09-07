# Isolated Docker acceptance execution plan

> Use the existing approved release/update design. Current task is Step 1 real local Linux container acceptance; server identity and formal publication/version confirmation remain user inputs. No commits, GitHub/GHCR writes, production access, WSL changes or existing-container operations.

## Observed preflight
Docker Desktop was initially stopped. Its first CLI launch failed on a zero-byte Docker Inference communication reparse endpoint; an attempted non-destructive rename failed and no cleanup/reset was performed. The user then started Docker. Docker Engine 29.6.1 now reports linux/amd64. Existing sub2api, sub2api-redis, sub2api-postgres and chatgpt2api containers are stopped before acceptance and must retain their recorded state.

## Design / interfaces
- Every acceptance run has a random aip-accept-* namespace, new ignored .local/docker-acceptance/run directory and labeled fresh containers/data volume. Retain data and receipts; do not prune/down -v/remove volumes. Stop only verified run-owned long-lived test containers when finished.
- Build from a fresh source snapshot of Git candidate code files only. Exclude real environment/secret/database/log/node_modules paths. Normalize nonlegacy SQL newlines only in the snapshot; preserve the exact pinned legacy CRLF checksum. Never edit local migration SQL or existing DB.
- Build real app and updater images using existing Dockerfiles and reviewed script policy. Fixture versions 0.0.1–0.0.4 with revision forty zeroes are explicitly test-only, never published releases. Keep existing ai-drawing-platform:local image untouched.
- Image exchange uses an isolated local registry published only to 127.0.0.1, never GHCR/GitHub. Production updater trust rules are not weakened: a test-only mounted controller injects a catalog and a strict mapping from its fixture GHCR repository to this one loopback registry at the Docker transport boundary. Core updater/state/backup/preflight/Compose/HTTP authentication run unchanged. External GitHub/GHCR transport stays separately mocked/unit-tested, not claimed as live acceptance.
- Windows Docker Desktop requires daemon-side Linux paths for the updater. Use one new labeled named volume, inspect its own Mountpoint, and mount it at that exact Linux path in ephemeral helpers. The Linux installer creates one new child install directory there. No existing volume or Docker VM root mount.
- Installer creates fresh random server secrets inside this new Linux installation. No actual local .env, DB, provider credentials, SSH material or production data is copied. Never log credentials; test sessions remain in memory.
- scripts/docker-acceptance/http-checks.cjs exports login(baseUrl,{username,password}), createProof(baseUrl,session), verifyProof(baseUrl,session,proof). Base URL must be loopback with a non-development port and authenticated metadata must identify the zero-revision fixture before writes. Proof uses actual private asset APIs (optionally project APIs), no model/provider/generation calls. session contains token/userId; proof contains non-secret IDs and byte checksums. Return verification evidence, never print secrets.

## Tasks
- [x] Controller: safety guards + immutable source snapshot + baseline receipt; write failing tests first under scripts/testing/docker-acceptance*.test.cjs.
- [x] Controller: build fixture images; record engine/node/architecture/build logs and image digests, never overwrite old image names.
- [x] HTTP worker: real login, static-page and immutable-asset persistence checks plus offline unit tests; disjoint http-checks.cjs and docker-acceptance-http.test.cjs only.
- [x] Controller: initialize fresh Linux data/secret ownership via the actual installer and start isolated Compose app/updater. Verify no host updater port/socket in app and Linux UID/GID permissions.
- [x] Controller: exercise upgrade 1→2, compatible rollback, health-failing fixture under maintenance, updater restart recovery, then cross-schema rollback rejection; preserve proof records/files across all transitions. HTTP health failure fixture is an explicit test-only image, not a production code change.
- [x] Controller: verify original container baseline unchanged, retain bounded logs/receipts, stop only own test services, update delivery report with exact real-vs-mocked scope. Any production bugs get failing regressions before minimal fixes.

## Publication/server gates
Do not invent server OS/architecture, domain, deployment directory or port. Current pipeline targets linux/amd64 only. Do not choose or push a formal version/tag automatically. No actual model calls in acceptance.

## Final evidence
Real local Docker/API/browser acceptance completed; see docs/refactor/09-docker-container-acceptance.md. Normal Compose networking is preserved with a mounted test-only Node outbound guard; Docker internal-only networks were not used for host-facing registry ports. Native HEALTHCHECK self-loopback is explicitly allowed. Original containers remain unchanged; run-owned services stopped and all data/volumes retained. Formal server/publication gates remain open.
