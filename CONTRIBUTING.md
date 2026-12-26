# Contributing to DataHarbor

DataHarbor aims to make visual web data extraction accessible without coding, while keeping users in control of their data.

## Project status

The project is in the product-definition and research phase. Read [the product requirements](docs/PRD.md) and [current project state](docs/PROJECT_STATE.md) before proposing implementation. Technology choices and architecture are not yet final. Setup, build, and test commands will be documented once the approved application scaffold exists.

## Proposing a change

- For a new feature or significant architectural change, open a focused issue or discuss it with the maintainer before investing in implementation.
- Explain the problem, proposed behavior, relevant requirement IDs, alternatives, and any security, privacy, permission, accessibility, or localization concerns.
- Keep pull requests focused and easy to review. Provide a summary, affected files or behavior, tests and results, known limitations, and screenshots when UI changes are relevant.
- Use English for code, commits, issues, pull requests, and technical documentation. User-facing UI strings must be localized in English and Turkish when the localization infrastructure is available.
- When using AI assistance, read [AGENTS.md](AGENTS.md), verify generated changes and test results, and take responsibility for submitted work. Do not include credentials, personal data, or proprietary material in prompts or public contributions.

## Engineering expectations

- Prefer general extraction behavior over site-specific hacks.
- Add or update appropriate tests when changing behavior. Use synthetic or authorized, non-sensitive fixtures.
- Handle errors, missing values, permissions, cancellation, and partial success explicitly.
- Preserve backwards compatibility where practical; propose and document migrations when a data format changes.
- Keep changes small, understandable, and within the approved scope. Avoid unnecessary dependencies.
- Do not submit sensitive captured data, secrets, login details, browser cookies, tokens, or personal URLs. Do not create tools or examples designed to bypass website access controls.
- Report potential security vulnerabilities privately to the maintainer rather than publishing exploit details or sensitive data in a public issue. A dedicated security-reporting policy will be added before the public release.

## License

By contributing, you agree that your contributions are compatible with the repository's MIT license. Only submit material you have the right to contribute.
