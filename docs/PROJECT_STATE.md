# Project State

Last reviewed: 2026-12-27.

## Current phase

**Slice 3B.1 (Structured Field Editor and Extraction) closed.** Multi-field editing, typed extraction previews, strict EN/TR number/URL validation, element identity checks with explicit ephemeral reference release, and size limits are implemented and verified on top of `112bf75`.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added in Slice 3A/3B.1; database schema unchanged (`schemaVersion: 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 3B.1: `112bf75` (CI run `52026359300` passed).

## Verified checks (2026-12-27)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (13 files, 84 tests), `npm run build` (`.output/chrome-mv3/`, 829.61 kB; `content-fields.js` 12.32 kB, `content-picker.js` 15.55 kB unlisted), and `npm run test:e2e` (7/7 headless Chromium, including real `background.js` `EXTRACT_FIELDS`, `RELEASE_SELECTION_REF`, `target-replaced` identity checks, EN/TR numbers, hidden filtering, ambiguous rejection, and stale URL checks) all passed.
- Native Chrome verification: **PASS** (Slice 3A picker lifecycle and Slice 3B.1 field editor/extraction checks verified by maintainer).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Structured persistence and export (Slice 3B.2) — awaiting maintainer kickoff.
