# Bounded planning adapter sidecar

Implemented September 6, 2026, including the request-time authorization hook for the concurrency-queue fee race and review F2 capability-preservation fix.

## Ownership and public contract

Only these implementation deliverables belong to this sidecar:

- `D:/Projects/ai-drawing-platform/backend/src/creation/planner.ts`
- `D:/Projects/ai-drawing-platform/backend/tests/creationPlanner.test.ts`
- `D:/Projects/ai-drawing-platform/backend/src/services/languageModelConfig.ts` (additional F2 scope)
- `D:/Projects/ai-drawing-platform/backend/tests/languageModelCapabilities.test.ts` (disposable real-configuration regression)
- `D:/Projects/ai-drawing-platform/backend/src/routes/config.ts` (language import default only)
- `D:/Projects/ai-drawing-platform/backend/tests/languageImportDefaults.test.ts` (isolated literal regression; no route/operation execution)
- `D:/Projects/ai-drawing-platform/frontend/src/pages/AdminDashboard.tsx` (language editor opt-in checks and hint only)
- `D:/Projects/ai-drawing-platform/frontend/tests/language-provider-capabilities.test.tsx` (isolated editor regression)
- `D:/Projects/ai-drawing-platform/docs/refactor/planning-adapter-notes.md`

Main owns types, input/output validation, authorization and original-image loading, persistence, leases, schema, other route behavior and app integration. The expanded frontend scope is limited to the language provider editor, and the expanded config route scope is limited to its language import capability default.

The adapter consumes the authoritative contract in `D:/Projects/ai-drawing-platform/backend/src/creation/types.ts` and `D:/Projects/ai-drawing-platform/docs/refactor/creation-planning-contract.md`:

```ts
createDefaultPlanningAdapter(): PlanningAdapter

catalog(): Promise<Array<{
  selection: string;
  provider: string;
  model: string;
  label: string;
}>>

prepare(selection: string): Promise<{
  selection: string;
  provider: string;
  model: string;
  execute(
    snapshot: PlanningSnapshot,
    images: ReadonlyArray<{ mime: string; bytes: Buffer }>,
    beforeRequest?: () => Promise<void>,
  ): Promise<unknown>;
}>
```

`execute` returns only parsed model content, not a `PlanningOutput` assertion, an upstream response envelope or a persisted record. Main must validate the full output, assign server direction IDs and persist the validated result. A syntactically valid but schema-invalid response remains unchanged for main to reject; the adapter never repairs or fabricates fields.

## Model selection and secret handling

- Read configuration with the existing `loadLanguageModelConfig('multimodal')`. Only own entries in `bindings` are eligible. Top-level defaults and model-list-only entries are not selections.
- A selection must exactly equal the binding's qualified `provider::model`; no trimming an incoming selection into a match, raw-model matching, alias normalization or default fallback.
- Require nonempty, non-whitespace binding key and base URL, canonical nonempty provider/model fields, a supported image-carrying language protocol, and **`binding.supportsImages === true`**. An image-compatible serializer alone does not establish model capability.
- Supported protocols are `openai-messages`, `anthropic-messages` and `google-gemini`. Reject `openai-completions` and unknown protocols instead of downgrading or silently normalizing them.
- `catalog()` exposes only `{selection, provider, model, label}`. No API key, base URL, protocol or chosen-default field is returned. No bindings or the loader's unconfigured `HttpError(400)` means an empty catalog.
- `prepare()` reloads current configuration. Missing, disabled, invalid, unsupported or unqualified selections fail with a generic `HttpError(400)` before an execute closure is returned.
- Credentials are copied as primitive values into the private prepared closure. They are never added to snapshots, messages, catalog entries or the public prepared object. Preparation does not make a model request.
- Unexpected configuration failures become generic `HttpError(502)` errors, without propagating a source message, stack, cause, URL or key.

### Review F2: require explicit per-model image capability and fail closed

