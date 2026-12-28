# Project State

Last reviewed: 2026-12-28.

## Current phase

**Slice 4B (Relative Field Extraction and Row Preview) closed.** On top of Slice 4A (`0773a72`), List mode supports an independent relative field editor (`MAX_FIELDS = 25`, stable UUIDs, unique normalized names, EN/TR number locales, `'list-field'` picker owner releasing ephemeral `Fields` refs immediately), strict `:scope `-isolated sample-card-relative selector generation (`:self` root support, no `#id` anchors, `isValidPersistedSelector` checks, root-anchored `parentChildIndices` structural guards for `:nth-of-type(` and bare-tag fallbacks), content-verified confirmed-scope row extraction reusing `extractSingleElementField`, preview-integrity validation (`hasDuplicateIds`, `validateListRowsPreviewSnapshot`), separated per-field (`10,000`) vs total (`100,000`) limits, and a responsive plain-text row preview table.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB remains `v3` (`DB_SCHEMA_VERSION = 3`, `STORAGE_SCHEMA_VERSION = 2`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 3C.2: `8a1ff1c` (CI run `52126319283` passed).

## Verified checks (2026-12-28)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (17 files, 138 tests), `npm run build` (`.output/chrome-mv3/`, 1.06 MB; `content-list.js` 42.30 kB, `content-fields.js` 12.76 kB, `content-picker.js` 15.56 kB unlisted), and `npm run test:e2e` (9/9 headless Chromium, including real Chromium `RESOLVE_LIST_FIELD` outside-card rejection, `positionalChecks` forwarding, and `EXTRACT_LIST_ROWS` across confirmed cards) all passed.
- Native Chrome verification: **PASS** (independent selector regression checks and live Chrome test passed: 8 candidates, 7 confirmed rows, 2 fields, 7 extracted rows, 0 missing values, 0 errors).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Slice 4C planning (list batch persistence and export compatibility) — awaiting maintainer kickoff.
