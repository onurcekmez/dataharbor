# DataHarbor Architecture

Status: active P0 beta baseline, updated 2026-12-30. Product scope, requirement priorities, and acceptance criteria: [PRD.md](PRD.md). Current verified milestone state: [PROJECT_STATE.md](PROJECT_STATE.md).

## Decisions

| Area | Decision and rationale |
|---|---|
| Platform/build | Chrome desktop, Manifest V3; WXT for entrypoints and packaging. Firefox/Edge are not release requirements. Validate supported toolchain versions and commit the lockfile in the foundation slice. |
| UI | React + TypeScript for extension pages. Shared design tokens and scoped CSS; lightweight native DOM/TypeScript picker in an isolated Shadow DOM. No second UI framework or full component suite initially. |
| Localization | i18next + react-i18next for runtime English/Turkish; explicit language preference. Use Chrome _locales for manifest strings. Select compatible versions during setup rather than assuming research-report version numbers. |
| Storage | Dexie/IndexedDB (`DB_SCHEMA_VERSION = 4`, non-destructive `v1`→`v4` upgrades) in the extension origin for user data (`datasets`, `runs`, `records`, `templates`, immutable `operationReceipts`); `chrome.storage.local` for settings (locale, theme); `chrome.storage.session` for transient picker/list-scope ownership. No cloud/sync, backend, accounts, telemetry, or `unlimitedStorage`. |
| Validation | Zod for external input/message schemas and persisted/imported data boundaries; TypeScript is not runtime validation. Reuse schemas rather than validating every internal function twice. |
| Extraction | Deterministic DOM engine, visible-content rules and a small Readability adapter/fallback. Evaluate selector libraries against fixtures before adding one; no hidden APIs, AI inference, or general crawler in v0.1. |
| Export | Safe RFC 4180 CSV (optional Excel UTF-8 BOM), versioned JSON (`text v1`, `fields v2`, `list v1`), Markdown, and AI-ready Markdown locally via a single immutable `ExportArtifact` and module-level clipboard coordinator. XLSX evaluation deferred to P1. |
| Testing | Vitest + jsdom for deterministic DOM and pure logic; Playwright with a separate temporary Chromium profile for extension integration. Real browser checks for visibility, geometry and permissions. |

Use npm and a compatible active Node LTS verified against official dependency requirements during setup. Prefer a single package and WXT conventions; avoid a monorepo, elaborate DI framework, or duplicate state library until a concrete need arises.

## Boundaries and dependencies

```
Side panel / full-page extension UI (React)
    -> validated extension messages -> Background service worker
                                        -> permission / tab / run coordination
                                        -> persistence (Dexie, settings store)
                                        -> on-demand isolated content script
                                           -> picker + extraction engine
                                           -> current page DOM (untrusted)
    <- validated preview / progress / errors
    -> local export of selected saved data
```

- **UI:** Owns draft selection, preview, navigation and localized display. No direct DOM extraction, website networking or permission bypass.
- **Background:** Owns privileged browser actions, message routing, save transactions and durable run state. Register listeners synchronously; never rely on globals for durable work.
- **Content script:** On-demand only. Owns temporary selection overlay, DOM interpretation and page-specific validation. No persistent dataset access, remote fetch, arbitrary script execution or page-world privileged bridge.
- **Core:** Site-agnostic extraction, selector rules, normalization, data contracts, provenance, deduplication and export logic with small browser/storage adapters. Keep DOM-specific code testable without Chrome APIs.
- **Storage:** Extension-origin repository functions, schema migrations and transaction boundaries. Restrict extension settings storage access to trusted extension contexts where supported. Do not store datasets in the host page's IndexedDB.

Suggested directories (adjust to WXT conventions without unnecessary layers): `entrypoints/`, `src/core/` (extraction, contracts, export), `src/browser/`, `src/storage/`, `src/ui/`, `src/i18n/`, `tests/`. Introduce files as required by implemented behavior.

## Permissions, context and execution

