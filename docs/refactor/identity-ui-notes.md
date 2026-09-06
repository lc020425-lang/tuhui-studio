# Identity UI implementation and integration notes

Date: 2026-09-06. Approved scope: product-visual-refactor-handoff.md §11.
Workspace: `D:\Projects\ai-drawing-platform`.

## Delivery status

- [x] Typed, real identity requests, with separate authenticated management and credential-free public transports.
- [x] Member paging, multi-role edit, activation/deactivation, optimistic revision, duplicate-save protection, safe validation/last-admin/conflict messages, explicit reload of a failed edit.
- [x] Invitation paging, creation, one-time link copy, status display and confirmed revocation. Creation expiry is an integer from 1 through 168 hours.
- [x] Public JoinPage: fragment consumption/removal, server-only role display, username/password setup, 201 acceptance, existing auth-store integration, and secret cleanup.
- [x] 44 focused offline tests, scoped and full frontend TypeScript checks, integration exports and final review.

No commits, pushes, external requests, paid services, real credentials, backend edits or shared app/auth edits were used. No fake ownership-transfer UI was added.

## Exact integration surface

`D:\Projects\ai-drawing-platform\frontend\src\features\identity\index.ts` exports:

```tsx
IdentityManagement
MemberManagement
InvitationManagement
// Types:
MemberManagementProps
Role, Member, MemberPage, MemberUpdate
Invitation, InvitationList, InvitationPreview, InvitationSession
```

`IdentityManagement` renders the member and invitation sections together. Alternatively embed them separately. All three components require **no props**. The combined and member components accept:

```ts
interface MemberManagementProps {
  onMemberUpdated?: (member: Member) => void;
}
```

The callback fires only after a successful PATCH, with the **server-returned** member including its new revision. It is not called on failure, after the editor is dismissed, or for a late result belonging to an old account. It exposes no credentials. Main can use it for self-session invalidation and to refresh any retained admin summary/quota list.

From the Main-owned admin page:

```tsx
import { IdentityManagement, type Member } from '../features/identity';

// Main supplies this callback using its existing auth/navigation infrastructure.
const handleMemberUpdated = (member: Member) => {
  const current = useUserStore.getState();
  if (member.id === current.userId) {
    current.logout();
    useAdminStore.getState().logout();
    navigate('/login', { replace: true });
  }
};

<IdentityManagement onMemberUpdated={handleMemberUpdated} />
```

Keep this surface behind Main's canonical, validated administrator guard. A local token is **not** proof of administrator permission. Components require a user session and present 401/403 errors; server authorization remains authoritative. No membership mutations go through the retired legacy admin endpoints. The retained quota/password-reset UI is separate and unchanged by this delivery.

### Join route

`D:\Projects\ai-drawing-platform\frontend\src\pages\JoinPage.tsx` exports the named `JoinPage`, with no props. Add `/join` as a public sibling of `/login`, **outside UserRoute, AdminRoute, permission guards and authenticated shell**:

```tsx
const JoinPage = lazy(() => import('./pages/JoinPage').then(module => ({ default: module.JoinPage })));
// Within Main's existing Routes/Suspense, alongside /login:
<Route path="/join" element={<JoinPage />} />
```

Do not require logout to open an invitation. Preview/accept intentionally do not use the current account's credentials. On success the page installs the returned user session, installs the same administrator bearer when the server says the new account is an administrator (adminToken is an optional compatibility alias), otherwise clears the administrator alias, then replaces navigation with `/`. Main's UserRoute must load `/me` and use `applyProfile`; this frontend does not synthesize userId, roles, permissions or route access from the preview.

If the auth session changes independently while acceptance is pending, the new account is still reported as created but **the newer existing session is not overwritten**. The user is told to sign out before logging into the newly created account. A network-uncertain acceptance offers login/administrator confirmation rather than automatically retrying a possibly-consumed invitation.

## Role changes and session revocation — Main-owned integration

Observed backend implementation: every successful member PATCH increments both `identityRevision` and `tokenVersion`, including role-only and activation changes. The response supplies a member, not a refreshed JWT.