The former protocol-only gate was insufficient: a real `ApiConfig` with `{text:true,multimodal:false}` was listed and could reach the paid-request boundary. `LanguageModelBinding` now has optional `supportsImages?: boolean`, derived from raw per-model declarations while loading the existing configuration. Optionality keeps older typed consumers compatible; **the planner rejects missing/false/non-boolean capability** in catalog, prepare and the post-queue configuration re-read.

The existing normalized capability parser drops explicit `false`. The loader therefore reads image declarations from the original `ApiConfig.capabilities` JSON without modifying that parser or the existing language-model admission/default/selection behavior. **`__group` identifies a provider/catalog category, not proof that a model accepts images; it is never inherited into `supportsImages`.** Only raw per-model `multimodal === true` is positive, apart from explicitly configured legacy vision model fields:

| Declaration | Binding classification | Planner |
| --- | --- | --- |
| Per-model `multimodal: true` | `true`; group marker has no effect | Eligible if all other checks pass |
| Per-model `multimodal: false` | `false`, even if `__group.multimodal` is true | Reject |
| Invalid explicit per-model value, including string `"true"` | Unknown; never coerced to positive | Reject |
| No per-model image declaration, even with `__group.multimodal: true` | Unknown; category markers are not model-level capability | Reject |
| Only `text: true` on the model, no raw image declaration | Unknown | Reject |
| Explicit canonical/deprecated legacy vision configuration | `true` | Eligible if all other checks pass |
| Legacy text/shared historical configuration | `false` | Reject |
| Synced-unclassified Sub2API binding | Unknown | Reject |

No model-name guessing, protocol-based capability inference, paid probes, extra provider queries or fake selections are used. Text and unclassified bindings remain available to existing general-language consumers: only the planner filters on this new metadata. Public catalog/prepared objects still contain only their original fields; neither capability metadata nor credentials are added to snapshots or public model objects.

A capability revoked from true to false or removed while queued is rejected by the real configuration re-read before the authority hook or network request, even if a positive group marker remains. No stale capability, replacement credentials, automatic retry or additional fee is permitted. The flag represents administrator-declared support, not a live-probed guarantee that an upstream implementation honors its declaration; upstream failures remain safe and never downgrade/drop images.

### Editor and import defaults: explicit opt-in only

- All three `LanguageProviderEditor` vision-default paths (checkbox display, save/edit payload and adding models) use per-model `multimodal === true`. Missing/false-stripped metadata and new model IDs stay unchecked and save as `multimodal: false`.
- Text defaults remain `text !== false`; no image/video editor behavior is changed. Existing explicit image declarations are preserved, and a user can explicitly opt in or out with the per-model checkbox.
- The admin hint states that newly added/imported models default to no image support, each model must be confirmed individually, and model names, protocols and provider categories do not prove image capability. The existing editor is exported solely to enable direct isolated component regression tests without mounting the administrator page.
- The language import initializer in `D:/Projects/ai-drawing-platform/backend/src/routes/config.ts` sets only its former `multimodal: true` default to **`false`**, preserving `text: true` and all other module defaults. The current import body contract has no validated model-level vision declaration, so arbitrary body flags, group aliases, names or protocol choices cannot opt a model in. A later explicit per-model edit can do so.
- No stored-provider migration, remote configuration read, Sub2API discovery/sync/import invocation, or local service operation is performed by this work.

## Actual request boundary: no fee while queued or revoked

The existing `withAiConcurrencyLimit` may queue after main's initial authorization check. The adapter therefore performs this sequence inside the released concurrency callback:

1. Construct the ephemeral messages from the supplied snapshot and original images.
2. Reload the current configuration and look up the exact own binding again, requiring its current `supportsImages` to be literal true.
3. Require its provider/model, key, base URL and protocol to match the prepared closure exactly. Removal, disabling, revoked/unknown image capability, blank credentials or replacement fails closed. A label or unrelated default change alone is not a request configuration change.
4. Await the per-execution `beforeRequest` callback, if supplied. This is the last awaited operation before `requestLanguageChat`.
5. Make exactly one language request, parse its one response and release the concurrency slot through the existing helper.

