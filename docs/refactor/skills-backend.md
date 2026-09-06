# P3 Personal Skills backend: integration and frontend contract

Status (2026-09-06): bounded backend implementation and final review complete. **67/67 isolated tests passed** (3 files); backend `tsc --noEmit` passed. Main integration remains pending; nothing has been applied to the active local database.

## Ownership of integration

Main owns `schema.prisma`, generated Prisma client, `app.ts`, identity/auth, the active DB migration and centralized `handoff` type `skill`. This change does not edit any of them. The Skills module consumes the existing `IdentityActor = {userId, tokenVersion}`, `requireCurrentAccount` and writer-reserving `identityWrite` unchanged.

Mount the router **before the general JSON body parser**, after the usual CORS/maintenance admission middleware, and retain the existing application error handler:

```ts
import { createSkillsRouter } from './routes/skills';
app.use('/api/skills', createSkillsRouter());
// Existing app-wide JSON parsing and other routes follow.
```

The router includes the real `userAuthMiddleware` and uses only `identityActor(req)`. Do not supply identity/roles from JSON, headers other than the authenticated bearer, or query parameters. Do not require the administrator-only middleware for the whole router.

Central handoff integration must reserve the writer, reauthorize the administrator, validate the selected target account, update `ownerId`, **increment `PersonalSkill.revision`**, and record its usual central audit event atomically. It must not update `id`, `createdById`, `createdAt`, the three source fields, or any existing SkillVersion. No new content version is needed for ownership transfer. The Skills router intentionally has **no separate transfer route**. Previously issued owner access is lost immediately after handoff; creator identity is not an authorization grant. Main's central handoff API itself is outside this module's test claim.

## HTTP routes

Base: `/api/skills`. Every endpoint requires `Authorization: Bearer <canonical user session>`.

| Method | Path | Body/query | Success |
| --- | --- | --- | --- |
| GET | `/` | `page`, `pageSize`, `archived` | 200 paginated Skill summaries |
| POST | `/` | `{name, description, document}` | 201 Skill detail |
| GET | `/:id` | No query | 200 Skill detail |
| PATCH | `/:id` | `{revision, name, description, document}` | 200 detail with appended content version |
| DELETE | `/:id` | `{revision}` | 200 archived detail, never physical deletion |
| POST | `/:id/restore` | `{revision}` | 200 restored detail |
| GET | `/:id/versions` | `page`, `pageSize` | 200 paginated immutable snapshots, newest first |
| GET | `/:id/versions/:versionId` | No query | 200 immutable snapshot |
| GET | `/:id/export` | Optional `versionId`; omitted = newest content version | 200 JSON package attachment |
| POST | `/imports` | Exported package itself, not a `{package: ...}` wrapper | 201 independent Skill detail |
| GET | `/preferences` | `page`, `pageSize` | 200 paginated owner-only preferences |
| POST | `/preferences` | `{name, rule, confirmed: true}` | 201 preference |
| GET | `/preferences/:id` | No query | 200 preference |
| PATCH | `/preferences/:id` | `{revision, name, rule, confirmed: true}` | 200 preference |
| DELETE | `/preferences/:id` | `{revision}` | 204, no body |

No execution, inferred-save, feedback-analysis, public-share, synchronization or arbitrary version-append route exists.

### Authorization and lifecycle

- Skills: current owner or current database `admin` role. Reviewers get no extra access but can manage their own Skills. An admin can create/import their own copy and edit/export another owner's Skill; client-specified ownership is rejected.
- Preferences: **owner only**, with no administrator/reviewer override.
- Lists filter ownership in SQL **before** pagination. There is no global total/count exposing other users' private records.
- All service reads reauthorize the session/roles in their read transaction. Every mutation first reserves SQLite's writer through `identityWrite`, then reauthorizes and checks ownership/revision inside that same transaction.
- Archive and restore increment the Skill revision but do not append a content version. Editing creates a new version numbered previous maximum + 1. Revision and version number are intentionally distinct.
- Archived Skills remain available for authorized detail/history/export, but cannot be edited or resolved for planning until restored. Repeating an archive/restore already in that state returns 409.
- A historical version belonging to the requested active Skill can be resolved even after later edits. A version belonging to a different Skill returns 404, even if the actor owns both.

### Pagination and summary/detail shapes

```ts
interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}
```

