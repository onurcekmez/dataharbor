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

## 2026-12-26 — Slice 2B: Local persistence and export

- Added `dexie@4.4.7` (runtime) and `fake-indexeddb@6.2.9` (dev); no manifest permission expansion.
- Added versioned IndexedDB schema (`src/storage/db.ts`, `src/core/contracts/storage.ts`) for `datasets`, `runs`, and `records` with atomic `rw` transactions, trim + NFC normalized unique dataset names, idempotent `operationId` with payload-hash conflict detection, and storage-boundary URL sanitization (never persisting `originalText`, raw `pageUrl`, query/fragment, or context tokens).
- Added JSON and Markdown export formatters (`src/core/export/formatters.ts`) omitting internal metadata (`operationId`, `payloadHash`, `runId`) and using dynamic Markdown fencing for untrusted text.
- Fixed circular import between `messages.ts` and `storage.ts` caught by Chromium E2E, and tightened `background.ts` sender validation to verify `chrome.runtime.getURL('')` origin so extension tabs and side panels work while content scripts remain blocked.
- Added `Extract` / `Datasets` tabs preserving unsaved previews across switches, explicit stale-save confirmation, immutable retry identity, and permission-independent Datasets inspection/export UI (`src/ui/DatasetsView.tsx`).
- Verified `lint`, `typecheck`, `test` (8 files, 40 tests), `build` (739.67 kB), and `test:e2e` (4/4).
- Hardened Slice 2B after independent review: isolated `DatasetsView` `LIST_RECORDS` responses by request ID and `datasetId` (plus formatter-level mismatch guards and disabled export during loading/error), locked editing/target inputs while a save is in flight or unresolved so ambiguous retries strictly reuse the original `operationId` (and validate response `operationId`), escaped raw HTML/Markdown syntax and validated timestamps in Markdown metadata export, fixed singular/plural record wording, and showed a clear `Saved` button state.
- Closed remaining save-lifecycle edge cases: allowed retrying an already-approved immutable `pendingSave` after a tab switch marks the preview stale, and added mutual locking between in-flight/pending save and new capture actions.
- Final verification passed: `lint`, `typecheck`, `test` (9 files, 47 tests), `build` (741.33 kB), `test:e2e` (4/4), plus maintainer native Chrome smoke and independent regression verification.

## 2026-12-27 — Slice 3A: Visual picker and selector engine (closed)

- Extracted shared live-DOM visibility and sensitive-element helpers into `src/core/extraction/visibility.ts` (reused by `textCapture.ts` and the picker).
- Added zero-dependency deterministic selector engine (`src/core/extraction/selectorEngine.ts`) with `root`-scoped container-relative support, CSS escaping, dynamic-class and suspicious-value filtering, live `querySelectorAll` uniqueness checks (no silent first-match), fragile-selector warnings, and bounded previews that filter hidden/multiple descendant URLs and strip credentials/query/fragment (`http:`/`https:` only; kept Zod-free).
- Added shared overlay ownership/lifecycle helpers (`src/browser/overlayLifecycle.ts`), visual picker controller (`src/browser/elementPicker.ts`), unlisted on-demand `entrypoints/content-picker.ts`, Zod selection contracts (`src/core/contracts/selection.ts`), localized EN/TR picker banner strings, and `Text`/`Fields` mode UI (`src/ui/FieldPickerView.tsx`) preserving unsaved text previews and `pendingSave` state.
- Hardened lifecycle and validation: eliminated `undefined` args passed to `chrome.scripting.executeScript` (preventing serialization failures), mirrored active selection session (`{ token, panelDocumentId }`) to `chrome.storage.session`, guarded superseded starts and stale clears via `selectionSequence` and `clearSelectionIfMatching`, tracked original targets via ephemeral `WeakRef` (`selectionRefId`) bound to `sourceContext`, and added bounded `CHECK_SELECTION_LEASE` cleanup with a hard deadline (`180,000 ms`), `mountSequence` Promise isolation, fail-closed error handling, and `SIDE_PANEL` + `documentIds` filtering (avoiding unreliable `windowIds` on global Chrome side panels reporting `windowId: -1`).
- Added 3 synthetic fixtures (`job-detail.html`, `profile-page.html`, `product-detail.html`), unit tests (`selectorEngine.test.ts`, `elementPicker.test.ts`, `selectionContracts.test.ts`), and E2E tests covering picker geometry/Escape cleanup, real `background.js` `START_SELECTION`/`CANCEL_SELECTION`, bounded lease self-cleanup, and `documentIds` guard.
- Final verification passed: `lint`, `typecheck`, `test` (12 files, 65 tests), `build` (786.44 kB; `content-picker.js` 15.43 kB; minimal manifest permissions unchanged), and `test:e2e` (6/6).
- Native Chrome verification: **PASS** (Side Panel access, visual picker mount, active after 34-second idle wait, overlay cleanup on panel close, minimal manifest permissions preserved).

