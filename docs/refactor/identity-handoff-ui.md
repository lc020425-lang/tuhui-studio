# Ownership handoff UI — integration and verification

Date: September 6, 2026. Workspace: `D:\Projects\ai-drawing-platform`.

## Delivery

- [x] Explicit paged source/recipient selection through the existing `listMembers` API. No raw-ID input, inferred usernames, default owner, or automatic handoff on deactivation.
- [x] Actual paged `project | scheme | asset | skill` candidates. Mixed `{type,id}` selection survives kind/page changes, is capped at 100, and clears on source/session changes.
- [x] Accessible bounded confirmation with source, recipient, resource types, names and counts. Duplicate POST protection and precise atomic 409 feedback preserve all selections without reporting partial success.
- [x] Abort and late-result guards, including a monotonic local session epoch that survives batched A→B→A token transitions.
- [x] Paged, allowlisted audit summaries with an explicitly page-local ownership-event filter. No raw details, JSON dump, credentials or arbitrary event names are rendered.
- [x] Offline tests and frontend TypeScript verification. Final evidence is recorded below.

## Exact integration contract

Import the **named** export directly from:

`D:\Projects\ai-drawing-platform\frontend\src\features\identity\HandoffManagement.tsx`

```tsx
// From Main's frontend/src/pages/MemberAdminPage.tsx:
import { HandoffManagement } from '../features/identity/HandoffManagement';

<HandoffManagement />
```

**No required props.** The stable optional prop is:

```ts
interface HandoffManagementProps {
  onHandoffCompleted?: (result: {
    success: true;
    eventId: string;
    count: number;
    fromUserId: string;
    toUserId: string;
  }) => void;
}
```

The callback contains exactly those five fields. It runs only when the response confirms `success === true`, supplies an event ID, and its count equals the entire explicit submitted selection. It does not run on 409, other failures, partial/malformed success, cancellation, or obsolete-session responses. It can refresh Main-owned project/asset/Skill summaries; it does not change auth state or member activation.

`HandoffManagementProps` is exported from the component file. Transport/result DTO types are exported from `D:\Projects\ai-drawing-platform\frontend\src\features\identity\handoff-api.ts`. The existing identity barrel and components were not edited.

Main must mount this behind its verified canonical administrator guard and outside legacy `.admin-shell` / `.ai-app-shell` styling. This component supplies its own `StudioUiScope`, token-based CSS module and studio-ui dialogs/controls. No `!important`, shell/nav changes, app wiring, schema or backend modifications were made here.

## Request contracts

All requests use the existing authenticated Axios `api`, retaining the shared `/api` base and unified user-JWT interceptor. No custom credentials, legacy admin endpoint or external URL is used.

| Action | Request |
| --- | --- |
| Source/recipient options | Existing `listMembers(page, signal)` → `GET /identity/members?page=<page>&pageSize=30` |
| Resource candidates | `GET /identity/handoff-candidates?ownerId=<selected member ID>&kind=<selected kind>&page=<page>&pageSize=30` |
| Confirmed handoff | `POST /identity/handoffs` with **only** `{fromUserId,toUserId,items:[{type,id}]}` |
| Audit history | `GET /identity/events?page=<page>&pageSize=30` |

The POST builder deliberately strips `name`, `projectId`, `schemeId`, `revision`, `archived` and any extra metadata. It never sends or modifies creator, visibility, sharing, roles or activation fields. Candidate revisions are informational; the supplied POST contract has no optimistic-revision field. Ownership/concurrency/private-scope enforcement remains server-side and atomic.

Source and recipient selectors have independent page controls. Selected server members remain pinned when another options page is displayed. Inactive members can be sources; recipients must be active and different. Refreshing member options updates a selected member's known activation state. No unbounded member/resource preload or automatic parent/child expansion occurs.

## Selection and confirmation behavior

- Selection keys include **both type and ID**; identical IDs in different resource tables remain distinct.
- Type changes and resource pagination preserve the full explicit selection. Missing items on a newly loaded page are not silently removed, because absence on one page is not proof of deletion.
- At 100 selections, unchecked resource boxes are disabled; checked boxes and selected-list remove actions remain usable. The state updater also enforces the cap against immediate/batched events.
- Switching source clears the entire selection and resets candidate kind/page. Changing recipient does not silently alter the scope.
- Resource names, archive state, version and parent identifiers come from actual candidate responses. IDs are truncated with full-ID tooltips for disambiguation; there is no typed-ID or username-resolution field.
- The confirmation snapshot lists source, recipient, every selected type/name, per-type counts and total selected count. The safest action (“返回调整选择”) receives initial focus. Escape/cancel restores the review button; completed/uncertain closure returns focus to the source selector when the review button is disabled.
- Dialog header/footer use the existing bounded studio-ui primitive; long names and up to 100 rows remain in the scrollable body. The selected list and candidate/audit tables are also bounded scroll regions.
- Confirmation warns that only current ownership of explicit items changes. Original creator/history/visibility remain unchanged; no implicit parent/child transfer, sharing, or publication is requested.
- After verified complete success, selection clears and the current candidate and audit pages refresh from the server. No synthetic audit event or fabricated partial result is appended locally.

## Atomic conflicts and safe retry

Known server 409 messages are mapped to fixed, specific UI explanations:

1. **Recipient cannot access a private parent scope/project:** explicitly review/select necessary owned parent/resources, or cancel. The UI never widens visibility or auto-selects a parent.
2. **Private-parent transfer would strand unselected children:** explicitly choose a coherent scope, or cancel. No unselected children are moved automatically.
3. **Recipient inactive/unavailable:** refresh the member options and choose a different active recipient.
4. **Selected object unavailable or no longer owned by the source:** refresh candidates and inspect the preserved selection.
5. **Other 409:** safe generic ownership/scope conflict text, not the raw server diagnostic.

Every 409 explanation states that **no resources were transferred**, preserves the entire mixed selection, and produces no completion callback/status. Returning to edit and explicitly reviewing/confirming again is the retry path. The key regression covers a failed scheme+asset request, retention of both selections, explicit addition of a project, and a second POST containing exactly those three selected pairs.

A network/5xx failure, malformed success, count mismatch, or closure while POST is pending is **uncertain**, not proof of rollback. The UI keeps selection, does not report success, and disables blind resubmission. The user must inspect refreshed candidates/audit records and explicitly acknowledge that inspection before opening a new confirmation. That acknowledgement itself makes no POST. Aborting the browser request does not undo a transaction the server may already have committed.

## Session and request lifetime

The component subscribes to every user-token transition and increments a component-local epoch. This protects even a batched A→B→A transition that would defeat a token-string-only React key. Each view-owned request combines the existing cancellation scope with the captured epoch; obsolete responses cannot publish candidates, audit rows, selection, success or callbacks.

Source changes unmount/cancel the previous candidate view. Closing confirmation cancels its request immediately. Logout/session changes remount or remove all handoff state, including cached member labels, selections and dialogs. No component state is persisted to localStorage/sessionStorage, and no global store or shared API behavior is changed.

Main still owns authenticated route admission, shared session-matched 401 handling and canonical permissions. A token's presence alone is not claimed as proof of admin authority; all three management endpoints remain server-authorized.

## Audit display boundaries

The default filter is “仅显示当前页的交接记录”. It filters only the **currently loaded page** of identity events. The visible message explicitly says this is not the whole-history count. Pagination uses server `hasMore` even when the filtered page has zero ownership events; an empty page says “本页没有符合筛选的记录”, not that the entire history is empty.

For `ownership.transferred`, the UI reads only `detail.fromUserId`, `detail.toUserId` and recognized `detail.items[].type/id` structure. It shows canonical member names only when those IDs were actually seen in paged member responses; otherwise it uses a bounded UUID label or an unknown-member label. It never resolves identities by username or dumps unknown fields. Recognized resource types become per-type counts; malformed/incomplete details get a safe fallback rather than guessed counts.

Other known identity events show fixed summaries. Unknown event types—including Object.prototype key names such as `__proto__`—remain safe “其他身份事件” text. Credential-bearing nested fields, arbitrary type strings and invalid timestamp/actor strings are not rendered. No `pre`, raw JSON view, diagnostics logging or external lookup is used.

## Verification

The test runner was inspected before use. It supplies disposable isolated fixtures, blocks outbound network, and records evidence under `.local/test-runs`; only synthetic credentials and fake Axios adapters are used. No browser actions, real accounts, live handoff, model requests, application `.env` reads, commits or pushes were performed.

Focused runner command from `D:\Projects\ai-drawing-platform`:

```text
node scripts/test-local.cjs frontend tests/identity-handoff.test.tsx
```

Current focused result: **26 passed**, including transport/payload allowlists, paged selection, active-recipient validation and refresh, cross-kind stable IDs, cap 100, atomic mixed-scope 409 retention/retry, duplicate confirmation, long dialog/focus, uncertain results, cancellation, old-source/ABA session races, page-local audit filtering, defensive event labels and credential suppression.

Frontend type check:

```text
node frontend/node_modules/typescript/bin/tsc --project frontend/tsconfig.json --noEmit
```

A full frontend type check passed during implementation; final rerun status and final runner evidence are appended below. No browser visual audit or live-backend mutation is claimed by this agent. Main owns the live integration checks.

## Exactly five authored files

- `D:\Projects\ai-drawing-platform\frontend\src\features\identity\HandoffManagement.tsx`
- `D:\Projects\ai-drawing-platform\frontend\src\features\identity\handoff-api.ts`
- `D:\Projects\ai-drawing-platform\frontend\src\features\identity\handoff.module.css`
- `D:\Projects\ai-drawing-platform\frontend\tests\identity-handoff.test.tsx`
- `D:\Projects\ai-drawing-platform\docs\refactor\identity-handoff-ui.md`

## Final verification evidence

Final rerun on September 6, 2026:

- `node scripts/test-local.cjs frontend tests/identity-handoff.test.tsx` — **PASS, 26/26**, exit 0.
- `node frontend/node_modules/typescript/bin/tsc --project frontend/tsconfig.json --noEmit` — **PASS**, exit 0.
- Evidence: `D:\Projects\ai-drawing-platform\.local\test-runs\2026-09-06T12-20-17-522Z-37112\summary.json` and adjacent `frontend.log`.

The final checks include the exact mixed-scope 409 regression and defensive fixes for unknown prototype-key audit event names and extra server response fields reaching completion callbacks. The five-file write scope and direct named-export/no-required-props contract remain unchanged.
