# DataHarbor — Product Requirements Document

**Version:** 0.1 (design draft; review pending)  
**Date:** 2026-12-26  
**Product:** DataHarbor — visual, no-code, local-first web data extraction browser extension.  
**Status:** Product requirements, not implementation authorization. Technical architecture, UX specification, and implementation plan are separate deliverables.

## 1. Problem and vision

Users currently write site-specific scripts or extensions to collect web page text, detail-page fields, and repeated lists. DataHarbor allows users to visually define what to collect, preview it, and reuse extraction rules without writing code.

**Value proposition:** Select → Preview → Collect → Organize → Export.

Success is not extracting everything from every website. Success is producing accurate, auditable, useful data from supported pages where the user is permitted to collect it.

### Prior work

- LinkedIn Alumni Extractor: the public README and file tree showed structured JSON extraction, site-specific parsers, preview, history, and copying. The code was not executed in the review.
- InterExchange Listing Exporter: supplied source files showed URL validation, readable/selected text capture, open-tab collection, URL-based deduplication, local storage, and AI-ready Markdown; no live site test was performed.
- DataHarbor is an independent repository. Preserve useful product lessons, not dependency on any specific website or hidden/private endpoint.

## 2. Product decisions

| Decision | Value |
|---|---|
| Extraction modes | Text, Fields, List |
| Product model | Free and open source; existing MIT license |
| Languages | English default and Turkish; changeable in settings |
| AI | Manual AI-ready text export initially; intelligent field detection later |
| Platform | Desktop Chrome initially; other browsers subject to future decision |
| Data model | Local-first; no mandatory backend, account, telemetry, or API key |
| Usage | User-initiated collection from authorized accessible pages |
| Repository | Independent public open-source project; prior repositories unchanged |

Chrome-first and local-first details are proposed design assumptions to confirm in architecture review. The exact release scope and version/platform constraints are not yet frozen.

## 3. Target users and use cases

1. Researchers and students collect readable text with source links for a research dataset.
2. Job seekers define fields such as position, employer, pay, and location, then apply the template to similar permitted listings.
3. Product researchers select an example item and collect name, price, and URL from repeated cards.
4. Analysts inspect, filter, and export tabular information.
5. Template authors share a validated JSON rule definition with other users, who run it only with their own permissions.

Examples are illustrative. No site-specific compliance, coverage, affiliation, or extraction guarantee is claimed.

## 4. Release scope and priorities

- **P0 / v0.1 verifiable beta:** Three modes, visual selection, preview, template CRUD, local records, source metadata, basic deduplication, CSV/JSON/Markdown/clipboard, English/Turkish, user-controlled permissions.
- **P1 / v1.0 initial general release:** Harden P0; selected authorized open-tab collection, dataset management, secure imports/exports, run history/errors, accessibility, documentation, and distributable package. XLSX is a target, movable to v1.1 if it jeopardizes quality.
- **P2 / v1.1+:** User-controlled pagination, load more, bounded scrolling, selected list-to-detail flow, stronger selector repair, optional template catalog, more browsers, intelligent field detection (separate privacy/model decision).

Out of scope for v1.0: unattended or unbounded crawling, automatic sign-in, CAPTCHA or access-control bypass, hidden endpoints or hidden data collection, cookies/tokens/passwords, proxies or anti-bot evasion, scheduled scraping, automatic external AI transmission, accounts/cloud sync/backend, automatic bulk personal-profile archives, and templates intended to collect sensitive data. PDFs, OCR, canvas, closed shadow DOM, and inaccessible frames are not guaranteed initial capabilities.

## 5. Product concepts

| Concept | Meaning |
|---|---|
| Extraction mode | Text, Fields, or List |
| Field | Named column, selection rule, extraction type, and data type |
| Template | Versioned, reusable rules for compatible sites/page structures |
| Record | A single page, item/card, or row of extracted data |
| Dataset | Named record collection with a consistent schema |
| Run | One collection attempt; status, sources, counts, errors |
| Source metadata | Sanitized source URL, page title, timestamp, template version, run ID |

A template can be used for many runs; a run can yield multiple records; each saved record belongs to a dataset. Editing a template does not silently rewrite historical records.

