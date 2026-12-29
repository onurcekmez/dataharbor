# Project State

Last reviewed: 2026-12-29.

## Current phase

**Slice 5A (Dataset Deduplication & Duplicate Review — 5A.1 + 5A.2) closed.** Implements pure identity helpers (`src/core/contracts/dedupe.ts`), non-destructive Dexie `v3 → v4` migration with sparse `[datasetId+dedupeKey]` indexing and immutable `operationReceipts`, payload-bound read-only `CHECK_SAVE_DUPLICATES`, strict receipt-first idempotency precedence, full `expectedMatches` and semantic response validation, and the shared `DedupeReviewPanel` across `Text`, `Fields`, and `List` save flows with `A → New → A` review invalidation, per-target immutable list identity keys, explicit `skip`/`update`/`keep` and `ambiguousAction` choices, disjoint result summaries, EN/TR localization, and `320–480 px` Light/Dark styling. Independent code review and native Chrome verification **passed**.

*Receipt, update, and counter semantics:* Every dedupe-aware save writes an immutable `OperationReceipt` (no duplicated captured payloads) and a new `Run` with disjoint terminal counters (`created + updated + skipped + kept === totalSubmitted`, `run.recordCount === created + kept === dataset.recordCount delta`) plus orthogonal `ambiguous` count (`0 <= ambiguous <= skipped + kept`). Retrying a dedupe-aware `operationId` resolves strictly from `operationReceipts` without inspecting mutable live record content. Updating a matched record preserves its immutable creation/operation/row metadata, updates current content/provenance/`template`, increments `recordRevision`, and sets `updatedAt`/`lastOperationId` without rewriting historical `Run` provenance.

*Known limitations:*
- Pre-release list templates created prior to the semantic `snake_case` class-filter fix (whose persisted `positionalChecks` omitted ordinary semantic classes) fail closed against updated live signatures and should be recreated once; storage schemas, exports, and valid existing templates remain compatible.
- Unconfigured historical datasets with unindexed legacy rows (`dedupeKey === undefined`) fall back to an `O(n)` canonical scan until updated/indexed; new and updated rows use the sparse `[datasetId+dedupeKey]` index.
- E2E test #11 uses a temporary manifest copy with `host_permissions` solely for localhost UI automation; the production manifest stays minimal and native Chrome toolbar-click `activeTab` verification passed.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB migrated non-destructively to `v4` (`DB_SCHEMA_VERSION = 4`, `STORAGE_SCHEMA_VERSION = 2`, `LIST_ENTITY_SCHEMA_VERSION = 1`, `OPERATION_RECEIPT_SCHEMA_VERSION = 1`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `LIST_EXPORT_SCHEMA_VERSION = 1`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 5A.1: `3af4dc1` (Slice 4D.2, CI run `52502059092` passed).

## Verified checks (2026-12-29)

- Automated checks (Slice 5A closeout): `npm run lint`, `npm run typecheck`, `npm test` (20 files, 183 tests), `npm run build` (`.output/chrome-mv3/`, 1.31 MB; `content-list.js` 59.59 kB, `content-fields.js` 12.76 kB, `content-picker.js` 15.56 kB unlisted), and `npm run test:e2e` (11/11 headless Chromium, including real Chromium Dexie `v3 (30) → v4 (40)` upgrade, payload-bound `CHECK_SAVE_DUPLICATES`, WebCrypto SHA-256 pre-hashing, all-skipped list batch, restart persistence, legacy retry after update, and full Chromium duplicate-review UI `Check duplicates` → potential match → explicit `Update` → `Updated 1`) all passed.
- Native Chrome verification: **Slice 5A PASS** (Text `Skip` and Fields `Update` flows passed; List detected 20 matching records, skipped 20, created 0 new, kept dataset count at 20; `A → New → A` invalidated completed duplicate reviews; configured list identity keys stayed isolated; EN/TR submitted-row wording verified; manifest permissions unchanged). Both previously failing independent Slice 5A.2 regression tests also passed.
- Native Chrome verification: **Slice 4D.2 PASS** (independent verification confirmed manual list extraction regression resolved: 20 candidates, 20 confirmed records, 20 extracted rows, 0 missing values, 0 errors; prior native checks passed list template duplication, visual container/field repair, outside-sample rejection and save blocking, revalidation, rev 2 persistence, dirty draft discard and overlay cleanup, template extraction of 20 rows / 40/40 cells with 0 errors, and preservation of 40 historical records and revision provenance). **Slice 4D.1 PASS** (`books.toscrape.com`: Page 1 `20/20`, Page 2 fresh panel `20/20`, `80/80` cells, 0 missing/errors, 40 appended records).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Plan and obtain approval for Slice 5B (safe CSV export, AI-ready Markdown export, and export preview — EXP-01, EXP-04). Do not start Slice 5B until approved.
