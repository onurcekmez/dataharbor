# Project State

Last reviewed: 2026-12-27.

## Current phase

**Slice 3B.2 (Structured Persistence and Export) closed.** Non-destructive Dexie `v1` → `v2` migration, discriminated `text`/`fields` datasets and records, strict storage-boundary validation, atomic saves, localized `DatasetsView`, and independent versioned JSON/Markdown exports are implemented and verified on top of `c03451f`.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; database upgraded non-destructively from Dexie schema `v1` to `v2`. Export schema versions are independent (`text`: `1`, `fields`: `2`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 3B.2: `c03451f` (CI run `52120153174` passed).

## Verified checks (2026-12-27)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (13 files, 91 tests), `npm run build` (`.output/chrome-mv3/`, 864.34 kB; `content-fields.js` 12.32 kB, `content-picker.js` 15.55 kB unlisted), and `npm run test:e2e` (7/7 headless Chromium, including full restart persistence for both `text` and `fields` datasets and deterministic side-panel mount wait before `START_SELECTION`) all passed.
- Native Chrome verification: **PASS** (real `v1` → `v2` migration, legacy text preservation, structured save, dataset viewer, Markdown copy, JSON download, and panel reopen persistence confirmed by maintainer).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Reusable templates (Slice 3C) — awaiting maintainer kickoff.