## 6. Functional requirements and acceptance criteria

Priorities and requirement IDs are stable references for architecture, delivery slices, and tests. P0 is needed for beta; P0 and P1 quality gates are needed for general release unless scope is explicitly revised.

### 6.1 Onboarding and workspace

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| UI-01 | P0 | Onboarding | User can choose one of three modes without an account and see an explanation of permissions. |
| UI-02 | P0 | Chrome side panel | Active page/tab status is visible; changing tabs does not apply an old selection to the wrong page. |
| UI-03 | P0 | Extraction wizard | Mode → field/template selection → preview → save to dataset; back and cancel work. |
| UI-04 | P1 | Full-page management | Templates, Datasets, History, Settings are functional; navigation does not lose saved data. |
| UI-05 | P0 | Localization | EN/TR preference persists; controls, errors, empty states and help are localized; extracted content is not translated. |

### 6.2 Text / Quick Capture

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| TXT-01 | P0 | Readable page text | Preview title, visible main text and source URL; exclude navigation/footer noise where feasible. |
| TXT-02 | P0 | Selected text or visually selected region | Collect only the chosen region; show a meaningful warning when selection is absent. |
| TXT-03 | P0 | Preserve text structure | Keep paragraphs/line breaks, normalize excess whitespace without changing meaning. |
| TXT-04 | P0 | Edit before saving | Preview text can be edited; preserve original extraction or explicitly mark an edited value. |

### 6.3 Field Extraction

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| FLD-01 | P0 | Visual selection mode | Hover highlights a page element; click selects without unintentionally following a link; Escape/cancel exits selection. |
| FLD-02 | P0 | Field naming and order | Add, rename, remove, reorder uniquely named fields. |
| FLD-03 | P0 | Extraction types | Visible text, link URL, image URL are available; do not extract form values, passwords, or hidden content. |
| FLD-04 | P0 | Data types | Text, URL and Number; invalid numbers retain raw value and warning rather than being fabricated. |
| FLD-05 | P0 | Selector preview | Show match count and sample. Multiple matches require correction or an explicitly selected collection behavior. |
| FLD-06 | P1 | Advanced CSS selector | Invalid selectors fail safely; declarative rules only, no arbitrary JS execution. |
| FLD-07 | P0 | Missing field | Missing values become null/blank with a defined warning; preserve other valid fields. |

### 6.4 List Extraction

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| LST-01 | P0 | Repeated item selection | User selects an example record container; similar candidates are highlighted for user confirmation/correction. |
| LST-02 | P0 | Record-relative fields | Extract each field from its own card/container; missing values never shift neighboring rows. |
| LST-03 | P0 | Preview and counts | Before collection, show candidate count, samples and missing-field counts. |
| LST-04 | P0 | Scope selection | Exclude individual candidates or reselect scope; collect only confirmed visible/rendered records. |
| LST-05 | P1 | Dynamic page/SPA changes | Revalidate selectors against the current page state; DOM changes or redirects do not silently create incorrect records. |
| LST-06 | P2 | Controlled pagination/scroll | User selects Next/Load More rules, limits, delays, stop behavior and permitted origin; stop at access barriers. |
| LST-07 | P2 | List-to-detail extraction | User confirms chosen links; apply detail template and permissions separately; preserve source relationships. |

### 6.5 Templates

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| TPL-01 | P0 | Save/reuse | Persist name, site rule, mode, fields, selectors and types across browser restart. |
| TPL-02 | P0 | Template suggestions | Show matching templates for current page; do not run without user selection. |
| TPL-03 | P0 | Edit, duplicate, delete | Changes do not rewrite old datasets; show deletion impact. |
| TPL-04 | P0 | Validate/repair | Show mismatches and missing fields; user can reselect; retain prior template when appropriate. |
| TPL-05 | P1 | JSON import/export | Validate schema/version; reject incompatible, invalid or oversized files; import grants no permission and executes no code. |
| TPL-06 | P1 | Privacy | Export only rule definitions, not captured records or tokens; user can inspect shared template. |

