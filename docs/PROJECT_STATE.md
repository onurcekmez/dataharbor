# Project State

Last reviewed: 2026-12-26.

## Current phase

**Slice 2A complete** — awaiting maintainer approval to plan and begin **Slice 2B (persistence and export)** per [ROADMAP.md](ROADMAP.md).

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, Playwright `1.66.1`.
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, or automatic `content_scripts`).
- Previous pushed commit: `15e03b1`.

## Verified checks (2026-12-26)

- Automated: `npm run lint`, `npm run typecheck`, `npm test` (6 files, 30 tests), `npm run build` (`.output/chrome-mv3/`), and `npm run test:e2e` (3/3 headless Chromium, including real-DOM visibility rules and theme toggle persistence across reload) all passed.
- Native Chrome smoke test (performed by maintainer/main agent): passed for **Page and Selected Text Capture**, hidden-content filtering and paragraph breaks, **Light/Dark theme toggle**, **theme persistence**, **edited preview preservation**, and **EN/TR language switching**.
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Maintainer approval to begin Slice 2B (local persistence and export). Do not implement Slice 2B features before approval.
