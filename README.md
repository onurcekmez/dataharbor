# DataHarbor

A free, open-source (MIT), local-first, visual no-code browser extension for extracting structured web data from user-authorized pages.

> **Status:** Early development. Readable page text capture, selected text capture, editable preview, visual element picking with CSS selector generation/validation, structured field extraction with typed previews, repeated item detection with list scope confirmation, relative list field extraction with row previews, reusable field and list extraction templates (create, discover, run, edit, duplicate, delete, visual selector repair, and record provenance), local dataset persistence for text, structured, and list batch records, dataset deduplication with duplicate review, safe CSV/JSON/Markdown/AI-ready Markdown exports with unified preview, and persistent light/dark themes are implemented. Template JSON import/export, dataset editing, and XLSX export are not yet implemented. See [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md) and [docs/ROADMAP.md](docs/ROADMAP.md).

## Current capabilities

- Desktop Chrome **Manifest V3** extension (`minimum_chrome_version: "116"`) built with **WXT**, **React**, and **TypeScript** *(API baseline: Chrome 116+ for `sidePanel.open` / `runtime.getContexts`; tested on Chrome `159` and Playwright Chromium)*
- Minimal permissions only: `activeTab`, `scripting`, `sidePanel`, and `storage` (no `tabs`, `host_permissions`, `unlimitedStorage`, or automatic all-site content scripts)
- Explicit toolbar-click authorization (`chrome.action.onClicked` + `chrome.sidePanel.open`) with runtime `documentId`, URL, and session context validation, compact EN/TR no-account onboarding summary, and clear notices for restricted internal/store pages (e.g. `chrome://`)
- **Quick Capture — Page Text:** extracts readable article content via `@mozilla/readability` (with `main`/body fallback) on a detached clone while preserving paragraphs, headings, lists, and table structure
- **Quick Capture — Selected Text:** captures only the visible text inside the user's current selection and reports an explicit error when empty
- Live DOM visibility and privacy filtering: excludes CSS-hidden elements (`display: none`, `visibility: hidden/collapse`, `content-visibility: hidden`, `opacity: 0`), non-summary descendants of closed `<details>`, form inputs/passwords, `contenteditable` fields, scripts, and styles
- Editable plain-text preview with sanitized source URL, `Edited` indicator, reset-to-original control, `100,000`-character limit, and stale-context protection across tab switches and navigations
- **Local dataset persistence (IndexedDB / Dexie):** versioned schema (`v4` with non-destructive `v1`/`v2`/`v3` upgrades) for `text`, `fields`, and `list` datasets, runs, records, templates, and compact immutable `operationReceipts` (with sparse `[datasetId+dedupeKey]` indexing), atomic transactions, normalized unique dataset names, strict column-schema compatibility checks, cross-kind guards, idempotent `operationId` handling (including batch and derived row keys for list saves), and conflict detection (raw URLs, query strings, fragments, ephemeral picker/scope refs, selectors, and `originalText` are never persisted)
- **Dataset deduplication and duplicate review (`Text`, `Fields`, `List`):** read-only pre-save `CHECK_SAVE_DUPLICATES` review bound to the full normalized save payload (`v: 2` SHA-256 fingerprint), semantic response validation, automatic review invalidation on any input/target/key change (including `A → New → A` target switches), potential-URL warnings, text-selection deduplication off by default, dataset-level immutable list identity key selection (isolated per target, with optional `Recommended` URL hints), explicit `skip`/`update`/`keep` and ambiguous-match choices (never silently auto-updating or discarding), strict receipt precedence for idempotent retries after updates, preserved creation/template provenance on historical runs, disjoint `Created`/`Updated`/`Skipped`/`Kept`/`Ambiguous` + separate `Skipped empty` summaries, and zero internal dedupe metadata leaked into exports
- **Reviewed text, structured, and list batch saving:** saves only approved snapshots with explicit partial and stale-source confirmations, `fields-changed` re-extraction enforcement, saveable/skipped row summaries preserving original `rowIndex` (and `invalid-number`-only rows with safe raw values), dataset-ID-bound duplicate-save locking across target switches, immutable retry identity preserved across lease expiry and navigation, and full save-response consistency validation; switching between `Extract` and `Datasets` preserves unsaved previews
- **Saved dataset inspection:** browse saved `Text`, `Fields`, and `List` datasets and records independently of active-tab permissions, preserving batch grouping and original `Row #N` order, source URL/timestamps, readable typed label/value rows, and localized EN/TR data-type, status, and warning labels
- **Safe CSV, JSON, Markdown, and AI-ready Markdown exports (`Datasets`):** unified `ExportPanel` generates a single immutable `ExportArtifact` shared across preview, clipboard copy, and download (with collapsed-by-default preview, explicit `16,000`-character display-only truncation without truncating exports, strict scope-isolated instructions and feedback, and a module-level clipboard coordinator that prevents overlapping writes across scope/format/instruction/remount transitions). Preserves independent export schema versions (text `v1`, structured `v2`, list `v1`), ordered column schemas, preserved list `rowIndex`, typed values/`null`/`rawValue`, and omits internal operation, dedupe, receipt, selector, ephemeral, and raw-URL metadata. **CSV** follows RFC 4180 (UTF-8 without BOM by default plus optional Excel UTF-8 BOM), includes companion `[status]`/`[raw]`/`[warnings]` columns, keeps validated typed finite negative numbers bare, allocates unique headers after neutralization, fails closed on semantically corrupted structured records, and applies code-point-aware formula neutralization (including supplementary `\p{Cf}` format controls, leading/standalone tab/CR/LF/BOM after whitespace/format/control prefixes, and full-width `＝`/`＋`/`－`/`＠`) without altering stored data. **AI-ready Markdown** preserves nonblank user instructions verbatim (empty input states no instructions were provided without inventing a request), isolates all extracted data and metadata (including dataset names, titles, and URLs) inside a deterministic collision-free boundary outside a directly parseable JSON fence, and performs zero external calls. *Limitations:* CSV apostrophe neutralization and semicolon/decimal handling are not universally safe across all spreadsheet apps, locale-dependent imports, or save/reopen cycles; underlying OS `clipboard.writeText` calls cannot be cancelled once started (overlapping writes are blocked until settled); AI-ready Markdown structural separation does not guarantee immunity against downstream prompt injection.
- **Visual element picker (`Extract` → `Fields`):** on-demand Shadow DOM highlight overlay with localized EN/TR banner, click/submit suppression, scroll/resize geometry updates, Escape/Cancel cleanup (both in-page and from the side panel across active or pending sessions), bounded `SIDE_PANEL` lease cleanup across service worker idle termination, and single-session `chrome.storage.session` tracking *(mouse hover/click is currently required to pick elements on the page)*
- **CSS selector generation and validation:** zero-dependency deterministic selector engine with CSS escaping, dynamic-class and suspicious-value filtering, live uniqueness verification (no silent first-match), fragile-selector warnings, ephemeral target identity checks (`removed`/`hidden`/`replaced`) with explicit reference release on reselection/removal, and privacy-filtered element previews (sanitized HTTP/HTTPS URLs only; hidden and editable content excluded)
- **Structured field extraction and typed previews (`Extract` → `Fields`):** multi-field editor supporting immutable field IDs, unique normalized names, reordering, removal, and extraction types (`visible-text`, `link-url`, `image-url`) with data types (`text`, `number` with strict EN/TR parsing and precision checks, explicit `http://`/`https://` `url`); enforces live element identity, per-field/total size limits including raw values, and distinct status badges (`Extracted`, `Missing (null)`, `Ambiguous`, `Invalid number`, `Invalid URL`, `Excluded`, `Limit exceeded`, `Fragile selector`)
- **Reusable field templates:** save validated, non-suspicious field rule sets scoped to an exact HTTP/HTTPS origin and optional segment-boundary path prefix (`templates` store in IndexedDB `v3`); matching templates appear as suggestions only (no automatic extraction or extra host permissions), preserve manual drafts, run through a separate background-resolved extraction path with strict manual-vs-template trust separation, and record optional `template` provenance on compatible datasets and exports
- **Template management and visual selector repair (`Templates` tab):** list, edit, duplicate, and delete saved field and list templates independently of active-tab permissions with optimistic revision checks (`expectedRevision`), immutable origins, mode-isolated unique keys (`list|` prefix for list templates), explicit path-prefix scope confirmation, unsaved-change discard guards across cancel/tab switch/revision conflict (cleaning up active repair overlays), inline delete confirmation that preserves historical dataset records and provenance, draft-only visual selector repair on compatible authorized pages, and outdated/deleted preview save blocking (while keeping immutable pending-save retries enabled); for **list templates**, container repair uses isolated `purpose: 'repair'` scopes (non-extractable across manual/template extraction) and blocks saving until every remaining relative field selector passes sample-card revalidation (with explicit warnings, ID-preserving visual reselection or explicit removal, column-change dataset compatibility warnings, and a clear disclaimer that sample validation does not guarantee all rows)
- **Repeated item detection and list scope confirmation (`Extract` → `List`):** pick a sample item to deterministically detect structurally similar visible siblings (bounded to 100 candidates / 500 scanned siblings with explicit partial-scope confirmation when truncated), separate candidate/included/ambiguous/hidden/confirmed counts, keep ambiguous siblings (including single-`colspan` header/section rows inside `tbody`) excluded by default, correct scope via exact ancestor-trail `Parent level ↑` / `Child level ↓`, highlight candidates in a single isolated Shadow DOM overlay without mutating host DOM, revalidate `removed`/`hidden`/`moved` candidates before confirmation, and clean up confirmed transient sessions on clear, reselection, mode/tab switch, navigation, or bounded lease expiration
- **Relative list field extraction and row previews (`Extract` → `List`):** define independent list fields (up to 25, stable IDs, unique normalized names, reordering, removal, `visible-text`/`link-url`/`image-url`, `text`/`number` with EN/TR strict parsing/`url`) inside a confirmed sample card without consuming the `Fields` reference registry; rejects outside-card picks, forbids per-card `#id` anchors, supports controlled `:self` root extraction, isolates queries strictly to the card root via `:scope `, guards positional and bare-tag selectors with root-anchored structural checks (strictly matching tags, table spans, semantic attributes, and the target-branch slot while tolerating unrelated sibling presentation-class variations that share a base class without cross-sibling swaps; fail-closed `null` + `positional-structure-mismatch` on drift), preserves ordinary semantic `snake_case` and word classes while rejecting framework/hash classes, verifies response integrity against duplicate IDs and schema/row mismatches, separates per-field (`10,000`) and total (`100,000`) limits without silent truncation, and renders a responsive plain-text horizontal-scrolling row preview table
- **Reusable list extraction templates (`Extract` → `List`):** save confirmed list scopes and relative field rules scoped to an exact HTTP/HTTPS origin and optional segment-boundary path prefix (stored in IndexedDB `v3` `templates` store with `list|`-isolated keys and zero DB migration); enforces durable, document-unique container rules with bounded `parentGuard` verification for fragile containers, rejects truncated sample profiles, displays matching templates as suggestions only (requiring explicit user interaction to detect, confirm, extract, and save), works from a fresh side panel session with zero manual fields, binds scopes to `templateId`/`templateRevision`/document context and live container identity + `parentGuard`, preserves optional `template` provenance across compatible dataset appends and `List v1` exports without altering legacy payload hashes, and isolates `Fields` vs `List` templates across UI, IPC, and storage. *Legacy note:* pre-release list templates saved before the semantic `snake_case` class-filter fix may fail closed on updated live signatures and should be recreated once.
- Persistent **Light** and **Dark** themes using semantic design tokens (follows OS preference on first use)
- Runtime **English** (default) and **Turkish** UI localization (`i18next` / `react-i18next`)
- Automated checks via ESLint, TypeScript, Vitest (`jsdom` + `fake-indexeddb`), Playwright (isolated Chromium), and GitHub Actions CI

