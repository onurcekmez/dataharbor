# Project State

Last reviewed: 2026-12-27.

## Current phase

**Slice 2B complete** — awaiting maintainer approval to plan and begin **Slice 3 (Field extraction and templates)** per [ROADMAP.md](ROADMAP.md).

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Previous pushed commit: `ec60f0f`.

## Verified checks (2026-12-27)

- Automated: `npm run lint`, `npm run typecheck`, `npm test` (9 files, 47 tests), `npm run build` (`.output/chrome-mv3/`, 741.33 kB), and `npm run test:e2e` (4/4 headless Chromium, including real IndexedDB persistence across panel reload and full Chromium context restart) all passed.
- Native Chrome verification & independent regression tests (performed by maintainer/main agent): passed for capture, edit, save, dataset inspection, JSON/Markdown copy/download, panel reopen persistence, dataset response isolation, safe Markdown metadata, and save/capture retry lifecycle guards.
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Maintainer approval to start Slice 3 (Field extraction and templates). Do not implement Slice 3 features before approval.
