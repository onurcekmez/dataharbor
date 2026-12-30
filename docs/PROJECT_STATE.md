# Project State

Last reviewed: 2026-12-30.

## Current phase

**Slice 6A (Targeted core modularization — 6A.1 & 6A.2) closed** (approved after independent review on top of `77a3fa2`; all 32 original `background.ts` declarations and the complete `defineBackground` body preserved verbatim, following `6A.1`'s verbatim split of `src/storage/repository.ts`). Splits `entrypoints/background.ts` (3,274 → 1,052 lines) into 6 stateless, acyclic domain modules under `src/browser/handlers/` (`injection.ts`, `captureHandlers.ts`, `pickerHandlers.ts`, `fieldHandlers.ts`, `listHandlers.ts`, `listTemplateHandlers.ts`). All synchronous MV3 listener registrations, the `SIDE_PANEL` `documentIds` lease check, and all 4 mutable session variables (`activeSelectionSession`, `activeListScopeSession`, `selectionSequence`, `listScopeSequence`) remain owned solely inside `entrypoints/background.ts`. Behavior-preserving only: self-contained `executeScript` functions, permissions, storage schemas, `App.tsx`, existing tests, and dependencies are unchanged.

*Previous closed slices:* **Slice 6A.1** committed at `77a3fa2` (CI run `52739895679` passed, `1m33s`). **Slice 5C** committed at `c772c65` (CI run `52712152983` passed). **Slice 5B** committed at `301e4d3` (CI run `52698085918` passed). **Slice 5A** committed at `806298b` (CI run `52517680163` passed).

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

- Automated checks (Slice 6A.2 working tree on `77a3fa2`): `npm run lint`, `npm run typecheck`, `npm test` (20 files, 201 tests — zero test files modified), `npm run build` (`.output/chrome-mv3/`, 1.33 MB; `background.js` `340.28 kB` vs `340.29 kB` baseline `−0.01 kB` bundling variance; all other bundle files and hashes identical), and `npm run test:e2e` (13/13 headless Chromium, `18.1s`) all passed.
- Baseline before Slice 6A.2: `77a3fa2` (Slice 6A.1, CI run `52739895679` passed).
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

Maintainer approval of the Slice 6B.1 implementation plan (`TPL-05`, `TPL-06`: secure template JSON import/export). `FLD-06` (6B.2) and `LST-05` (6B.3) remain separate subsequent slices. All 14 P1 requirements, `NFR-02` (500-item target), `NFR-05` (full accessibility), XLSX evaluation (Slice 6G), and release docs remain in approved Slice 6 roadmap scope prior to AI integration.
