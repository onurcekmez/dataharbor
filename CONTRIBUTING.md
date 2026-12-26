# Contributing to DataHarbor

DataHarbor aims to make visual web data extraction accessible without coding, while keeping users in control of their data.

## Project status

Read [the product requirements](docs/PRD.md) and [current project state](docs/PROJECT_STATE.md) for the active milestone, verified baseline, and local setup commands.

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

## Commit and repository standards

Use **Conventional Commits**:

```text
type(scope): description
```

- `scope` is optional. Write subjects in concise, imperative English describing the technical or functional change.
- Group related changes into coherent commits; avoid mixing unrelated work or creating noisy micro-commits.
- Use a commit body when additional context explains *why* the change was needed. Follow Conventional Commits rules (`!` or `BREAKING CHANGE:` footer) for breaking changes.
- Keep internal workflow labels out of commit messages and public-facing text (`README`, issues, PR descriptions, release notes): avoid `Slice 1`, `Slice 2A`, `Phase 0`, prompt numbers, agent task labels, or phrases like *complete requested changes*. Milestone/slice names may remain inside planning docs when useful.
- Examples:
  - Avoid: `feat: implement Slice 1 MV3 foundation and permission spike`, `fix: address main agent feedback`
  - Prefer: `feat: add on-demand page access`, `feat: add readable text capture`, `fix: preserve paragraph boundaries in extracted text`, `feat: add persistent light and dark themes`, `test: cover extraction visibility rules`, `ci: configure automated extension tests`
- Keep all repository content in English (except user-facing Turkish localization files). Avoid redundant documentation, filler comments, and AI work diaries; never present unfinished features as complete.

## License

By contributing, you agree that your contributions are compatible with the repository's MIT license. Only submit material you have the right to contribute.
