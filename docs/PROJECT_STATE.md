# Project State

Last reviewed: 2026-12-29.

## Current phase

**Slice 4D.2 (List Template Management and Visual Selector Repair) closed.** Extends `Templates` management to `List` templates (`Edit`, `Duplicate`, `Delete` with optimistic `expectedRevision`, `list|` key isolation, immutable `origin`, stable field IDs, and historical dataset provenance preserved) without DB migration (`DB_SCHEMA_VERSION = 3`). Adds draft-only visual repair of list container rules (isolated `purpose: 'repair'` scopes reusing `elementPicker` and `listScopeOverlay`, with explicit confirmation and `BUILD_LIST_CONTAINER_RULE`) and individual relative field selectors (strictly inside a confirmed sample card with `positionalChecks` regeneration). After container repair, saving is blocked until every remaining relative field selector passes sample-card revalidation (`REVALIDATE_LIST_TEMPLATE_FIELDS`); failing fields show explicit warnings with visual reselection (preserving field ID) or explicit removal, column changes warn about dataset compatibility, and sample validation explicitly disclaims guaranteeing all rows. Manual list detection preserves `purpose: 'manual'`, and rejected field-repair IPC calls clear prior `ok` validations.

*Legacy compatibility note:* pre-release list templates created prior to the semantic `snake_case` class-filter fix (whose persisted `positionalChecks` omitted ordinary semantic classes) fail closed against updated live signatures and should be recreated once; storage schemas, exports, and valid existing templates remain compatible.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB remains `v3` (`DB_SCHEMA_VERSION = 3`, `STORAGE_SCHEMA_VERSION = 2`, `LIST_ENTITY_SCHEMA_VERSION = 1`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `LIST_EXPORT_SCHEMA_VERSION = 1`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 4D.2: `f8dfbb3` (Slice 4D.1, CI run `52468812275` passed).

## Verified checks (2026-12-29)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (18 files, 163 tests), `npm run build` (`.output/chrome-mv3/`, 1.22 MB; `content-list.js` 59.59 kB, `content-fields.js` 12.76 kB, `content-picker.js` 15.56 kB unlisted), and `npm run test:e2e` (9/9 headless Chromium, including real Chromium list template `Duplicate`, `UPDATE_LIST_TEMPLATE` rev 2, `DETECT_LIST_FOR_REPAIR`, sample-based `DETECT_LIST_SCOPE` (`purpose: 'repair'`) + `STEP_LIST_SCOPE` purpose preservation, extraction/revalidation cross-purpose rejections, overlay cleanup, inline `Delete` rev 2, and preserved rev 1 dataset provenance) all passed.
- Native Chrome verification: **Slice 4D.2 PASS** (independent verification confirmed manual list extraction regression resolved: 20 candidates, 20 confirmed records, 20 extracted rows, 0 missing values, 0 errors; prior native checks passed list template duplication, visual container/field repair, outside-sample rejection and save blocking, revalidation, rev 2 persistence, dirty draft discard and overlay cleanup, template extraction of 20 rows / 40/40 cells with 0 errors, and preservation of 40 historical records and revision provenance). **Slice 4D.1 PASS** (`books.toscrape.com`: Page 1 `20/20`, Page 2 fresh panel `20/20`, `80/80` cells, 0 missing/errors, 40 appended records).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Slice 5 planning and maintainer review (do not start implementation without explicit approval).
