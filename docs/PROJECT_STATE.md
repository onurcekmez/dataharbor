# Project State

Last reviewed: 2027-01-01.

## Current phase

**Slice 6B.3 (Dynamic page/SPA changes for List extraction — `LST-05`) closed** (approved after independent code review and native Google Chrome verification following a full extension reload on baseline `7981b4a`). Per `docs/PRD.md`, `LST-05` requires revalidating selectors against the current page state so DOM changes or redirects do not silently create incorrect records (not manual List CSS editing). Adds shared `verifyLiveDocumentContext` live frame `documentId`/URL post-checks across picker and list/template handlers with original-`documentId`-scoped cleanup, `mountedHref` URL-change checks for `history.pushState`/`replaceState` without host-page monkey-patching, bounded non-reversible FNV-1a candidate fingerprinting (`keyAttrHash`, `structureHash` including sorted classes and selector-relevant attributes excluding form `value`/`style`, `contentHash` binding text to exact DFS element/child-node positions including empty sibling slots and bounded whitespace scanning, and fail-closed `incomplete` truncation flags at `48` elements / `128` text nodes / `176` child nodes / `512` chars / `4,096` raw text scan / `16` URLs / `32` attributes per element), explicit `sample-excluded` confirmation guards on `manual` and `repair` scopes (never silently swapping the sample; EN/TR guidance to re-include or reselect sample; `template` scopes remain flexible), shared `validateConfirmedSample` checks across `resolveListField`, `revalidateFields`, and `buildContainerRule`, relative sibling order-inversion checks (prefix-max / suffix-min), `replaced` candidate/row status skipping saveable rows and rendering localized EN/TR labels (plus `identity-fingerprint-incomplete` warnings), `parentChildIndices` `null` serialization in `listHandlers.ts`, and `container-mismatch`/`stale-context`/`not-confirmed`/failed re-extraction stale-preview handling in `App.tsx` that preserves `pendingSave` and never treats failed extraction as a valid preview. Also fixes the pre-existing locale-switch lifecycle regression in `entrypoints/sidepanel/App.tsx` (`[]` mount effect reading latest `t` and callbacks via synced refs, zero ESLint suppressions). Zero new dependencies, permissions, or DB migrations (`DB_SCHEMA_VERSION = 4`).

*Previous closed slices:* **Slice 6B.2 (`FLD-06`)** committed at `7981b4a` (CI run `52796373796` passed). **Slice 6B.1 (`TPL-05`, `TPL-06`)** committed at `bb1145e` (CI run `52753896398` passed). **Slice 6A (6A.1 & 6A.2)** committed at `77a3fa2` / `3d61058` (CI runs `52739895679` / `52745059330` passed). **Slice 5C** committed at `c772c65` (CI run `52712152983` passed). **Slice 5B** committed at `301e4d3` (CI run `52698085918` passed). **Slice 5A** committed at `806298b` (CI run `52517680163` passed).

*Receipt, update, and counter semantics:* Every dedupe-aware save writes an immutable `OperationReceipt` (no duplicated captured payloads) and a new `Run` with disjoint terminal counters (`created + updated + skipped + kept === totalSubmitted`, `run.recordCount === created + kept === dataset.recordCount delta`) plus orthogonal `ambiguous` count (`0 <= ambiguous <= skipped + kept`). Retrying a dedupe-aware `operationId` resolves strictly from `operationReceipts` without inspecting mutable live record content. Updating a matched record preserves its immutable creation/operation/row metadata, updates current content/provenance/`template`, increments `recordRevision`, and sets `updatedAt`/`lastOperationId` without rewriting historical `Run` provenance.

