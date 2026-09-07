# Unified deployment commands implementation plan

> Use superpowers:subagent-driven-development for disjoint workers; preserve existing dirty work. The user now explicitly authorizes local validation, commits and GitHub push. Main owns Git operations; no worker commits or pushes. Target branch: codex/command-deployment, not main. No formal release tag or production server target is authorized/identified yet.

## Goal / approved design
Package the tested app + independent updater into ordinary copyable commands: bash deploy.sh install/status/check/update/logs/rollback. No host Node/npm or system-software installation. Linux/amd64, existing rootful local Docker and Compose required. Actual installation is operator-driven on the intended host; no inferred Hermes target, no sub2api or existing-volume operations.

## CLI contract
- deploy.sh is Bash, root-relative and sourceable only for offline unit tests (no work on source). --help must work without Docker. Commands doctor, install, status, check, update, logs, rollback. Defaults directory /opt/ai-drawing-platform/app and host binding127.0.0.1 port3001. Options --dir ABS, --port N, --url ORIGIN, --repo OWNER/REPO (default lc020425-lang/ai-drawing-platform), --manifest FILE, --github-token-file FILE, --registry-config DIR, --yes. Reject unknown/duplicate/inapplicable options.
- install selects explicit manifest, then bundled release-manifest.json if present, else asks GitHub for the configured repo's latest stable release. Before a first Release exists it must fail clearly without creating an application DB or claiming deployment.
- Only host Docker/Compose/Bash are required. Pinned official Node22 container public.ecr.aws/docker/library/node@sha256:d649c27dae7ba0137b3cef5dd75baa422c08dc3d9e3fc0c23dfb172dc3cc6436 executes small bootstrap/profile validators; no host Node/npm install. Does not install Docker/Compose or start daemon automatically.
- Explicit private auth: --github-token-file read-only contents/release credential, --registry-config dedicated Docker config (default ~/.config/ai-drawing-platform/registry for first install). Do not read global Docker credentials, production envs/DBs or SSH keys. Copy ONLY ghcr.io registry auth into the new server installation; reject external credential-helper-only configurations. All secrets remain files0600 and never printed/arguments. Operators may separately run docker --config <dedicated-dir> login ghcr.io.
- Bootstrap uses a new private work directory, bounded filesystem mounts, no Docker socket, HTTPS/auth/redirect limits of existing releases client. A nonce challenge proves the caller's absolute work path is visible at the same path to the daemon, failing closed for an unrelated container/sandbox filesystem. Long --mount bind syntax must not auto-create unknown host paths.
- Setup refuses an existing installation path. Existing setup.cjs creates random JWT/encryption/admin secrets and fresh data layout. New initialize.cjs adds app port/origin, copies explicit GitHub/registry credentials and the source deploy.sh + allowlisted deploy code into the installation; never rewrites existing data/secrets. Retain failed work/partial installs for inspection instead of reset/delete.
- Profile validator reads install.env as plain data (never shell source), validates canonical directory, project name, trusted image repository and image override. Management commands pin Compose project/paths and explicitly supply validated interpolation values rather than inheriting another project's variables.
- Every Compose command uses compose.yaml AND control/image.override.json. Install up only app/updater with --no-deps --pull never and waits for health. No down -v, prune, unscoped operations or automatic updater self-upgrade.

## Updater CLI worker interface (deploy/updater/cli.cjs)
- Fixed origin http://updater:8090 and machine token file /run/secrets/update-token. No URL/token/shell/path arguments. Sourceable/importable for offline tests; main only when directly executed.
- node /updater/cli.cjs status: projected safe JSON; logs: curated phase log messages, not raw Docker/provider output.
- check: POST /v1/check, projected JSON. check --target: same but stdout ONLY newer stable release.version; exit3 if already current (no mutation).
- target rollback: GET status, stdout ONLY validated available rollback.version; nonzero when unavailable.
- update --version X.Y.Z --yes / rollback --version X.Y.Z --yes: dispatch once to existing updater API, poll GET for that exact operation ID until completed/failed/interrupted, never retry POST or start another operation after a lost response. Default wait ceiling30min. --yes required; rejected bodies/flags never dispatch.
- Shell update first runs check --target, displays exact version and obtains interactive confirmation (or explicit --yes), then invokes update --version selected --yes. Shell rollback similarly uses target rollback. No selecting a new version after confirmation.
- Deadlines: check65s; other single requests10s; bounded256KiB response. Reject token reflection. Project only validated public fields; never raw upstream exceptions, extra fields or arbitrary log messages. Nonzero terminal failures/recovery-required remain failures.

## Main-owned files / tasks
- [ ] deploy.sh: strict shell wrapper, dependency/host/scope checks, symmetric work mount, safe confirmation, install lifecycle and CLI forwarding. Tests first in scripts/testing/deploy-shell.test.cjs using fake Docker/OS tools, no real mutations.
- [ ] deploy/commands/{prepare,initialize}.cjs: dependency-free bootstrap/profile validation, explicit safe file copies and install config. Tests first in scripts/testing/deploy-command.test.cjs. Main may adjust deploy/updater/Dockerfile for required helper copies.
- [ ] Main integration: isolated tests/build, Linux shell help/doctor and scoped CLI check on a fresh/labeled local fixture; do not execute new scripts against unknown server or existing dev DB.

## Worker slices
- [ ] Worker CLI: ONLY deploy/updater/cli.cjs and scripts/testing/deploy-cli.test.cjs. Test first offline transport; no Docker/remote calls.
- [ ] Worker bundle/docs: ONLY scripts/release/package-deploy.cjs, scripts/testing/deploy-bundle.test.cjs, .github/workflows/release.yml, README.md, docs/release/command-deployment.md. Package deploy.sh, allowlisted deploy code and same-release manifest into ai-drawing-platform-deploy.tar.gz plus SHA256SUMS. Never env/db/log/node_modules/local files or links. Attach archive/checksums alongside manifest after all checks. Documentation uses these exact CLI flags and clearly says first Release is still pending; no nonexistent curl installer URL, no public visibility changes.

## Verification / publication
Run new offline suites, full isolated test runner and production build; verify ignores and known secrets; inspect staged tree; commit approved project work to codex/command-deployment; push normally without force and verify remote SHA. Auth failures are not permission to bypass controls. Do not merge main/tag/publish images without a confirmed formal version. Server connection permission is acknowledged but no host is identified, so no speculative SSH access.