- Any existing session of that member is invalid, not just sessions created after deactivation. Re-enabling the member does not restore old JWTs.
- If the administrator edits **their own canonical member ID**, Main should clear both auth aliases and require re-login using the callback above. Do not identify an account by username or a same-name legacy administrator row. Refreshing `/me` with the revoked bearer will produce 401; it cannot renew that bearer.
- Editing another member must not log out the acting administrator. Main may refresh other admin UI data; that member's next authenticated request must enforce server revocation. Other tabs/processes require Main's existing cross-tab/session-refresh policy.
- The existing shared API's session-matched 401 behavior and Main's profile validation own logout/navigation. Public preview/accept do not share those interceptors, so a public error never signs out an unrelated existing session.
- Identity views are keyed by the current user token. Reads/mutations are abortable; late responses also compare the captured token with the current store. A logout/account change clears lists, editors and one-time links.
- These components intentionally do not edit role stores, manage global polling, decode JWTs, or restore legacy admin tokens. Main's server-verified `/me` roles/isAdmin hydration remains the authority for admin admission.
- Last-active-admin protection is **not** guessed from a paged list. Member 409 errors keep the unsaved draft, explain revision/last-active-admin protection, and offer an explicit reload that discards the local draft and obtains the current server revision.

## Requests, lifecycle and privacy

All management methods use the existing exported `api` with an `/identity` prefix; its `/api` base and user-JWT interceptor supply the rest. Members and invitations use `{page, pageSize: 30}` with the implemented paged responses. After creation, invitation history refreshes from page 1; after revocation it refreshes the current page. List status says “待使用”, not a guarantee of validity: creator deactivation/demotion can also invalidate an invitation, which preview/accept decide server-side.

Public preview/accept use a private Axios instance with `/api`, `adapter: 'fetch'`, `withCredentials: false`, `withXSRFToken: false`, Authorization disabled, and Fetch `credentials: 'omit'`, `cache: 'no-store'`, `referrerPolicy: 'no-referrer'`. **XHR withCredentials:false is insufficient for same-origin cookie omission**, which is why Fetch is explicit. Tests exercise the actual Fetch adapter's resulting Request, not only config mocks.

- Both public endpoints POST the opaque invitation token only in the JSON body. Acceptance whitelists exactly `{token, username, password}`; no roles, permissions, actor IDs or redirect parameters are sent.
- Created links use the current origin and `/join#token=...`. No query token, navigable token-containing anchor, history state, localStorage or sessionStorage invitation/password copy is created.
- JoinPage reads the token into private component state and strips the **entire fragment** with `history.replaceState`, preserving the existing history state, in a layout effect before preview. Its initializer is pure and survives React StrictMode effect replay. Missing/duplicate fragment tokens fail closed; query roles/tokens are not accepted.
- Main must not record raw location hashes in startup analytics, error reporting or route telemetry before the page mounts. Keep preview/accept request bodies out of server/client logs as well. Browser fragments are not sent in normal HTTP request URLs.
- Closing the creation dialog explicitly clears its token before notifying the parent, cancels view-owned work and prevents late creation/copy results from restoring the secret. Unmount/account changes dispose its private state. A reopened dialog has no token recovery operation.
- Explicit clipboard copy is the sole intended disclosure to the administrator. Closing cannot erase an already copied OS clipboard or a link already shared; revoke a lost/unwanted invitation server-side.
- Closing a view or aborting a request is **not** a server transaction rollback. Pending create/save/revoke closures tell the user to refresh and confirm the outcome; a late Join acceptance cannot install a session after close.
- Raw Axios errors, server error strings, validation details, passwords and tokens are never logged or rendered by this implementation. Error messages are fixed safe UI text. Passwords are cleared on close and after failed acceptance. A 400 acceptance triggers a new preview to distinguish invalid invitation from field validation, not another acceptance.
- Username and password validation matches the inspected backend: username 3–32 ASCII account-name characters; password minimum 8 characters, or 12 for a server-provided admin invitation; maximum 72 UTF-8 bytes. Confirmation is local only.

## Accessibility and layout

Controls, explicit light-token scopes, loading/empty/error states and portalled dialogs use existing studio-ui primitives. Role selection uses native labelled checkbox fieldsets; redemption roles are read-only lists. Inputs have associated labels/help/errors, mutations expose busy/disabled states, errors use alerts and completion/copy messages use live status regions.

Dialogs inherit the existing max-height, overflow-hidden frame, scrollable body and non-scrolling action footer. Long usernames and links cannot push the footer into the body; lists are bounded keyboard-focusable scroll regions with semantic tables and labelled pagination. No shell/nav or shared CSS was changed.

