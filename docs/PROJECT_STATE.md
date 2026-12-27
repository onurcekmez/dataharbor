# Project State

Last reviewed: 2026-12-27.

## Current phase

**Slice 3C.1 (Reusable Field Templates) closed.** Template creation, exact-origin/segment-boundary path matching, strict CSS persisted-selector grammar validation (including Unicode and CSS hex-escape tokenization), separate manual-vs-template extraction trust boundaries, atomic provenance validation, Dexie `v3` `templates` store, and optional export provenance are implemented and verified on top of `3996910`.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB upgraded non-destructively to `v3` (`templates` store added; entity/export schema versions remain separated: `STORAGE_SCHEMA_VERSION = 2`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 3C.1: `3996910` (CI run `52122607820` passed).

## Verified checks (2026-12-27)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (14 files, 99 tests), `npm run build` (`.output/chrome-mv3/`, 906.29 kB; `content-fields.js` 12.69 kB, `content-picker.js` 15.56 kB unlisted), and `npm run test:e2e` (7/7 headless Chromium, including `SAVE_TEMPLATE`, `EXTRACT_WITH_TEMPLATE`, `revision-mismatch`, `site-mismatch`, manual `missing-element-identity` rejection, and restart persistence) all passed.
- Native Chrome verification: **PASS** (Dexie `v2` → `v3` migration and legacy record preservation, visual field selection and template creation, template reuse across compatible pages, appending two records into the same dataset, source and template revision preservation, and panel reopen template persistence confirmed by maintainer).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Template management and selector repair (Slice 3C.2) — awaiting maintainer kickoff.