- P0 operates on the current, explicitly invoked tab and top-level HTML document with `activeTab`, `scripting`, `sidePanel`, and `storage`, targeting `minimum_chrome_version: "116"` (`sidePanel.open`, `runtime.getContexts`). Tested compatibility: Chrome `159.0.8154.113` and Playwright Chromium. No broad required host permissions or `tabs` permission by default.
- Opening the panel is not assumed to grant access to every subsequently active tab. Verify the real Chrome gesture and access flow in the first spike; if access is absent, explain how to re-invoke the action. Request optional, origin-specific access only when necessary and explicitly initiated (P1 selected tabs).
- Bind every selection/preview/response to tab ID, frame ID, document ID where available, exact in-memory page location, request ID and session generation. Invalidate on tab/navigation/DOM context mismatch; reject stale responses. Keep transient raw URLs out of durable logs.
- Validate message type, schema, sender/target, and required scope before any side effect. Treat all captured data as untrusted. Render plain text; validate http/https links.
- Preview is a transient snapshot. A separate explicit Save commits the reviewed values, not a silent fresh scrape. If context changes before saving, mark the snapshot stale and require user review/reconfirmation. Cancellation removes the picker and stops pending work.
- P0 saves a reviewed batch atomically; retries use operation/record identity to avoid duplicates. P1 persists per-target checkpoints and completed records. A restarted worker does not blindly resume or replay a run; show an interrupted or partial status and require explicit retry/resume.
- Only user-accessible visible content is in scope. Respect access restrictions, refuse credentials/form values and hidden content, and initially report unsupported frames/shadow roots/non-HTML contexts. Explicitly test this boundary.
- No app-origin external data transmission. Enforce local dependency bundling, extension CSP, safe rendering, bounded imports and user-initiated exports.

## Logical data contracts

| Entity | Important fields |
|---|---|
| Template | ID, schema version, revision, name, mode, compatible site rule, container rule (list only), stable field IDs, selector/extraction rules, timestamps |
| Dataset | ID, schema version, name, column schema snapshot, timestamps |
| Record | ID, dataset ID, run ID, stable field-ID → typed value/null, raw value when edited/invalid, warnings, dedupe key, source metadata |
| Run | ID, dataset/template revision, status, target counts/outcomes, timestamps; checkpoints introduced for multi-target P1 |
| Settings | locale, preferences, export options; separate small settings record |

Template revisions do not rewrite historical records. Save a batch and its run metadata in one transaction. Use explicit schema compatibility before append. Design dedupe around record identity, not text equality: for detail pages use safe page identity plus template; for lists let the user choose an identifying field when available. If identity is ambiguous, warn rather than merge distinct records. Sanitize provenance by removing credentials, query and fragment by default; allow only individually approved non-sensitive identifier keys if needed. Do not treat a denylist as a guarantee against sensitive URLs. Avoid persisting user input or secrets in a selector/template; show sanitized provenance in preview.

## Extraction policy

- **Text:** Readability only for suitable article-like content, using a detached/sanitized representation with no host mutation. Do not assume Readability guarantees visibility; verify against hidden/credential fixture cases. Fallback to visible main region or user selection; preserve paragraphs.
- **Fields:** Pick one visible element, name a field, choose text/link/image URL and optional type. Generate declarative selectors from stable attributes, then check match count and value. Require a single intended match for scalar fields. Missing is null with warning; ambiguous is a reviewable error, never silently first-match.
- **List:** User selects a sample container, approves bounded same-level candidates based on structure, defines relative fields and can exclude outliers. Iterate each container independently. Missing fields never shift neighboring rows. Manual container correction is the fallback; there is no promise of accurate automatic detection on every page.
- **Normalize:** Preserve source text. Parse numbers conservatively with explicit locale/type rules; preserve raw ambiguous input. Never infer missing values. Validate bounds on record count, text size and selector size; expose limit errors.
- **Export:** CSV escaping plus conservative spreadsheet-text neutralization with disclosure of limitations, JSON versioned and faithful, AI Markdown clearly separates user instructions and untrusted records. Do not claim perfect downstream formula/prompt-injection safety. Test Turkish Unicode, newlines, delimiters, malicious strings and empty values.

## Risk gates before expanding implementation

1. Prove the real side-panel/activeTab gesture and stale-tab rejection; browser UI interactions may need a headed smoke test in addition to tests opening the extension document directly.
2. Prove extension build/load and Playwright harness in an isolated profile. No tests against personal browser profiles or restricted live services.
3. Validate selector/relative-card candidates using at least three varied synthetic fixtures before selecting a library. Delay open Shadow DOM and frames until explicitly scoped.
4. Verify transaction/restart and safe-export behavior before expanding capacity; benchmark the PRD targets rather than promise them.

Key reference material: [WXT entrypoints](https://wxt.dev/guide/essentials/entrypoints.html), [Chrome activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab), [Chrome worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle), [Chrome storage](https://developer.chrome.com/docs/extensions/reference/api/storage), [Playwright extensions](https://playwright.dev/docs/chrome-extensions), [OWASP CSV injection](https://owasp.org/www-community/attacks/CSV_Injection). Decisions not listed here remain open.