*Known limitations:*
- CSV leading-apostrophe neutralization is a conservative OWASP-aligned mitigation and is not universally safe across every spreadsheet application, locale-dependent delimiter/decimal import (e.g., semicolon-containing strings in European/Turkish locales), or save/reopen cycle; stored data is never modified.
- Underlying browser/OS `navigator.clipboard.writeText` calls cannot be cancelled once dispatched; the clipboard coordinator blocks overlapping writes and suppresses stale UI feedback until the in-flight write settles.
- AI-ready Markdown structural separation does not guarantee immunity against downstream prompt injection.
- Pre-release list templates created prior to the semantic `snake_case` class-filter fix (whose persisted `positionalChecks` omitted ordinary semantic classes) fail closed against updated live signatures and should be recreated once; storage schemas, exports, and valid existing templates remain compatible.
- Unconfigured historical datasets with unindexed legacy rows (`dedupeKey === undefined`) fall back to an `O(n)` canonical scan until updated/indexed; new and updated rows use the sparse `[datasetId+dedupeKey]` index.
- Items exceeding bounded fingerprint limits (`512` normalized chars, `48` elements, `128` text nodes, `176` child nodes, `4,096` raw text scan, `16` URL attributes, or `32` attributes per element) fail closed with `identity-fingerprint-incomplete` unless excluded or narrowed; benign dynamic class/attribute changes during an active session may also flag `replaced`.
- After rebuilding `.output/chrome-mv3/`, perform a full extension reload in `chrome://extensions` (and refresh open target tabs) so `background.js`, `content-list.js`, and the side panel stay on matching schema enums (stale pre-6B.3 workers reject `'replaced'`).
- E2E test #11 uses a temporary manifest copy with `host_permissions` solely for localhost UI automation; the production manifest stays minimal and native Chrome toolbar-click `activeTab` verification passed.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB migrated non-destructively to `v4` (`DB_SCHEMA_VERSION = 4`, `STORAGE_SCHEMA_VERSION = 2`, `LIST_ENTITY_SCHEMA_VERSION = 1`, `OPERATION_RECEIPT_SCHEMA_VERSION = 1`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `LIST_EXPORT_SCHEMA_VERSION = 1`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest: `minimum_chrome_version: "116"`, permissions `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`; `content-probe.js` removed).
- Baseline before Slice 5C: `301e4d3` (Slice 5B, CI run `52698085918` passed).

## Verified checks (2027-01-01)

- Automated checks (Slice 6B.3 closeout on `7981b4a`): `npm run lint`, `npm run typecheck`, `npm test` (24 files, 256 tests — including `listHandlers.test.ts` [6], `listScopeOverlay.test.ts` [14], `listExtraction.test.ts` [12], `sidepanel.test.tsx` [48]), `npm run build` (`.output/chrome-mv3/`, `1.45 MB`: `background.js` `372.09 kB` [`372,090 B`], `chunks/sidepanel-zeJYRoiK.js` `780.67 kB` [`780,669 B`], `content-capture.js` `182.50 kB` [`182,495 B`], `content-fields.js` `12.76 kB` [`12,763 B`], `content-list.js` `64.94 kB` [`64,945 B`], `content-picker.js` `20.66 kB` [`20,660 B`], `assets/sidepanel-CNGlpk7y.css` `13.19 kB` [`13,192 B`]), `npm run test:e2e` (16/16 headless Chromium, `21.7s`), and `git diff --check` all passed.
- Baseline before Slice 6B.3: `7981b4a` (Slice 6B.2, CI run `52796373796` passed).
- Independent verification (Slice 6B.3 closeout): **256/256 unit tests** and independent code review passed.
- Native Chrome verification: **Slice 6B.3 PASS** (after a full extension reload, all previously failing `LST-05` scenarios passed on the real toolbar-click `activeTab` flow: manual sample exclusion/re-inclusion/confirm/extraction, SPA `pushState`/`replaceState`, same-URL reload invalidation, class/attribute swaps, sibling text redistribution including empty slots, oversized fingerprint warning and `stale-candidates` recovery, and `EN ↔ TR` locale switching without resetting active scopes). **Slice 6B.2 PASS** (`7981b4a`). **Slice 6B.1 PASS** (`bb1145e`). **Slice 5C approved for closeout** (`c772c65`). **Slice 5B PASS** (`301e4d3`, 199/199 unit tests and 6 regressions verified). **Slice 5A PASS** (`806298b`).
- Native Chrome verification: **Slice 4D.2 PASS** (independent verification confirmed manual list extraction regression resolved: 20 candidates, 20 confirmed records, 20 extracted rows, 0 missing values, 0 errors; prior native checks passed list template duplication, visual container/field repair, outside-sample rejection and save blocking, revalidation, rev 2 persistence, dirty draft discard and overlay cleanup, template extraction of 20 rows / 40/40 cells with 0 errors, and preservation of 40 historical records and revision provenance). **Slice 4D.1 PASS** (`books.toscrape.com`: Page 1 `20/20`, Page 2 fresh panel `20/20`, `80/80` cells, 0 missing/errors, 40 appended records).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

- Remaining Slice 6 / P1 requirements (`TPL-05` and `TPL-06` completed in Slice 6B.1; `FLD-06` completed in Slice 6B.2; `LST-05` completed in Slice 6B.3): `UI-04`, `DAT-04`, `DAT-05` mapping UI, `DAT-06`, `DAT-07`, `DAT-09`, `EXP-05`, `EXP-06`, `SEC-06`, `SEC-07` (`SECURITY.md`, `CHANGELOG.md`, `PRIVACY.md`), extension icons, keyboard-only visual element selection and screen-reader validation (`NFR-05` remains `PARTIAL`), `NFR-02` (500-item target) / `NFR-09` (5,000-record) benchmarks, and `NFR-07` version matrix checks.

## Next step

Prepare and review the next approved Slice 6 plan after Slice 6B.3 CI succeeds. Do not start the next slice until approved.
