# Project State

Last reviewed: 2026-12-30.

## Current phase

**Slice 5B (Safe CSV, AI-ready Markdown, and Export Preview) closed.** Implements RFC 4180 safe CSV export (`src/core/export/csv.ts`), AI-ready Markdown export (`src/core/export/aiMarkdown.ts`), shared `validateStructuredRecordValues` fail-closed validation (`src/core/contracts/storage.ts`) across both CSV and AI-ready Markdown without changing legacy JSON/Markdown contracts, single-artifact `buildExportArtifact` (`src/core/export/formatters.ts`), and `ExportPanel` (`src/ui/ExportPanel.tsx`) integrated into `DatasetsView.tsx` with collapsed-by-default preview, explicit `16,000`-char display-only truncation, scope-isolated verbatim AI instructions, explicit feedback clearing across context transitions, module-level clipboard concurrency locking across unmount/remount cycles, EN/TR localization, and `320–480 px` Light/Dark styling. Independent code review (199/199 unit tests and all 6 reported regressions) and native Chrome verification **passed**.

*Previous closed slice:* **Slice 5A (Dataset Deduplication & Duplicate Review — 5A.1 + 5A.2)** committed at `806298b` (CI run `52517680163` passed, native Chrome verification passed).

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
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 5B: `806298b` (Slice 5A, CI run `52517680163` passed).

## Verified checks (2026-12-30)

- Automated checks (Slice 5B closeout): `npm run lint`, `npm run typecheck`, `npm test` (20 files, 199 tests), `npm run build` (`.output/chrome-mv3/`, 1.33 MB; manifest permissions unchanged), and `npm run test:e2e` (12/12 headless Chromium, including real Chromium `ExportPanel` collapsed-by-default preview, CSV formula neutralization, Turkish Unicode, bare negative numbers, default no-BOM + optional Excel UTF-8 BOM downloads, AI-ready Markdown instructions + directly parseable fenced JSON download, 360 px overflow check, and zero external requests) all passed.
- Native Chrome verification: **Slice 5B PASS** (independent review passed all 199 unit tests and retested all 6 previously reported regressions; native Chrome confirmed corrected clipboard/download feedback, CSV BOM toggle, AI-ready Markdown verbatim instruction preservation, Turkish localization, dark mode, and downloaded CSV / AI Markdown artifact contents). **Slice 5A PASS** (committed at `806298b`).
- Native Chrome verification: **Slice 4D.2 PASS** (independent verification confirmed manual list extraction regression resolved: 20 candidates, 20 confirmed records, 20 extracted rows, 0 missing values, 0 errors; prior native checks passed list template duplication, visual container/field repair, outside-sample rejection and save blocking, revalidation, rev 2 persistence, dirty draft discard and overlay cleanup, template extraction of 20 rows / 40/40 cells with 0 errors, and preservation of 40 historical records and revision provenance). **Slice 4D.1 PASS** (`books.toscrape.com`: Page 1 `20/20`, Page 2 fresh panel `20/20`, `80/80` cells, 0 missing/errors, 40 appended records).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Plan and obtain approval for Slice 5C (P0 audit and beta readiness). Do not start Slice 5C until approved.
