# Project State

Last reviewed: 2026-12-28.

## Current phase

**Slice 4A (Repeated Item Detection and Scope Confirmation) closed.** Bounded deterministic repeated-item detection (`MAX_LIST_CANDIDATES = 100`, `MAX_LIST_SIBLINGS_SCANNED = 500`, `MAX_LIST_PROFILE_NODES = 64`, `MAX_LIST_PREVIEW_NODES = 64`), exact `TH`/`TD` + `colspan` table row classification, default-excluded `ambiguous` siblings, isolated Shadow DOM multi-box highlighting without host DOM mutation, exact ancestor-trail `Parent level ↑`/`Child level ↓`, live `REVALIDATE_LIST_SCOPE`, and confirmed-session bounded lease/navigation cleanup are implemented and verified on top of `701856d`.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB remains `v3` (`DB_SCHEMA_VERSION = 3`, `STORAGE_SCHEMA_VERSION = 2`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 3C.2: `8a1ff1c` (CI run `52126319283` passed).

## Verified checks (2026-12-28)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (16 files, 126 tests), `npm run build` (`.output/chrome-mv3/`, 993.92 kB; `content-list.js` 17.26 kB, `content-fields.js` 12.69 kB, `content-picker.js` 15.56 kB unlisted), and `npm run test:e2e` (9/9 headless Chromium, including real Chromium `DETECT_LIST_SCOPE`, `STEP_LIST_SCOPE`, `stale-candidates`, Shadow DOM overlay cleanup, confirmed-registry release, and zero host DOM mutation) all passed.
- Native Chrome verification: **PASS** (smoke tests covering list detection, table row classification, scope confirmation, mode switching, and cleanup passed; no forced service worker restart test was run in native Chrome).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Slice 4B planning (relative field extraction and row preview) — awaiting maintainer kickoff.
