# Project State

Last reviewed: 2026-12-29.

## Current phase

**Slice 4D.1 (Reusable List Templates — Creation, Application, and Persistence) closed.** On top of Slice 4C (`c4646e0`), List mode supports saving reusable list templates with durable container rules (including bounded `parentGuard` checks for fragile structural selectors) and canonical persisted structural profiles, applying matching templates strictly on explicit user interaction (including from fresh side panel sessions with zero manual fields), binding detected scopes to `templateId`/`templateRevision`/document context and live `containerRef` + `parentGuard`, preserving optional `template` provenance across batch persistence and `List v1` exports without breaking Slice 4C payload hashes, preserving ordinary semantic `snake_case`/word classes and tolerating unrelated sibling presentation-class variations without weakening structural drift guards, and isolating `Fields` vs `List` templates without adding a DB migration (`DB_SCHEMA_VERSION = 3`). Management actions (`Edit`/`Duplicate`/`Delete`) remain hidden on `List` templates until Slice 4D.2.

*Legacy compatibility note:* pre-release list templates created prior to the semantic `snake_case` class-filter fix (whose persisted `positionalChecks` omitted ordinary semantic classes) fail closed against updated live signatures and should be recreated once; storage schemas, exports, and valid existing templates remain compatible.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB remains `v3` (`DB_SCHEMA_VERSION = 3`, `STORAGE_SCHEMA_VERSION = 2`, `LIST_ENTITY_SCHEMA_VERSION = 1`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `LIST_EXPORT_SCHEMA_VERSION = 1`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 3C.2: `8a1ff1c` (CI run `52126319283` passed).

## Verified checks (2026-12-29)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (18 files, 156 tests), `npm run build` (`.output/chrome-mv3/`, 1.16 MB; `content-list.js` 56.81 kB, `content-fields.js` 12.76 kB, `content-picker.js` 15.56 kB unlisted), and `npm run test:e2e` (9/9 headless Chromium, including real Chromium `BUILD_LIST_CONTAINER_RULE`, `SAVE_LIST_TEMPLATE`, `DETECT_LIST_WITH_TEMPLATE`, manual-on-template rejection, `EXTRACT_LIST_WITH_TEMPLATE`, `SAVE_LIST_BATCH` provenance append, panel reload, and full Chromium restart persistence) all passed.
- Native Chrome verification (`books.toscrape.com`): **PASS** (Page 1: 20/20 records extracted; Page 2: 20/20 records extracted using the saved template in a fresh side panel session; 80/80 cells extracted, 0 missing values, 0 errors; template persistence, dataset append to 40 records, template revision, and source provenance verified).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Slice 4D.2 planning (list template management and visual selector repair) — awaiting maintainer kickoff.
