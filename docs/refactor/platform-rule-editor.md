# Platform rule editor — September 6, 2026

## Delivered scope

The previously adapted six creation-scheme persistence tests are complete and still pass. The platform task changes only:

- `frontend/src/pages/PlatformAdminPage.tsx`
- `frontend/src/features/platforms/PlatformManager.tsx`
- `frontend/src/features/platforms/PlatformEditor.tsx`
- `frontend/src/features/platforms/rules.ts`
- `frontend/src/features/platforms/session.ts`
- `frontend/src/features/platforms/requests.ts`
- `frontend/src/features/platforms/platforms.module.css`
- `frontend/tests/platform-editor.test.tsx`
- This note.

No app, backend, schema, dependency or global CSS edits were needed for the platform UI. Separately requested F4 is complete in the original sidecar scope; F1 lease and F3 selection/completion remain Main-owned. All work remains uncommitted.

## UI and persistence contract

- Uses `StudioUiScope`, the existing studio dialog/buttons/inputs/textareas and local CSS modules. The existing platform route is already a modern surface; no shell/app adjustment is required. The dialog has bounded scrolling, responsive layout, keyboard dismissal and focus restoration.
- Retains platform name, description, numeric sort order, and active/inactive editing plus list toggles. Name-only creation works; the request explicitly initializes `rules.mandatory` and `rules.defaults` to empty arrays.
- Mandatory requirements and recommended defaults are independent string arrays, edited as individually labeled multiline entries. Add/remove is deliberate. Changing only metadata preserves existing strings, including whitespace, embedded newlines and empty strings.
- Preserves every unknown rules key, including nested JSON, on editing and toggling. No hard-delete action, blanket rules replacement, silent truncation or unknown-key removal is introduced.
- If either known key is present but not a string array, the entire existing rules JSON is read-only. Basic metadata can still be edited and toggles still work by sending the original rules object unchanged. There is deliberately no automatic conversion or replacement action. Non-object legacy roots are shown read-only and cannot be silently replaced with `{}`; saves are disabled and toggles fail local validation.
- Validates name (1–80 trimmed characters), description (at most 2000 trimmed characters), integer sort order (0–10000), positive server `rulesVersion`, and the complete rules JSON (at most 20000 `JSON.stringify(...).length` characters, exactly matching the existing backend). Unknown fields count toward the limit.

Read and reused the helpers in `frontend/src/api/index.ts` exactly:

- `getAdminCommercePlatforms()` → GET `/platforms/admin`, unwraps `{ items }`.
- `createCommercePlatform(payload)` → POST `/platforms/admin`.
- `updateCommercePlatform(id, payload)` → PUT `/platforms/admin/:id`, with the helper's existing encoded ID path.

The backend PUT replaces editable fields, so every edit/toggle submits name, description, sortOrder, isActive, the complete rules object, and the original server `rulesVersion`. No client-generated version, owner or admin claim is sent. The shared API client remains responsible for canonical authentication.

The existing planning service snapshots the persisted platform `rulesVersion` and complete `rules` object. The editor now supplies `mandatory`/`defaults` through that existing contract; no planner/backend extension or model invocation is needed. This is not a claim of live model or full browser-to-backend planning acceptance.

## Conflicts, races and session isolation

- Mutation locking is synchronous as well as visible, preventing duplicate submissions or toggles. Success uses the returned server record; older GETs cannot replace it.
- Every list request has a generation, so only the newest applicable response may update the view. Refresh is available to supersede a slow read. Rows cannot be edited while loading or after a failed refresh.
- HTTP 400/409 never cause automatic retries or stale-version overwrites. The local draft remains visible, saving is blocked, and explicit **重新加载最新版本** fetches the full current record/version. The UI warns that this discards the unsaved draft. A failed reload keeps saving blocked; a missing record closes the old editor rather than turning it into a create.
- Other write failures are treated as uncertain outcomes and also require reload instead of blind replay. Messages are bounded UI text, not raw server diagnostics. 401/403 remove displayed records and close editors.
- Both the canonical user and admin stores are observed. A numeric epoch keys the view; tokens are never DOM keys. Account, token or role changes clear lists/drafts, even logout/login to the same account within one React batch. Late success/error callbacks cannot refresh or close a new session's editor.
- The shared auth interceptor attaches credentials asynchronously, so callback checks alone are insufficient. `usePlatformRequests` injects only an AbortSignal through a temporary interceptor while an existing helper synchronously constructs its request, then immediately ejects it. Store changes or unmount abort scoped requests before dispatch or in flight; authentication is never overridden. The same-turn save/account-switch regression verifies that an old form is not transmitted with the replacement account token. The helper calls must remain synchronous at request construction, as verified in the current source.
- No drafts, platform data or versions are placed in local/session storage, and no cross-account cache is introduced. Cancellation cannot undo a write already committed by the server; returning to the page reloads authoritative state.

## Test evidence

Tests use a mocked Axios adapter with real helpers, request/response interceptors, Zustand stores, React components and studio controls. No backend or model is contacted by these frontend tests. All test runs use the root safe runner.

- Initial RED before UI implementation: **30 failed / 3 passed**. `.local/test-runs/2026-09-06T13-55-42-291Z-18832/frontend.log`.
- Additional review RED before the dispatch guard/root-shape fix: **3 failed / 37 passed**. `.local/test-runs/2026-09-06T14-12-05-941Z-34476/frontend.log`.
- Platform suite GREEN: **40 passed**, no skips. `.local/test-runs/2026-09-06T14-13-43-069Z-14788/summary.json`.
- Focused frontend GREEN: **120 passed across 8 suites**, including platform editor, studio controls/shell/style/navigation, session races, route admission and Main's creation workspace UI. `.local/test-runs/2026-09-06T14-17-30-809Z-13636/summary.json` and `frontend.log`.
- Backend retention/F4 recheck: **164 passed across 7 suites**, including the six adapted legacy tests and both managed-stage mismatch cases. `.local/test-runs/2026-09-06T14-17-30-833Z-42156/summary.json` and `backend.log`.
- Frontend app/configuration no-emit checks and a separate strict no-emit check of the new platform test: **passed**. Scoped whitespace check: **passed**.

Reproduce from `D:\Projects\ai-drawing-platform`:

```text
node scripts/test-local.cjs frontend tests/platform-editor.test.tsx tests/studio-ui.test.tsx tests/studio-shell.test.tsx tests/studio-style-scope.test.ts tests/studio-navigation.test.ts tests/api-session-race.test.ts tests/app-route-admission.test.tsx tests/creation-workspace.test.tsx
node scripts/test-local.cjs backend tests/creationSchemes.test.ts tests/schemeBoundaryHttp.test.ts tests/projectAccess.test.ts tests/creationWorkflow.test.ts tests/productProjects.test.ts tests/creationWorkspace.test.ts tests/creationWorkspaceAcceptance.test.ts
```

## Remaining limits

Unsupported legacy rule shapes intentionally stay read-only rather than being migrated. Browser screenshots/manual visual QA, real API/model planning, production deployment and load testing were not performed. The full repository suite was not rerun. No new dependencies, `!important`, global styles, environment-file access, application-database reset, production access, commits or pushes were used.