Automated long-dialog checks verify the real shared bounded-dialog structure, body and external form-associated footer. They are **not a browser pixel/zoom audit**. Main should smoke-test the embedded admin tab and public route at 320px, desktop and 200% zoom after wiring.

## Verification

The inspected runner creates disposable fixtures, blocks outbound network, and records redacted evidence under `.local/test-runs`. These are runner-managed artifacts, not application edits. All test credentials are synthetic.

Focused commands from the workspace root:

```text
node scripts/test-local.cjs frontend tests/identity-api.test.tsx
node scripts/test-local.cjs frontend tests/identity-members.test.tsx
node scripts/test-local.cjs frontend tests/identity-invitations.test.tsx
node scripts/test-local.cjs frontend tests/identity-join.test.tsx
```

Combined verification:

```text
node scripts/test-local.cjs frontend tests/identity-api.test.tsx tests/identity-members.test.tsx tests/identity-invitations.test.tsx tests/identity-join.test.tsx
```

Result: **44 passed across 4 files** (API 5, members 9, invitations 12, Join 18). Tests cover real method/path/body/header intent, multi-role/revision payloads, paging, every mutation's duplicate-submit lock, 201 handling, invalid/expired/revoked/used invitations, field validation, safe retries, StrictMode, bounded dialogs, copy failure, secret cleanup and late/cross-account responses.

Full frontend check:

```text
node frontend/node_modules/typescript/bin/tsc --project frontend/tsconfig.json --noEmit
```

Final result: **PASS**, exit 0. An earlier check reported Main-owned AdminRoute diagnostics; those no longer appear in the final full check. This delivery did not edit that shared file. An additional in-memory TypeScript program rooted at the identity modules, JoinPage and vite-env declarations (13 roots, plus their transitive imports) also passed without generating any configuration/build files.

Final combined test evidence: `D:\Projects\ai-drawing-platform\.local\test-runs\2026-09-06T11-34-59-552Z-37292\summary.json` and the adjacent `frontend.log` — 44 passed, zero failures. Full frontend TypeScript was then independently re-run and exited 0. No production build, real-backend smoke test or browser pixel audit is claimed.

## Exact files authored (only allowed paths)

Under `D:\Projects\ai-drawing-platform\frontend\src\features\identity\`:

- `api.ts` — management/public transports and explicit payloads.
- `types.ts` — contract DTOs.
- `useRequestScope.ts` — cancellation and late-account response guards.
- `presentation.ts` — safe errors and date labels.
- `roles.tsx` — checkbox fieldsets and read-only role badges.
- `identity.module.css` — scoped token-based layout.
- `MemberManagement.tsx` — member table/editor and optional callback.
- `CreateInvitationDialog.tsx` — private one-time invitation lifecycle and copy.
- `InvitationManagement.tsx` — invitation table/paging/revocation.
- `JoinInvitation.tsx` — public preview/account creation lifecycle.
- `IdentityManagement.tsx` — optional combined admin surface.
- `index.ts` — stable integration exports.

Additional files:

- `D:\Projects\ai-drawing-platform\frontend\src\pages\JoinPage.tsx`
- `D:\Projects\ai-drawing-platform\frontend\tests\identity-api.test.tsx`
- `D:\Projects\ai-drawing-platform\frontend\tests\identity-members.test.tsx`
- `D:\Projects\ai-drawing-platform\frontend\tests\identity-invitations.test.tsx`
- `D:\Projects\ai-drawing-platform\frontend\tests\identity-join.test.tsx`
- `D:\Projects\ai-drawing-platform\docs\refactor\identity-ui-notes.md`


## Main's live integration update

Main reported successful login, member listing and invitations on the integrated `/admin-embedded?tab=members` page. Main also reported legacy `.admin-shell` dark selectors overriding nested light headings/table cells. Main owns moving this member surface entirely outside that legacy wrapper via a dedicated scoped admin return; StudioShell keeps navigation. This delivery leaves its component scopes intact and adds no `!important` patches. Main's screenshot is `D:\Projects\ai-drawing-platform\.local\refactor-verification\identity-ui\desktop.png`; this agent has not independently performed that visual audit.

After this integration update, the full focused suite was re-run: **44/44 passed**, and the full frontend TypeScript check independently exited **0**. The evidence path above refers to that latest run.