## 2026-12-27 — Slice 3B.1: Structured field editor and extraction (closed)

- Added Zod field contracts (`src/core/contracts/fields.ts`) and `EXTRACT_FIELDS` / `RELEASE_SELECTION_REF` message schemas (`src/core/contracts/messages.ts`) covering immutable field UUIDs, NFC-normalized unique names, extraction types (`visible-text`, `link-url`, `image-url`), data types (`text`, `number`, `url`), EN/TR number locales, and explicit bounds (`MAX_FIELDS = 25`, `MAX_FIELD_VALUE_CHARS = 10,000`, `MAX_TOTAL_EXTRACTED_CHARS = 100,000`).
- Implemented Zod-free extraction engine (`src/core/extraction/fieldExtraction.ts`) reusing live-DOM visibility and URL helpers: extracts full visible text without the 240-char preview cap, enforces unique scalar matching (no silent first-match), handles missing (`null` + warning), ambiguous, excluded targets, strict EN/TR number parsing rejecting unsafe integers/precision loss (`number-precision-loss`), explicit `http://`/`https://` parsing for `visible-text` -> `url` (while resolving relative `href`/`src`), omits `rawValue` for unsafe URL schemes, enforces size limits across all returned data including `rawValue` without truncation, and verifies ephemeral element identity (`selectionRefId` / `picker.resolveRef`) against `target-removed`/`target-hidden`/`target-replaced`.
- Added unlisted on-demand `entrypoints/content-fields.ts` and `runFieldExtractionOnTab` / `releaseSelectionRefOnTab` in `entrypoints/background.ts` with `tab.active`, `documentId`, live URL checks, serializable `executeScript` args (no `undefined`), and post-extraction stale validation.
- Upgraded `src/ui/FieldPickerView.tsx` and `entrypoints/sidepanel/App.tsx` to a multi-field editor (`Add`, `Rename`, `Reorder`, `Remove`, `Pick`/`Reselect`, `Validate`, explicit `Extract preview`) with field-ID-scoped late-response isolation, distinct `page-changed` vs `fields-changed` staleness messages, blocking extraction when any field is unselected or stale, explicit `RELEASE_SELECTION_REF` cleanup strictly after successful reselection or field removal (never on cancelled reselection), EN/TR translations, responsive 320–480 px layout, and no fake save/template controls. Field definitions and previews remain strictly in memory.
- Verified `lint`, `typecheck`, `test` (13 files, 84 tests, including 25 active fields + 10 reselections + cancelled reselect), `build` (829.61 kB; `content-fields.js` 12.32 kB, `content-picker.js` 15.55 kB; minimal manifest permissions unchanged), and `test:e2e` (7/7, including real Chromium `target-replaced` and `RELEASE_SELECTION_REF`).
- Native Chrome verification: **PASS** (maintainer confirmed context, field editor, and extraction behavior).
