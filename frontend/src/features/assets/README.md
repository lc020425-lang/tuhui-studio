# Formal assets UI (bounded P2)

Entry: `pages/AssetsPage.tsx` reads the real user store and mounts `AssetLibrary` with a numeric actor/token epoch. No routes, navigation, shared UI/API files or backend code are changed by this feature.

## Public contracts

- `index.ts`: `AssetLibrary`, `AssetLibraryProps`, and local frontend DTO/input types.
- `types.ts`: `AssetDTO`, `AssetVersionDTO`, `AssetListDTO`, `AssetMetadata`, `AssetUploadMetadata`, `AssetQuery`, `AssetProjectList` mirror the server wire contract. No backend/Prisma/Buffer imports enter the bundle.
- `api.ts`: `listAssets`, `getAsset`, `uploadAsset`, `updateAsset`, `appendAssetVersion`, `recycleAsset`, `listAssetProjects`, `getAssetBlob`.
- The feature API imports the named `api` Axios instance from `../../api`, retaining its real user bearer interceptors. It never creates another client or supplies admin credentials.
- `AssetLibraryProps.actor` must come from the real user store; the request scope rechecks that identity/token rather than trusting arbitrary props. The usual integrator entry is `AssetsPage`, not a manually constructed actor.

## HTTP mapping

| Operation | Request |
| --- | --- |
| List/search | GET `/assets`, `{ page, pageSize: 20, search? }` |
| Full version history | GET `/assets/:id` |
| Upload | POST `/assets`, multipart `file`, `name`, `description`, `visibility`, optional `projectId` |
| Metadata | PATCH `/assets/:id`, only name/description/visibility |
| New immutable file version | POST `/assets/:id/versions`, multipart `file` only |
| Reference-protected soft recycle | DELETE `/assets/:id`; remove from the UI only after success and a fresh list response |
| Optional projects | GET `/projects`, `{ page, pageSize: 100 }`, explicit load-more control |
| Image bytes | Shared Axios GET with `responseType: 'blob'`, using the validated DTO content/preview path |

The shared base URL is `/api`; DTO `/api/assets/...` paths are validated against UUID asset/version IDs and converted to `/assets/...` for that client. Absolute URLs, path-segment identifiers and non-image blob responses are rejected. Raw protected URLs never enter img src or download href. Browser multipart boundaries are not overridden.

## Behaviour

- Explicit server search (button/Enter), previous/next page; no client-side filtering pretending to cover the complete server inventory.
- One PNG/JPEG/WebP, non-empty and <=5 MiB. Private is the default, internal requires selection. The optional project selector uses actual project results and can remain unassociated when project access fails.
- Upload descriptions also respect the multipart parser's 4000-byte field cap; metadata text limits mirror the supplied contract. File signatures/dimensions and all permissions remain server-authoritative.
- Detail Drawer fetches every persisted version. Selecting a historical version shows its stored name/description, dimensions, MIME, size and creation time, not edited current metadata.
- Only `asset.ownerId === currentUserId` exposes edit/version/recycle controls. No admin shortcut, inferred identity mapping, ownership transfer, reference creation or generation action is present.
- History remains a separate `/gallery` link, shown only with `canUseGallery`.
- Explicit opener refs capture `event.currentTarget` for upload, detail and nested confirmations/editors. They do not rely on document.activeElement being the clicked button. Successful recycle restores focus to the remaining refresh control.
- Request tickets carry AbortControllers. Search/selection cleanup aborts its request; a synchronous store subscription aborts all pending work on actor/token changes. Response handling also checks actor/token identity and signal state even if a mocked/non-cooperative request resolves after abort.
- Object URLs are component-local, created only after an accepted response, and revoked on version/selection/user change or unmount. Downloads also revoke after the browser has had time to start consumption. No Base64, tokens, blobs or asset metadata are persisted in browser storage by this feature.
- Online/retry/refresh rereads server list/detail data. Network read errors may retain clearly labelled last-read data; 401/403/404/410 remove unavailable detail content and controls. A 409 recycle rejection leaves the asset and confirmation visible.
- Mutations are not automatically retried. Closing a dialog or aborting a browser request does not roll back a write already accepted by the server. An uncertain response tells the user to refresh and reconcile before resubmitting.

## Tests and verification

From the repository root:

```powershell
node scripts/test-local.cjs frontend tests/assets-page.test.tsx tests/assets-api.test.tsx
```

Tests render real Studio UI/Radix controls with feature API mocks; adapter tests mock the shared client itself. No live API, image model or database calls occur in these tests. The approved runner owns its isolated fixtures/evidence; this feature does not read them or alter the runner.

The focused suite includes private-default upload and list refresh, controlled owner editing, persisted-version selection, authenticated download, reference rejection, search/selection/actor/token races, object-URL lifecycle, reconnect, unavailable responses, permission-gated controls, exact clicked-element focus restoration and multipart/path contracts. A scoped TypeScript noEmit check covers the feature, page and both tests.

## Main-agent integration requirements / limits

1. Mount `/api/assets` only after provisioning the new refactor database and migrations. This UI did not provision or inspect any database.
2. Server-side `search` support and workspace-or-gallery route/navigation access are integrator-owned. Until those contracts are mounted/aligned, API errors are shown honestly; there is no local gallery fallback.
3. The metadata API supplied has no revision/ETag field, and mutations expose no idempotency key. The UI cannot guarantee prevention of concurrent overwrites or reconcile uncertain writes automatically. It adds no invented fields to those requests.
4. Asset references and their creation-workflow consumer remain a later phase. This page does not create orphan references or pretend assets have been attached to a scheme.
5. Browser proof is still required for responsive layout, stacked Dialog/Drawer focus/scroll, actual image decoding/download, protected-asset session expiry and mobile keyboard/safe-area behaviour. Existing legacy global styles are not rewritten here.
