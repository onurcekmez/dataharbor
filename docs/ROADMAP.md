# DataHarbor Delivery Roadmap

Status: proposed for approval, 2026-12-26. All slices require maintainer-approved plans. PRD IDs remain the acceptance source.

| Slice | Scope | Exit check |
|---|---|---|
| 0 — Design | Confirm architecture, UX, PRD priorities. Archive exploratory research outside the public repository and keep compact decisions. | Maintainer review; no code or packages. |
| 1 — Foundation and permission spike | WXT/React/TS scaffold, compatible toolchain lockfile, minimal side panel/background/on-demand content probe, EN/TR framework, lint/type/test/build and starting CI. | Build loads in clean Chrome profile; headless harness and explicit real-browser authorization/selection checks; no unauthorized injection or app network transmission. Stop/resolve permission issues before expanding. |
| 2 — Quick Capture vertical slice | Capture, preview, save one reviewed text record, storage transactions, local dataset, JSON/basic Markdown, errors and provenance. | TXT-01–04, DAT-01/02/08, relevant SEC checks on fixtures; actual saved record survives restart. |
| 3 — Field extraction and templates | Visual picker, stable field IDs and selectors, preview and reuse, template CRUD, scalar validation, stale-context protection. | FLD P0, TPL P0 fixture tests; cancel cleans up; null/ambiguity and page change handled. |
| 4 — List extraction | Candidate container confirmation, relative selectors, exclusions, scoped preview, bounded iteration. | LST P0 varied fixture tests; no row drift; selector library chosen only if justified by comparison. |
| 5 — Datasets and exports | Complete P0 saved-data management, dedupe, schema checks, safe CSV/JSON/Markdown/AI clipboard and bilingual flows. | All P0 requirements covered, safe-export adversarial fixtures, EN/TR and accessible real browser checks; beta release decision. |
| 6 — General release | Selected open tabs, persisted checkpoints, schema/import safety, full management dashboard, history, XLSX decision, capacity/timing, privacy, release docs and packaging. | All agreed P1 requirements covered; deliberate worker-restart and 5,000-record benchmarks; no high/critical outstanding issues; user-approved release. |

Test incrementally: unit/DOM fixture logic, fake storage where useful, real Chrome extension integration, headed smoke checks for actual browser UI permissions, cancellation and accessibility. Add tests in the slice that introduces behavior. Benchmark NFR-02/NFR-09 with a declared environment, not from assumptions. Do not build speculative P2 pagination, AI, cloud services or cross-browser support.

Keep one concise project state and development log; update relevant docs when decisions or verified behavior change. A separate long test plan or ADR collection is only warranted if these acceptance gates stop being sufficient.