### 6.6 Datasets and history

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| DAT-01 | P0 | Save to dataset | Choose new or compatible existing dataset; confirm resulting record count. |
| DAT-02 | P0 | Provenance | Each record includes sanitized source URL, date, template information; do not retain tokens in URLs. |
| DAT-03 | P0 | Deduplication | Single-page mode uses source/template key; list mode uses chosen or stable record key. Report updates/skips; do not silently duplicate. |
| DAT-04 | P1 | Dataset management | Search, filter, sort, select, edit, delete, rename datasets; export scope is explicit. |
| DAT-05 | P1 | Schema compatibility | Warn when adding incompatible template data; require explicit mapping or a new dataset; prevent data loss. |
| DAT-06 | P1 | Run history | pending/running/completed/partial/failed/cancelled; show successes, skips, failures and reasons. |
| DAT-07 | P1 | Partial success and cancellation | A failed record/tab does not discard successful records; completed work survives cancellation. |
| DAT-08 | P0 | Persistence | Saved templates/datasets remain after panel close/reopen; storage failures are visible. |
| DAT-09 | P1 | Selected open tabs | Display authorized compatible tabs, allow selection, show progress; verify redirects and tab identity. |

### 6.7 Exports and AI-ready output

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| EXP-01 | P0 | CSV | Correct header, Unicode, quoting, delimiter and newline handling; safe default against spreadsheet formula injection. |
| EXP-02 | P0 | JSON | Valid JSON preserving types, nulls, provenance and schema version. |
| EXP-03 | P0 | Markdown/clipboard | Preview, copy or download; clear message when clipboard access fails. |
| EXP-04 | P0 | AI-ready Markdown | User enters analysis instructions; selected data with sources is separated as untrusted data. No fabricated missing values, no automatic external sending, no claim of downstream injection immunity. |
| EXP-05 | P1 | XLSX | Correct field types and Turkish characters; untrusted values cannot become executable formulas by default. |
| EXP-06 | P1 | Scope | Choose all, filtered, or selected records; empty export disabled or explained. |

### 6.8 Privacy, permissions and security

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| SEC-01 | P0 | User initiation | No extraction without explicit action; explain purpose and site when requesting access; stop if refused. |
| SEC-02 | P0 | Least privilege | Active-page access by default; additional host access only when needed, not perpetual all-site reading. |
| SEC-03 | P0 | Access boundaries | No passwords, session tokens, cookies, hidden inputs, or inaccessible data; no security-barrier/CAPTCHA bypass. |
| SEC-04 | P0 | Safe rendering | Treat page text, template and records as untrusted; never execute as HTML/JS; validate links. |
| SEC-05 | P0 | Local storage | No app-initiated source-data transmission to servers, telemetry or AI services; exports are user-controlled. |
| SEC-06 | P1 | User data control | Delete/export templates and datasets; clear all app data with explicit confirmation for irrecoverable deletion. |
| SEC-07 | P1 | Disclosure | Document privacy, permitted use, personal-data boundaries; logs do not include sensitive page content. |

## 7. Main user flows

**A. Detail page fields:** Open extension → Fields → choose new/matching template → visually select and name fields → check values/matches/nulls/provenance → optionally save template → extract into dataset → reuse on another compatible page with validation.

**B. List page:** Choose List → select sample container → confirm/correct candidates → define fields in sample → inspect counts/sample/errors → collect → filter/export dataset.

**C. Text and AI analysis:** Quick Capture → select full readable text or section → review/edit → save → choose AI-ready Markdown → enter analysis request → preview and explicitly copy or download for use in a separate AI service.

**D. Selected tabs (P1):** Choose template → list compatible permitted tabs → confirm scope → start and observe progress → cancel/retry where appropriate → preserve successful records and expose errors.

## 8. UX direction

- Original, calm, task-focused interface with clear information and no unnecessary decorative copy.
- Side panel: Extract wizard, quick Templates selection, recent Datasets, Settings.
- Full-page dashboard: Templates, Datasets, History and Settings with a spacious table, search, filters and exports.
- Visual overlay is temporary; it never permanently alters the host page. Escape exits selection.
- Keyboard navigation, screen-reader semantics, visible focus, sufficient contrast, and text labels for important controls. Color alone does not convey status.
- Design distinct empty, loading, partial, failed, permission-denied, unsupported-page and cancelled states.
- Verify both English and Turkish layouts; fixture/demo examples are synthetic, not actual user data.

