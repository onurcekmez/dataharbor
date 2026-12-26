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

## 2026-12-26 — Slice 2A: Text Capture and Preview

- Added `@mozilla/readability` `0.6.0` (Apache-2.0) after verifying license and engine compatibility (`node >=14`).
- Implemented site-agnostic extraction engine (`src/core/extraction/textCapture.ts`) using visibility/sensitive-field pruning on detached clones (never mutating the live DOM), Readability with `main`/body fallback, selected-text extraction with explicit `empty-selection` error, paragraph/whitespace normalization, and `100,000`-character hard limit (`too-large`).
- Added Zod `CAPTURE_TEXT` contracts (`src/core/contracts/messages.ts`), unlisted on-demand `entrypoints/content-capture.ts`, and `runTextCaptureOnTab` in `entrypoints/background.ts` with `tab.active`, `documentId`, live URL, and post-capture stale checks.
- Replaced debug probe Side Panel UI with Quick Capture (`entrypoints/sidepanel/App.tsx`, `styles.css`, EN/TR `src/i18n/`): page/selection capture, editable preview preserving original text with `Edited` badge + `Reset to original`, explicit loading/error/stale states, and no non-working Save/Fields/List controls.
- Verified `lint`, `typecheck`, `test` (5 files, 24 tests), `build` (610.41 kB; unchanged minimal manifest permissions), and `test:e2e` (2/2).
- Hardened Slice 2A extraction: moved Selected Text Capture visibility checks onto the live DOM (`TreeWalker` + `range.intersectsNode`), excluded `visibility: collapse`, `content-visibility: hidden`, and non-summary descendants of closed `<details>`, preserved partial-node range boundaries, and serialized Readability `article.content` structurally for clear paragraph, heading, list, and table breaks.
- Added semantic light/dark theme tokens (`src/ui/tokens.css`, `src/ui/theme.ts`), OS preference default, `chrome.storage.local` persistence, compact sun/moon toggle, icon-only header language selector (EN/TR accessible labels kept), and raised interactive border contrast tokens (`--dh-border-strong`).
- Strengthened theme E2E test to verify theme change and persistence across panel reload.
- Native Chrome smoke verification passed: Page and Selected Text Capture, hidden-content filtering and paragraph breaks, Light/Dark theme toggle, theme persistence, edited preview preservation, and EN/TR language switching.