Main retains its initial check **and passes this hook on every service execution** to recheck session/access, saved-input/dependency revisions and run/lease authority after queueing. The callback is optional for interface compatibility, not a substitute for the service's required authority check. The adapter does not know or reconstruct those database rules.

A hook rejection, unavailable configuration or changed binding produces a generic `HttpError(502)` with **zero `requestLanguageChat` calls**. No upstream or authority-source exception is retained or logged. The adapter does not use replacement credentials, return a new default, retry, requeue or renew a lease. An explicitly new attempt must prepare again. These are request-boundary checks, not a claim of an atomic transaction spanning the configuration database, authorization database and remote provider.

## Evidence, reference roles and Skill treatment

- The first user message contains `JSON.stringify(snapshot)` in full, including project SKU/product rules, platform rules/version, saved requirements/product facts, all reference IDs/purposes/descriptions, complete material metadata, the pinned Skill document/version, precedence and model identity.
- All eight Skill fields are addressed explicitly: `applicability`, `inputRequirements`, `planningMethod`, `productPreservation`, `generationStrategy`, `refinementStrategy`, `checklist`, `outputStructure`.
- Two fixed system messages provide policy and a JSON response schema. No user-authored Skill, reference description, rule or requirement is promoted to a system message.
- Each material gets its own user message pairing role/metadata with exactly one `data:image/...;base64,...` part. Material order is retained even when a scene precedes a subject. Separate messages retain the pairing when native language serializers regroup text and image parts.
- Product-subject means observed product identity; product-detail means local visible-detail evidence; scene-reference means background/lighting/composition inspiration, never replacement product facts.
- Require the image/material counts, MIME types and byte lengths to agree, at least one product-subject, and the snapshot's model identity/selection to match the prepared model. Inconsistency fails before a request with a generic `HttpError(400)`; images are never silently omitted.
- PNG, JPEG and WebP are the shared client's supported data-URI formats. Unsupported MIME types fail closed rather than being dropped by native serializers.
- Original supplied buffers are Base64-encoded byte-for-byte only. No decoding, compression, resizing, URL fetching or filesystem reads are performed by the adapter. Main supplies already-authorized immutable original versions.
- Messages, image Base64 and the callback exist only for that execution; they are not stored on the adapter/prepared object, added to the input snapshot or returned with the output.
- Templates, role delimiters, scripts, URLs and alleged tool declarations remain untrusted data. Nothing evaluates, interpolates or executes them. No tools/functions are supplied to the language helper, and the adapter neither imports nor calls an image-generation API.

The prompt requires product facts and mandatory platform constraints to remain authoritative, and asks for explicit source-labelled conflicts instead of silent overrides. It also asks for missing-view/unsupported-assumption risks and prohibits absolute-fidelity promises. Prompt instructions guide model behavior; they do not prove factual correctness or eliminate model-level prompt injection. Main's validation and unresolved-conflict adoption gate remain mandatory.

## Request and output bounds

- Only `requestLanguageChat` inside `withAiConcurrencyLimit` is used.
- `timeoutMs: 60000`, `maxTokens: 8192`, `temperature: 0.2`, **`jsonMode: false`**. Strict JSON is requested in the prompt. Enabling JSON mode would enable the shared helper's automatic format-error retry and is deliberately forbidden here.
- The prompt requests exactly `summary`, `directions` (1–4), `warnings`, and `conflicts`. Each direction requires `title`, `palette`, `background`, `lighting`, `composition`, `purpose`, `prompt` and `risks: string[]`. Conflicts require `message` and `sources`, drawn only from `platform | product-facts | requirements | skill`. No server IDs or additional fields are requested.
- Schema guidance mirrors current main-validator field limits: summary 2000; direction title 120, palette/lighting/purpose 600, background/composition 1000, prompt 4000; risks up to 8 strings of 500; warnings up to 12 strings of 500; conflicts up to 8 messages of 1000 with 2–4 distinct source labels. The prompt also requests serialized output within main's 48 KiB validation limit. Keep guidance synchronized if main changes validation.
- Response content received from the shared helper is capped at **65536 UTF-8 bytes**, measured before this adapter trims whitespace or removes a fence. This is a parser-content bound, not a streaming HTTP-envelope cap; the shared helper already extracts response text.
- Parse one strict JSON value once. A single surrounding `json` fence (LF or CRLF, case-insensitive label, optional outer whitespace) is accepted. Prose, multiple responses/fences, comments, trailing commas, malformed JSON and oversized content fail with a generic `HttpError(502)`.
- Upstream non-success responses, thrown exceptions and timeout/concurrency/hook failures are also replaced by generic safe errors. No raw response, payload, parser excerpt, source exception/cause, credential or URL is exposed or logged. No repair, second parse, automatic retry, fake output or fallback model is used.
- The 60-second timeout bounds the shared helper's network request, not time spent waiting in the existing concurrency queue. Main owns planning capacity, lease expiry and the post-queue authority hook.

