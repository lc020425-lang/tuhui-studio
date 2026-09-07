# Local Docker acceptance (opt-in)

This is NOT a server deployment or GitHub publication command. It creates labeled, fresh local Docker resources, uses fixture versions 0.0.1–0.0.4 and a forty-zero revision, and never invokes generation/model endpoints. Existing containers are recorded and must remain unchanged. The registry is loopback-only; GitHub catalog/GHCR transport are replaced by an explicit test-only catalog and image-prefix mapping. The actual updater, Docker CLI, Compose replacement, SQLite backup/migrations and app/API run in Linux containers.

## Preconditions

- Existing local Docker Linux/amd64 engine, not a remote Docker context.
- Existing project Node runtime/dependencies. No software or global Docker settings are installed/changed by this harness.
- Sufficient disk space for images and retained test volumes. First Linux npm dependency download can be slow.

## Fresh run

From the project root:

~~~powershell
node scripts/docker-acceptance/host.cjs
~~~

Copy the emitted run.json path. Use that same path in the following commands:

~~~powershell
node scripts/docker-acceptance/build.cjs <run.json-path>
node scripts/docker-acceptance/provision.cjs <run.json-path>
node scripts/docker-acceptance/exercise.cjs <run.json-path>
~~~

The source snapshot excludes real envs, databases/sidecars, secrets and node_modules. Only copied SQL gets canonical LF normalization; the pinned historical CRLF migration stays byte-identical. Original source SQL and local application DB are not rewritten.

The fixture uses normal production Compose network structure so loopback host ports function on Docker Desktop. A mounted Node guard blocks all non-control outbound TCP; image helper containers use network none and fixture databases contain no provider keys. The app image's own localhost:3001 health probe is explicitly permitted.

Do not delete completion/failure markers to replay work. A failed run retains its receipt, images and data. The narrowly gated resume/repair/finalize helpers record the specific failures investigated in this delivery; they are not generic reset/recovery commands and must not be pointed at existing production data.

The helper stops only label-verified run-owned services, even when log collection fails. It does not prune, remove volumes, reset DBs or stop other projects. Data/image cleanup is a separate operator decision. No secret values are printed; test login sessions stay in memory.

## Evidence

See docs/refactor/09-docker-container-acceptance.md and each ignored run directory for image build logs, actual updater command history, six database snapshots, private-asset checks, browser screenshots and before/after container state.
