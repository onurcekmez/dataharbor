# Development Log

Record dated, verified milestones. Include task scope, changes, checks and results, open issues, and links to approved decision records. Do not represent plans as completed work.

## 2026-12-26 — Phase 0: Design baseline

- Imported `AGENTS.md`, `CONTRIBUTING.md`, `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/UX_DESIGN.md`, `docs/ROADMAP.md`, `docs/PROJECT_STATE.md`, and `docs/DEVELOPMENT_LOG.md`.
- Archived exploratory research documents outside the public repository.
- Committed documentation baseline as `a702b01` (`docs: define product requirements and architecture`).

## 2026-12-26 — Slice 1: Foundation and permission spike (closed)

- Added WXT/MV3 scaffold (`wxt.config.ts`), Node `26.15.1` (`.nvmrc`, `engines`, `.github/workflows/ci.yml`), npm lockfile, ESLint, TypeScript `5.9.3` (for `typescript-eslint@8.77.0` peer compatibility), Vitest, and Playwright.
- Implemented minimal-permission MV3 runtime (`activeTab`, `scripting`, `sidePanel`, `storage`), background service worker (`entrypoints/background.ts`), unlisted on-demand Shadow DOM overlay (`src/browser/probeOverlay.ts`, `entrypoints/content-probe.ts`), React Side Panel (`entrypoints/sidepanel/`), Zod contracts (`src/core/contracts/messages.ts`), URL classifier (`src/browser/permissions.ts`), runtime EN/TR localization (`src/i18n/`), and base design tokens (`src/ui/tokens.css`).
- Separated temporal `pageUrl` (in-memory only) from `sanitizedUrl`, added `documentId`/`requestId`/`sessionGen` checks, node-owned overlay cleanup, `Refresh Context` pre-cleanup, live injection-time URL verification, post-mount re-check, and late-response cleanup.
- Fixed native Chrome `activeTab` grant issue (Chromium issue #336592430) by replacing `openPanelOnActionClick: true` with explicit `chrome.action.onClicked` calling `chrome.sidePanel.open({ windowId: tab.windowId })` and broadcasting validated `ACTION_INVOKED_ON_TAB`.
- Automated checks passed: `lint`, `typecheck`, `test` (4 files, 17 tests), `build` (478.17 kB), `test:e2e` (2/2).
- Native Chrome `159.0.8154.113` smoke test passed **9 PASS, 1 PARTIAL, 0 critical issues**; restricted `chrome://` pages block injection safely with a generic permission message (tracked as a non-blocking UX follow-up).
- Remaining build-time advisory: `npm audit` reports 5 high-severity advisories in `domutils <=4.0.2` via `wxt -> linkedom -> htmlparser2` (no fix available; not bundled into `.output/chrome-mv3/`).