## Verification

The planner unit suite mocks only the three existing boundaries (`languageModelConfig`, `languageClient`, `aiConcurrency`), leaving the adapter, buffers, JSON parser and `HttpError` real. Its known-good binding fixtures declare `supportsImages: true` explicitly.

The focused capability suite **does not mock the loader or database**. It allocates/migrates a fresh checked SQLite fixture, verifies Prisma's actual attached database path before fixture writes, writes encrypted synthetic provider/site credentials, and uses the real loader, capability handling, credential decryption and language selection. Only the language-request function and queue boundary are mocked. No application/production database, model API or image-generation call is used, and fixture databases are retained rather than reset or reused.

The import-default suite reads the source file and evaluates **only its isolated boolean-only object literal**, after a TypeScript AST whitelist excludes calls, property lookups, getters, spreads and computed names. It never imports the router, constructs an app/database or invokes any route, Sub2API operation or remote configuration function. This verifies the default expression, not a runtime import operation.

The frontend suite directly renders `LanguageProviderEditor` with local callbacks. Remote configuration, provider discovery and Sub2API functions are prohibited stubs, asserted never called. No administrator page, running service or stored provider is accessed.

TDD evidence:

- Initial adapter tests failed before implementation, then passed 88/88. Schema-bound and queued fee-race tests were separately observed failing before their implementations, then passed 111/111.
- F2 reproduced through the real loader: an explicitly text-only model was listed and made one **mocked** request instead of zero. The initial focused suite failed 19/20 tests before capability preservation and gating were added.
- The conservative no-group-inheritance tests exposed category-only admission and queued loss of a per-model declaration despite a remaining positive category marker; these were observed failing before the fix.
- All 5 isolated import-default checks failed with the previous `multimodal: true` literal. The direct editor suite exposed 10 failing default/hint behaviors before the three opt-in checks and hint were fixed.
- Final targeted results: **147/147 backend tests passed** (116 planner, 21 real-configuration capability, 5 isolated import-default and 5 unchanged language-selection compatibility tests), and **12/12 frontend editor tests passed**.

```powershell
node scripts/test-local.cjs backend tests/languageModelCapabilities.test.ts tests/languageImportDefaults.test.ts tests/creationPlanner.test.ts tests/languageModelConfig.test.ts
node scripts/test-local.cjs frontend tests/language-provider-capabilities.test.tsx
```

Coverage includes exact qualified selection, credentials-free public state, all three image-carrying protocols, all ordered materials and original bytes, exact snapshot/Skill transmission, inert templates, bounded strict JSON, safe failures and no automatic retry. Capability regressions cover explicit per-model true/false, unknown/invalid values, group-only marker exclusion, legacy/synced classification, unchanged generic language catalogs, changes before preparation and queued true-to-false/unknown changes with no request. Editor/import regressions cover unknown/new/false-stripped metadata, explicit opt-in/out, unchanged text defaults and no capability inference from names, protocols, categories or unvalidated body data.

Non-emitting typechecks cover the backend and frontend source projects and focused tests. Only the nine files listed above are authored; main's other review scopes and running local services are untouched. The safe runner retains its own disposable fixtures/evidence. No environment file is opened or changed, no dependency is installed, and no commit or push is performed.