## Planned scope (not yet implemented)

- Keyboard-only visual element selection and full screen-reader accessibility validation
- Template JSON import/export and advanced manual CSS editing
- Dataset editing and filtering
- Selected open tabs, run history, full-page dashboard, and XLSX evaluation

See [docs/PRD.md](docs/PRD.md) for full requirements and acceptance criteria.

## Local development

Requires **Node.js `26.15.1`** (see `.nvmrc`) and **npm `>=11`**.

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

For end-to-end tests in an isolated headless Chromium profile:

```bash
npx playwright install chromium
npm run test:e2e
```

To test the built extension manually in Chrome, open `chrome://extensions`, enable **Developer mode**, and load `.output/chrome-mv3/` as an unpacked extension.

## Documentation

- [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md) — current phase and verified baseline
- [docs/PRD.md](docs/PRD.md) — product requirements and scope
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — MV3 boundaries, permissions, and data contracts
- [docs/UX_DESIGN.md](docs/UX_DESIGN.md) — visual direction, themes, and interaction states
- [docs/ROADMAP.md](docs/ROADMAP.md) — delivery roadmap and exit checks
- [docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md) — verified milestone log
- [CONTRIBUTING.md](CONTRIBUTING.md) — contribution and commit standards
- [AGENTS.md](AGENTS.md) — shared agent instructions

## License

[MIT](LICENSE)