Defaults: `page=1`, `pageSize=20`. Bounds: page 1–100000, page size 1–100. Invalid, repeated, nested or unknown query fields are rejected. Skill lists additionally accept `archived=exclude|include|only` (default `exclude`). Skills and preferences sort by `updatedAt DESC, id DESC`; versions by `number DESC`. Pagination is offset-based, not a multi-request consistent snapshot when content changes between requests.

Skill summaries contain the `PersonalSkill` scalar fields only:

```ts
interface SkillSummary {
  id: string;
  ownerId: string;
  createdById: string;
  name: string;
  description: string;
  revision: number;
  sourceSkillId: string | null;
  sourceVersionId: string | null;
  sourcePackageHash: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
interface SkillDetail extends SkillSummary { currentVersion: SkillSnapshot }
interface SkillSnapshot {
  id: string;
  skillId: string;
  number: number;
  name: string;
  description: string;
  document: SkillDocument;
  createdById: string;
  createdAt: string;
}
interface Preference {
  id: string;
  ownerId: string;
  name: string;
  rule: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
```

IDs are UUIDs; dates are ISO-8601 strings on the wire. Skill detail, create/edit/archive/restore/import responses have `currentVersion`; list summaries do not. Preferences never contain `confirmed`; it is an input confirmation, not persisted data.

## Document version-one declaration contract

All eight properties are **required**. Each is an array of **1–16 nonblank strings**. Every string is at most **512 JavaScript UTF-16 code units**. No nested objects, script fields, functions, executable templates, optional extension maps or unknown keys are accepted.

```ts
type SkillDocument = {
  applicability: string[];
  inputRequirements: string[];
  planningMethod: string[];
  productPreservation: string[];
  generationStrategy: string[];
  refinementStrategy: string[];
  checklist: string[];
  outputStructure: string[];
};
```

| Field | Meaning |
| --- | --- |
| `applicability` | Conditions in which this Skill is suitable |
| `inputRequirements` | Required reference images/facts/materials |
| `planningMethod` | Declarative scene/shot planning instructions |
| `productPreservation` | Product geometry, branding and factual preservation rules |
| `generationStrategy` | Textual generation guidance, not model/API commands |
| `refinementStrategy` | Textual refinement guidance, not executable edits |
| `checklist` | Human/planner checks before accepting an output |
| `outputStructure` | Expected output parts/order, not an evaluated template |

Additional bounds:

- `name`: 1–120 UTF-16 code units, nonblank.
- `description`: 0–1000 UTF-16 code units; required string, `""` allowed.
- Preference `rule`: 1–2000 UTF-16 code units, nonblank.
- Complete serialized document: at most **49152 UTF-8 bytes (48 KiB)**.
- JSON request: at most **65536 bytes (64 KiB)**. Compressed request bodies are not accepted.
- Revisions and declared version numbers: positive integers up to 2147483647, no string coercion for body fields. Content mutations reject exhausted revision/version counters instead of overflowing.
- Unknown keys are rejected at every declared object level; the fixed fields and per-array bounds also cap object/array counts.
- Text is preserved as submitted (no trimming/Unicode normalization), apart from rejecting blank-only required strings. Control characters, fenced code, script tags, `javascript:`, shebangs and executable template markers (`{{`, `${`, `<%`, etc.) are rejected.

Marker checks are only a declaration-format guard, **not a complete script detector or security sandbox**. Nothing here interprets/evaluates/runs any accepted text. Frontends must render it as escaped text, never HTML; future planning consumers must treat it as untrusted instructions subordinate to platform rules, explicit current requirements and product facts.

### Create/edit example

```json
{
  "name": "Catalogue product stills",
  "description": "Preserve product facts while planning clean catalogue views.",
  "document": {
    "applicability": ["Single product catalogue images"],
    "inputRequirements": ["One approved product photograph", "Confirmed product dimensions"],
    "planningMethod": ["List required camera angles before generating"],
    "productPreservation": ["Keep geometry, branding and printed text unchanged"],
    "generationStrategy": ["Use a neutral background and even lighting"],
    "refinementStrategy": ["Change only the explicitly selected region"],
    "checklist": ["Check label spelling", "Compare proportions with the reference"],
    "outputStructure": ["One image per approved view", "A short explanation of any limitations"]
  }
}
```

For PATCH, send this full content plus the latest `revision`. Do not send `ownerId`, `createdById`, `currentVersion`, source fields or timestamps.

