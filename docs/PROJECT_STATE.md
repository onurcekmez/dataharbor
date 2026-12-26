# Project State

Last reviewed: 2026-12-27.

## Current phase

**Slice 3A (Visual Picker and Selector Engine) closed.** Visual element picking, CSS selector generation, selector validation, and lease-based overlay cleanup are implemented and verified on top of `b928f06`.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added in Slice 3A; database schema unchanged (`schemaVersion: 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 3A: `b928f06`.

## Verified checks (2026-12-27)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (12 files, 65 tests), `npm run build` (`.output/chrome-mv3/`, 786.44 kB; `content-picker.js` 15.43 kB unlisted), and `npm run test:e2e` (6/6 headless Chromium, including real `background.js` `START_SELECTION` / `CANCEL_SELECTION` serialization, bounded lease self-cleanup, and picker geometry/Escape cleanup) all passed.
- Native Chrome verification: **PASS** — native Side Panel access, visual picker mount, staying active after a 34-second idle wait, overlay cleanup on panel close, and minimal manifest permissions preserved.
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Field Extraction (Slice 3B) — awaiting maintainer kickoff.
