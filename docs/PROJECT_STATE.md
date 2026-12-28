# Project State

Last reviewed: 2026-12-28.

## Current phase

**Slice 4C (List Batch Persistence and Export Compatibility) closed.** On top of Slice 4B (`a899d12`), List mode supports atomic batch persistence (1 dataset, 1 run, N rows preserving original `rowIndex`) without changing Dexie `v3` indexes, separated entity/export versions (`LIST_ENTITY_SCHEMA_VERSION = 1`, `LIST_EXPORT_SCHEMA_VERSION = 1`), strict `.strict()` ephemeral-field rejection, `invalid-number`-only row preservation, batch and derived row `operationId` collision checks, consistent idempotent retry verification, same-timestamp batch grouping in `listRecordsByDataset`, reviewed preview and `pendingSave` preservation across `lease-expired`/navigation/refresh, dataset-ID-bound duplicate-save locking across target switches (`savedDatasetIds`), strict `validateSaveListBatchSuccessResponse` checks, `DatasetsView` List support, and `List v1` JSON/Markdown exports while preserving `Text v1` and `Fields v2` unchanged.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB remains `v3` (`DB_SCHEMA_VERSION = 3`, `STORAGE_SCHEMA_VERSION = 2`, `LIST_ENTITY_SCHEMA_VERSION = 1`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `LIST_EXPORT_SCHEMA_VERSION = 1`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 3C.2: `8a1ff1c` (CI run `52126319283` passed).

## Verified checks (2026-12-28)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (17 files, 144 tests), `npm run build` (`.output/chrome-mv3/`, 1.08 MB; `content-list.js` 42.30 kB, `content-fields.js` 12.76 kB, `content-picker.js` 15.56 kB unlisted), and `npm run test:e2e` (9/9 headless Chromium, including real Chromium `SAVE_LIST_BATCH`, panel reload, full Chromium restart persistence, `rowIndex` ordering, and `Datasets` UI rendering) all passed.
- Native Chrome verification: **PASS** (8 candidates, 7 confirmed rows, 2 fields, 0 errors; 7 rows saved, `Saved` button disabled, `A → New → A` target switching preserved duplicate-save lock, dataset stayed at 7 records, and Turkish save form verified).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Slice 4D planning (reusable list templates) — awaiting maintainer kickoff.
