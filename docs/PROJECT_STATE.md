# Project State

Last reviewed: 2026-12-26.

## Verified baseline

- Repository: https://github.com/onurcekmez/dataharbor
- Local checkout on `main`, tracking `origin/main` (initial commit `4a9fc88`).
- Tracked files remain `README.md` and MIT `LICENSE`. No application code, dependencies, build, test suite, or CI exist yet.
- Untracked planning and design documentation present locally: `AGENTS.md`, `CONTRIBUTING.md`, `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/UX_DESIGN.md`, `docs/ROADMAP.md`, `docs/PROJECT_STATE.md`, and `docs/DEVELOPMENT_LOG.md`.

## Current phase

Phase 0 (Design & Architecture Finalization). Exploratory research documents (`RESEARCH_BRIEF.md` and `TECHNICAL_RESEARCH.md`) were archived outside the public repository after review. Architecture, UX, and delivery roadmap are imported for final maintainer approval.

## Confirmed product choices

- Free and open source; MIT license in the repository.
- Desktop Chrome, Manifest V3, local-first extraction: Text, Fields, and List modes.
- English (default) and Turkish user-facing UI; English repository artifacts.
- AI-ready manual export initially; no mandatory backend, accounts, telemetry, or external AI calls.
- Independent repository; prior projects remain unchanged.

## Key design documents

- [PRD.md](PRD.md) — product scope, requirement IDs, and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — MV3 boundaries, permissions, data contracts, extraction/export rules, and risk gates.
- [UX_DESIGN.md](UX_DESIGN.md) — visual direction, surfaces, side-panel flow, and interaction states.
- [ROADMAP.md](ROADMAP.md) — incremental delivery slices and exit checks.

## Next authorized step

Maintainer review and approval of the Slice 1 (Foundation and permission spike) plan defined in [ROADMAP.md](ROADMAP.md). Do not scaffold the project, install packages, write application code, or commit/push until explicitly approved.

## Pending decisions

- Confirm Node.js version policy (active LTS vs local runtime) and exact locked versions for Slice 1.
- Defer selector library selection (Slice 3/4) and XLSX library selection (P1 / Slice 6).
- Confirm final Slice 1 approval and Git commit timing.
