# Windows Local Development Repair Implementation Plan

**Goal:** Start loopback-only frontend/backend hot reload on Windows with a new isolated SQLite database, no model credentials and no production access.
**Architecture:** Keep existing Vite, Express, Prisma 5 and Node 24. Use ignored local environment files; review and version-pin dependency script approvals. Fix only demonstrated Windows/environment defects, preserving unfinished UI work.
**Spec:** User request in this conversation (16 constraints); no system replacement, Docker/WSL operations, production data, deletes, commits or pushes.

- [x] Check clean Git state and create local repair branch.
- [x] Inventory lockfiles, lifecycle scripts, actual audit reports and engines. Save evidence under ignored `.local/verification`.
- [x] Update only vulnerable compatible dependencies; record reviewed script versions and keep install scripts disabled by default with project-local npm configuration.
- [x] Review migrations and test network/data safety before execution; reproduce and minimally fix Windows portability defects in the isolated foundation runner if needed.
- [x] Generate local secrets without output, verify ignored files, create new SQLite database only after absence checks; apply reviewed migrations, never reset or overwrite.
- [x] Run offline/isolated tests, type checks, production builds, native module probes and database integrity/schema checks.
- [x] Check free ports, launch hidden log-preserving loopback-only dev services, verify login, routes, API proxy, health and hot reload without model calls.
- [x] Document files changed, residual vulnerabilities/limitations, private credential retrieval, service addresses and scoped stop/restart commands.

## Implementation notes

Also repaired demonstrated Vite embedded-canvas SPA fallback and missing frontend Node configuration types. No UI component or business behavior was refactored. See docs/WINDOWS_LOCAL_DEV.md and ignored .local/verification evidence.
