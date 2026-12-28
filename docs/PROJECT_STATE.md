# Project State

Last reviewed: 2026-12-28.

## Current phase

**Slice 3C.2 (Template Management and Selector Repair) closed.** Permission-independent `Templates` management (`updateTemplate`, `duplicateTemplate`, `deleteTemplate` with `expectedRevision` checks), separate edit drafts with unsaved-change discard guards across cancel/tab switch/revision conflict, draft-only visual selector repair with strict owner/late-response isolation, outdated/deleted preview save blocking (preserving immutable `pendingSave` retries), and full historical dataset/provenance preservation are implemented and verified on top of `8a1ff1c`.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor (`main`, MIT license).
- Runtime baseline: Node `26.15.1` (`.nvmrc`), npm `11.21.3`, WXT `0.21.5`, React `19.3.1`, TypeScript `5.9.3`, Zod `4.6.7`, `@mozilla/readability` `0.6.0` (Apache-2.0), `dexie` `4.4.7` (Apache-2.0), `i18next` `27.2.17` / `react-i18next` `18.0.5`, Vitest `5.1.2`, `fake-indexeddb` `6.2.9`, Playwright `1.66.1`.
- Zero new dependencies added; Dexie DB remains `v3` (`DB_SCHEMA_VERSION = 3`, `STORAGE_SCHEMA_VERSION = 2`, `TEXT_EXPORT_SCHEMA_VERSION = 1`, `FIELDS_EXPORT_SCHEMA_VERSION = 2`, `TEMPLATE_SCHEMA_VERSION = 1`).
- Manifest permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic `content_scripts`).
- Baseline before Slice 3C.2: `8a1ff1c` (CI run `52126319283` passed).

## Verified checks (2026-12-28)

- Automated checks: `npm run lint`, `npm run typecheck`, `npm test` (14 files, 106 tests), `npm run build` (`.output/chrome-mv3/`, 942.13 kB; `content-fields.js` 12.69 kB, `content-picker.js` 15.56 kB unlisted), and `npm run test:e2e` (8/8 headless Chromium, including `UPDATE_TEMPLATE`, `DUPLICATE_TEMPLATE`, `DELETE_TEMPLATE` with inline confirmation, restart persistence, and preserved dataset provenance) all passed.
- Native Chrome verification: **PASS** (dirty draft discard picker overlay cleanup, revision conflict/Refresh/`Keep editing`/`Discard changes` across two extension views, and existing template/dataset record preservation independently verified by maintainer).
- `npm audit`: 5 high-severity build-time advisories remain in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).

## Key documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, semantic light/dark themes, surfaces, and side-panel flow.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — dated milestone history.

## Next step

Slice 4 planning (list extraction) — awaiting maintainer kickoff.
