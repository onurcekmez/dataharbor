# DataHarbor

A free, open-source (MIT), local-first, visual no-code browser extension for extracting structured web data from user-authorized pages.

> **Status:** Early development (**Slice 1 complete** — MV3 foundation and permission spike). Extraction modes, templates, datasets, and exports are not yet implemented. See [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md) and [docs/ROADMAP.md](docs/ROADMAP.md).

## Current capabilities (Slice 1)

- Desktop Chrome **Manifest V3** extension built with **WXT**, **React**, and **TypeScript**
- Minimal permissions only: `activeTab`, `scripting`, `sidePanel`, and `storage` (no `tabs`, `host_permissions`, or automatic all-site content scripts)
- Explicit toolbar-click authorization (`chrome.action.onClicked` + `chrome.sidePanel.open`) with runtime `documentId` / URL / session context validation
- On-demand, Shadow DOM-isolated probe overlay with ownership checks and cleanup on `Escape`, Cancel, Refresh Context, navigation, and panel close
- Runtime **English** (default) and **Turkish** UI localization (`i18next` / `react-i18next`)
- Zod-validated extension messaging contracts
- Automated checks via ESLint, TypeScript, Vitest (`jsdom`), Playwright (isolated Chromium), and GitHub Actions CI

## Planned scope (not yet implemented)

- **Text / Quick Capture** (Slice 2)
- **Field extraction and reusable templates** (Slice 3)
- **List extraction** (Slice 4)
- **Dataset management, deduplication, and CSV/JSON/Markdown/AI-ready exports** (Slice 5)
- **Selected open tabs, run history, dashboard, and XLSX evaluation** (Slice 6 / P1)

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
- [docs/UX_DESIGN.md](docs/UX_DESIGN.md) — visual direction and interaction states
- [docs/ROADMAP.md](docs/ROADMAP.md) — delivery slices and exit checks
- [docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md) — verified milestone log
- [CONTRIBUTING.md](CONTRIBUTING.md) — contribution guidelines
- [AGENTS.md](AGENTS.md) — shared agent instructions

## License

[MIT](LICENSE)
