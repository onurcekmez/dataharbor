# Project State

Last reviewed: 2026-12-30.

## Current phase

**Slice 5C (P0 Audit and Beta Readiness) closed** (approved for closeout on top of `301e4d3`). Adds compact EN/TR no-account onboarding and local `activeTab` permission summary (`UI-01`), clarifies restricted internal Chrome pages inside `context.permissionHint` (`SEC-01`), discloses mouse-only visual picking in `Fields`/`List` (while keeping `NFR-05` **PARTIAL** until keyboard-only visual element selection and screen-reader validation are completed before general release), removes obsolete Slice 1 probe code (`entrypoints/content-probe.ts`, `src/browser/probeOverlay.ts`, `START_PROBE`/`CANCEL_PROBE`/`PROBE_CANCELLED_BY_USER` IPC and handlers, replaced `tests/unit/overlay.test.ts` with focused `tests/unit/overlayLifecycle.test.ts`), sets `minimum_chrome_version: "116"` in `wxt.config.ts` (API compatibility: `sidePanel.open` / `runtime.getContexts`; tested compatibility: Chrome `159.0.8154.113` and Playwright Chromium), adds side-panel `Escape` cancellation for active/pending picker sessions (`Fields`, `List`, and shared `template-repair` owners, preserving drafts and confirmed `listScope`), strengthens keyboard accessibility E2E test #13 (EN/TR keyboard language switching, `Tab`/`Shift+Tab`/`Enter`/`Space`/`Escape`, `:focus-visible`, `aria-expanded`) and exact manifest permission assertion in E2E #1, and synchronizes `ARCHITECTURE.md`/`UX_DESIGN.md` headers. Slice 6 has not started.

*Previous closed slice:* **Slice 5B (Safe CSV, AI-ready Markdown, and Export Preview)** committed at `301e4d3` (CI run `52698085918` passed, native Chrome verification passed). **Slice 5A** committed at `806298b` (CI run `52517680163` passed).

*Receipt, update, and counter semantics:* Every dedupe-aware save writes an immutable `OperationReceipt` (no duplicated captured payloads) and a new `Run` with disjoint terminal counters (`created + updated + skipped + kept === totalSubmitted`, `run.recordCount === created + kept === dataset.recordCount delta`) plus orthogonal `ambiguous` count (`0 <= ambiguous <= skipped + kept`). Retrying a dedupe-aware `operationId` resolves strictly from `operationReceipts` without inspecting mutable live record content. Updating a matched record preserves its immutable creation/operation/row metadata, updates current content/provenance/`template`, increments `recordRevision`, and sets `updatedAt`/`lastOperationId` without rewriting historical `Run` provenance.

*Known limitations:*
- CSV leading-apostrophe neutralization is a conservative OWASP-aligned mitigation and is not universally safe across every spreadsheet application, locale-dependent delimiter/decimal import (e.g., semicolon-containing strings in European/Turkish locales), or save/reopen cycle; stored data is never modified.
- Underlying browser/OS `navigator.clipboard.writeText` calls cannot be cancelled once dispatched; the clipboard coordinator blocks overlapping writes and suppresses stale UI feedback until the in-flight write settles.
- AI-ready Markdown structural separation does not guarantee immunity against downstream prompt injection.
- Pre-release list templates created prior to the semantic `snake_case` class-filter fix (whose persisted `positionalChecks` omitted ordinary semantic classes) fail closed against updated live signatures and should be recreated once; storage schemas, exports, and valid existing templates remain compatible.
- Unconfigured historical datasets with unindexed legacy rows (`dedupeKey === undefined`) fall back to an `O(n)` canonical scan until updated/indexed; new and updated rows use the sparse `[datasetId+dedupeKey]` index.
- E2E test #11 uses a temporary manifest copy with `host_permissions` solely for localhost UI automation; the production manifest stays minimal and native Chrome toolbar-click `activeTab` verification passed.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB migrated non-destructively to `v4` (`DB_SCHEMA_VERSION = 4`, `STORAGE_SCHEMA_VERSION = 2`, `LIST_ENTITY_SCHEMA_VERSION = 1`, `OPERATION_RECEIPT_SCHEMA_VERSION = 1`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `LIST_EXPORT_SCHEMA_VERSION = 1`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest: `minimum_chrome_version: "116"`, permissions `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`; `content-probe.js` removed).
- Baseline before Slice 5C: `301e4d3` (Slice 5B, CI run `52698085918` passed).

## Verified checks (2026-12-30)

- Automated checks (Slice 5C final): `npm run lint`, `npm run typecheck`, `npm test` (20 files, 201 tests — including 3 side-panel `Escape` regression tests for `Fields`, `List`, and `template-repair`, and 2 `overlayLifecycle.ts` tests), `npm run build` (`.output/chrome-mv3/`, 1.33 MB; `content-probe.js` removed, `background.js` `340.29 kB`), and `npm run test:e2e` (13/13 headless Chromium, including exact 4-permission manifest check, `minimum_chrome_version: "116"`, EN/TR keyboard language switching, `Tab`/`Shift+Tab`/`Enter`/`Space`/`Escape`, `:focus-visible`, onboarding/permission note, and mouse-only picker disclosure) all passed.
- Native Chrome verification: **Slice 5C approved for closeout** (native Chrome confirmed EN/TR onboarding, permission boundaries, keyboard theme/language changes, Templates/Datasets navigation, and export preview controls; side-panel `Escape` fix passed automated regression checks across all picker owners and was approved by the maintainer for closeout). **Slice 5B PASS** (`301e4d3`, 199/199 unit tests and 6 regressions verified). **Slice 5A PASS** (`806298b`).
- Native Chrome verification: **Slice 4D.2 PASS** (independent verification confirmed manual list extraction regression resolved: 20 candidates, 20 confirmed records, 20 extracted rows, 0 missing values, 0 errors; prior native checks passed list template duplication, visual container/field repair, outside-sample rejection and save blocking, revalidation, rev 2 persistence, dirty draft discard and overlay cleanup, template extraction of 20 rows / 40/40 cells with 0 errors, and preservation of 40 historical records and revision provenance). **Slice 4D.1 PASS** (`books.toscrape.com`: Page 1 `20/20`, Page 2 fresh panel `20/20`, `80/80` cells, 0 missing/errors, 40 appended records).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

- Deferred to Slice 6 (general release / P1): `UI-04`, `FLD-06`, `LST-05`, `TPL-05`, `TPL-06`, `DAT-04`, `DAT-05` mapping UI, `DAT-06`, `DAT-07`, `DAT-09`, `EXP-05`, `EXP-06`, `SEC-06`, `SEC-07` (`SECURITY.md`, `CHANGELOG.md`, `PRIVACY.md`), extension icons, keyboard-only visual element selection and screen-reader validation (`NFR-05` remains `PARTIAL`), `NFR-02`/`NFR-09` benchmarks, and major monolith refactoring.

## Next step

Slice 6 (P1 enhancements, keyboard-only visual selection and screen-reader validation for `NFR-05`, `SECURITY.md`/`CHANGELOG.md`/`PRIVACY.md`, extension icons, `NFR-02`/`NFR-09` benchmarks, and targeted refactoring) when approved by the maintainer.
