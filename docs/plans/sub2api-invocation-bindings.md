# Sub2API invocation binding implementation plan

**Approved scope:** Existing administrator connection may read credentials of the explicitly chosen imported group/account. Local encrypted binding may be reused by that group's imported models. No upstream mutations, credential creation, balance/settings changes, Git push or production deployment. User additionally authorizes bounded real image calls with synthetic inputs.

**Architecture:** Keep directory sync read-only and separate. Add an administrator-only local binding service using the documented group API-key GET endpoint. Browser only receives IDs, status, generated non-sensitive labels and HMAC revisions, never keys. Binding rereads the selected credential and revalidates local authority/config before an atomic encrypted local write. Existing matching imported providers are enabled together after explicit confirmation; future imports reuse a valid origin/group binding. Edited destinations and existing independent keys cannot be overwritten without explicit approval.

## Work slices
- [x] Backend: bounded, no-redirect group-key reader; origin/group/account validation, secret-free DTOs; HMAC candidate/config revisions; encrypted group binding and guarded updates to imported providers; tests first.
- [x] Frontend: one group/account binding panel inside Sub2API, no manual invocation-key field; explicit key selection and binding/activation confirmation; stale/session/dirty protection; tests with offline adapters.
- [x] Integration: run isolated regression/types/build; read only the configured two image groups; use the administrator-owned key only if uniquely identifiable, otherwise ask user to select account.
- [x] Real verification: up to one image per distinct configured provider/model initially (currently three). Synthetic reference and test scheme/records clearly labeled. Unknown outcome never auto-retries. Verify returned bytes/dimensions and report failures honestly.

## Local API contract
Base path /api/config/admin/sub2api/invocation. Every response Cache-Control private,no-store; current admin role required.
GET / -> {revision, groups:[{groupId,groupName,providers:[{provider,label,models:string[],apiProtocol,active,apiKeyConfigured,compatible}],binding:null|{keyId,userId,accountLabel,keyLabel,boundAt}}]}.
POST /candidates {revision,groupId} -> {revision,groupId,candidates:[{keyId,userId,accountLabel,keyLabel,role,status,available,reason:string|null,expiresAt:string|null,restrictedIps:boolean,candidateRevision}]}.
POST /bind {revision,groupId,keyId,userId,candidateRevision,confirmed:true,replaceExisting:boolean} -> {success:true,updatedProviders:string[],view:<GET response>}.
Binding explicitly activates compatible imported providers in the chosen group; same group future imports need no repeated key or enable step. No real model request is made by listing, binding or importing.

No schema/dependency/system changes intended. Prior source changes and local databases preserved. Tests use scripts/test-local.cjs; paid probes are separate explicit local verification steps, not the automated test suite.

## Verified outcome (2026-09-07)

See docs/refactor/07-sub2api-invocation-and-live-validation.md. Initial 4 model probes failed; after restoring local services and removing the unrequested seed, four 1K/medium baseline requests succeeded. Parameter/time differences prevent a single-cause claim. Total actual requests8, plus one proven local-only connection failure; no automatic replay. This completes the bounded binding/test slice, not product fidelity or native 4K output acceptance. Windows hidden native background launch and true output-size reporting were also regression tested.