## 9. Non-functional requirements

| ID | Requirement | Initial validation target (provisional) |
|---|---|---|
| NFR-01 | Correctness | All expected fixture fields match; missing values become null/warnings; no cross-row drift. |
| NFR-02 | Performance | Target extraction of 500 simple visible cards in under 5s on a declared reference test environment without freezing the panel; benchmark before committing a guarantee. |
| NFR-03 | Resilience | Completed records survive panel close, page change, worker restart and storage failures; uncompleted work has explicit state. |
| NFR-04 | Privacy | No application-initiated external data transfer in tested default flows. |
| NFR-05 | Accessibility | Main flow works with keyboard; focus, loading and errors have accessible labels/text. |
| NFR-06 | Maintainability | Same general engine works across at least three different synthetic site structures. |
| NFR-07 | Compatibility | Target Chrome version matrix is approved during architecture; unsupported contexts have explanations. |
| NFR-08 | Versioning | Template/data-export schema versions; upgrades do not silently lose previously supported records. |
| NFR-09 | Local capacity | Initial benchmark with 5,000 records for listing/export and storage behavior; clear limit errors; not an untested capacity guarantee. |

## 10. Release quality gates

### v0.1

- End-to-end tests for three basic modes on synthetic fixtures.
- Selection, missing fields, duplicates, invalid selector, wrong tab, cancellation and empty results tested.
- EN/TR flows, local persistence and CSV/JSON/Markdown verified.
- Untrusted content fixtures for rendering/export and applicable import surfaces.
- No unapproved broad scraping or hidden data access.

### v1.0

- Approved P0/P1 acceptance criteria satisfied, no failing required checks or unresolved critical/high security issues.
- Automated lint, type-check, test and build in GitHub Actions.
- English README, bilingual user-facing guidance, CONTRIBUTING, SECURITY, LICENSE, CHANGELOG, privacy disclosure, build/release docs.
- Manual smoke checks on at least two authorized page structures plus independent synthetic demos. Earlier specific websites only if user access and site terms permit.
- Store permission justifications and data disclosure prepared; no guarantee of marketplace approval.

## 11. Success measures

Users can produce a valid dataset without writing code; reuse a template on compatible pages; understand success/skip/failure counts; export data that matches preview/scope; work without required external transfer; verify the same engine against varied page fixtures. A proposed formative pilot is three distinct users each completing a basic workflow after a short introduction without assistance. Measure pilot results manually rather than adding default telemetry.

## 12. Decisions pending

- Confirm final naming/branding and public release positioning.
- Refine beta and general-release scope, including priority of multi-tab capture and XLSX.
- Validate framework, runtime, selector, storage, messaging, browser compatibility, and i18n architecture before choosing dependencies.
- Finalize UX flows, design system, benchmark conditions, test matrix, and implementation slices.

## 13. Next design work

1. Technical research, with verifiable evidence and candidate options.
2. UX_DESIGN.md: screens, interactions, responsive behavior, accessibility and error states.
3. ARCHITECTURE.md: boundaries, protocols, data model, permissions, runtime lifecycle, selector strategy and ADRs.
4. TEST_PLAN.md: requirement-ID-linked fixtures and tests.
5. ROADMAP.md: small, independently verifiable implementation slices.
6. Update PROJECT_STATE.md and DEVELOPMENT_LOG.md at approved checkpoints. Begin implementation only after the maintainer approves architecture and the first slice.

## References for validation

- Prior public repository: https://github.com/onurcekmez/linkedin-alumni-extractor
- Chrome Side Panel API: https://developer.chrome.com/docs/extensions/reference/api/sidePanel
- Chrome activeTab: https://developer.chrome.com/docs/extensions/develop/concepts/activeTab
- Chrome extension service worker lifecycle: https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
- Chrome Web Store data handling: https://developer.chrome.com/docs/webstore/program-policies/user-data-faq