### Preference example

```json
{"name":"Catalogue backdrop","rule":"Prefer a neutral white backdrop for catalogue views.","confirmed":true}
```

Create/edit only after an explicit user save/confirmation action. A checkbox/string `"true"`, inferred selection, auto-feedback or previous confirmation is not a server-side substitute for the required literal boolean. Edits also send `revision`. Deletion is a deliberate DELETE with `{revision}` and does not require `confirmed`.

## Export/import package

```ts
interface SkillPackage {
  format: 'personal-skill';
  schemaVersion: 1;
  source: { skillId: string; versionId: string; versionNumber: number };
  skill: { name: string; description: string; document: SkillDocument };
  digest: string; // 64 lowercase SHA-256 hex characters
}
```

The digest covers the other four properties using UTF-8 canonical JSON: sort object keys recursively, retain array order, use `JSON.stringify` string escaping and number representation, and emit no extra whitespace. The server produces/validates the digest. The frontend should normally import the exported JSON unchanged rather than calculate it.

Export includes only the selected content and the exporting local Skill/version IDs and number. It does not include owner account details, full version history, live source links or preferences. Imported Skills always have a fresh Skill UUID, fresh version UUID, local version number 1 and the importing user as owner/creator. Re-importing the same package is allowed and creates another independent copy.

Only the supplied schema's source fields are persisted: declared `source.skillId` → `sourceSkillId`, `source.versionId` → `sourceVersionId`, package `digest` → `sourcePackageHash`. The declared version number participates in the digest, not a new schema column. Origin metadata is immutable, not a foreign key and **never** consulted for authorization, existence, synchronization or access to the source. Exporting a copy declares that local copy/version as the immediate source of the next import.

Digest validation proves package integrity relative to its declaration, not author authenticity: anyone can author a new valid package with arbitrary declared origin UUIDs. UI should label these fields as **declared source** rather than verified provenance. Import does not read or write the original Skill. Invalid persisted documents are also rejected on read/export/resolution rather than emitted as supposedly valid packages.

## Public module exports

- `backend/src/routes/skills.ts`: `createSkillsRouter(service?)`; production uses the no-argument default with the real singleton Prisma client and canonical auth.
- `backend/src/skills/service.ts`: `createSkillsService(db)`, types `SkillsService`, `SkillDetail`.
- `backend/src/skills/index.ts`: `createSkillsService`, `resolveVersion(actor, skillId, versionId)`, and types `SkillsService`, `SkillDetail`, `SkillContent`, `SkillDocument`, `SkillPackage`, `SkillSnapshot`, `Page`, `Pagination`, `SkillListOptions`.

Service method names mirror the contract: `list`, `create`, `get`, `update`, `archive`, `restore`, `versions`, `getVersion`, `exportSkill`, `importSkill`, `resolveVersion`, `listPreferences`, `createPreference`, `getPreference`, `updatePreference`, `deletePreference`. Mutations accept the corresponding unknown JSON value. List methods accept one options object. Every method's first argument is `IdentityActor`.

```ts
import { resolveVersion } from './skills';
const selected = await resolveVersion(actor, skillId, versionId);
// selected and every document array are frozen; createdAt is an immutable string.
// No model, template engine, subprocess or workflow is invoked.
```

The main workflow/planner has **not** been implemented or wired. Main must choose when to authorize/resolve a selected version, persist the required trace, and implement conflict warnings/precedence; a snapshot is not a transferable future authorization token.

## Error contract and body-parser boundary

Errors use the existing application's `{error: string}` JSON error handler. Statuses: 400 invalid shape/UUID/query/digest/declaration; 401 unauthenticated, stale or inactive session; 404 missing or unauthorized resource/version; 409 CAS/lifecycle conflict or invalid stored declaration; 413 body too large; 415 unsupported media type/content encoding. All responses set `Cache-Control: private, no-store` and `Vary: Authorization`. Export sets JSON attachment disposition and `nosniff`.

The router enforces the raw 64 KiB limit when mounted before general JSON parsing, including whitespace-heavy and chunked requests. Content-Length and normalized-body checks provide defense in depth if something already parsed a request, but cannot reconstruct whitespace discarded by an earlier parser for a chunked body. **Mount order is a required integration condition**, not an optional optimization.

## Migration and verification

Migration: `backend/prisma/migrations/20260906120000_personal_skills/migration.sql`.

- Additive creation of exactly the three supplied tables and their declared unique/owner-update indexes. No resets, drops, data rewrites or guesses about existing assets/accounts.
- Delete FKs are `RESTRICT`; update FKs are `CASCADE`, matching Prisma's supplied `onDelete: Restrict` and default `onUpdate` behavior.
- Triggers prevent any SkillVersion update/deletion and conflicting `INSERT OR REPLACE` (including when SQLite recursive delete triggers are off).
- Skill identity, creator/time and source metadata cannot be rewritten. Skills cannot be hard-deleted or replaced. Ownership and lifecycle can change.
- Main alone reviews/applies this migration to the backed-up active database. No active database was opened by this implementation.

Final verification evidence (2026-09-06 19:42 Asia/Shanghai):

```text
node scripts/test-local.cjs backend tests/skillsMigration.test.ts tests/skillsService.test.ts tests/skillsHttp.test.ts
67 passed, 3 files passed; 0 failures and 0 skips (45 HTTP, 15 service, 7 migration tests)
Evidence: .local/test-runs/2026-09-06T11-42-26-211Z-32940

node backend/node_modules/typescript/bin/tsc --noEmit --project backend/tsconfig.json
Exit 0
```

The initial pretests failed because the migration, service and router were absent. One subsequent test-client issue was diagnosed: sending an object through Superagent consumed a literal `__proto__` key before it reached the server; that test now sends raw JSON and proves rejection of the actual wire payload. No production workaround was added for a nonexistent server bug.

All three test files allocate fresh private migrated databases in `vi.hoisted`. Shared fixtures and runner are unchanged. The approved runner creates its own isolated offline environment and retained diagnostic fixtures; no application `.env` was accessed, no external model/network request was made, and no application DB was reset or reused.

### Completion checklist

- [x] Bounded contract agreed with main; no competing handoff implementation.
- [x] Behavior-first pretests and expected failure recorded.
- [x] Additive migration and bounded validator/service/router implemented.
- [x] Initial isolated tests and no-output typecheck passed.
- [x] Final edge-case review and fresh final evidence (67 passing tests and typecheck).
- [ ] Main integration: active DB migration, router mount, frontend, central handoff and later planning (outside this delivery).

### Review conclusions and delivery inventory

The final review additionally exercised chunked/whitespace-heavy request limits, compressed-body rejection, preference size/type bounds, racing edit/archive CAS, and exact scalar column/type/nullability/default/index agreement with the supplied models. Two edge cases were reproduced as failing tests before being fixed: malformed persisted version numbers could reach the resolver, and preference deletion incorrectly inherited the overflow guard for counter-incrementing edits. Both are covered in the final green run. No model-assisted reviewer or external model call was used.

Final migration SHA-256 (file bytes):

```text
1E3AFBDB720F56702BD938FBFB0F20B3C85397FF7A2E8B4575AF71B386AFCBEF
```

Authored files (only within the requested write scope):

1. `backend/src/skills/types.ts` — bounded document, package, snapshot and pagination types.
2. `backend/src/skills/validation.ts` — strict schema/limits, package validation and canonical digest.
3. `backend/src/skills/service.ts` — database authorization, CAS/versioning, import/export and explicit preferences.
4. `backend/src/skills/index.ts` — public exports and planning-only resolver seam.
5. `backend/src/routes/skills.ts` — real authenticated REST router and bounded JSON parsing.
6. `backend/tests/skillsHttp.test.ts` — real bearer/HTTP/privacy/validation/package/preference tests.
7. `backend/tests/skillsService.test.ts` — transactional/revocation/concurrency/resolver/independent-copy tests.
8. `backend/tests/skillsMigration.test.ts` — populated upgrade, exact schema and direct DB invariants.
9. `backend/prisma/migrations/20260906120000_personal_skills/migration.sql` — additive tables/indexes and immutable-history triggers.
10. `docs/refactor/skills-backend.md` — this contract, examples, evidence and integration handoff.

Remaining integration is explicitly outside this change: main's backed-up active DB migration, router mounting, centralized Skill handoff endpoint, frontend UI, and later planning/precedence warnings. No complete-app browser test, model generation, 30-user load test, deployment or full-project test-suite result is claimed. No commits or pushes were made. Existing shared work and fixtures were not edited.
