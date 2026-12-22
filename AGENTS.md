# Working on Scena

Scena is a local-first tool for making and reviewing portable artifacts with coding agents. Start with the [contributor index](docs/readme.md), [architecture](docs/architecture/readme.md), and [decision records](docs/architecture/adr/readme.md).

Before exploring a domain, read [GLOSSARY-MAP.md](GLOSSARY-MAP.md), the relevant context glossaries and the linked ADRs. Use their terms in code, tests, UI copy and documentation. When a term or boundary changes, use [domain-modeling](.agents/skills/domain-modeling/SKILL.md) and update the owning glossary. Keep Scena ADRs in `docs/architecture/adr/`. Flag conflicts with an accepted ADR.

Keep documentation in US English. Use kebab-case filenames under `docs/`. Update the owning contract when a decision changes. Track pending work in [GitHub Issues](https://github.com/hypo-labs/scena/issues). Keep completed plans and research in Git history. Keep user instructions in the [public documentation](https://scena.hypolabs.co/docs/).

| Task | Read |
| --- | --- |
| Development, build, tests, hosted QA | [Development and QA](docs/misc/howto-develop-and-test.md) |
| Desktop app in `app/` | [Desktop app](docs/misc/howto-desktop-app.md), [ADR 0016](docs/architecture/adr/0016-desktop-app.md) |
| Installation, updates, packaging, skill distribution | [Release and distribution](docs/misc/howto-release.md), `install.sh` |
| Public site | [Site maintenance](docs/misc/howto-site.md) |
| Browser QA or video evidence | [Scena QA](.agents/skills/scena-qa/SKILL.md), [Scena video](.agents/skills/scena-video/SKILL.md) |
| Product or interface | [Product](PRODUCT.md), [Design](DESIGN.md), [Brandbook](docs/brand/readme.md) |

## Checks and commits

Run `npm ci` and `npm --prefix web ci` after checkout. Use `npm run check` for fast feedback and `npm test` for the full local product suite. See [Development and QA](docs/misc/howto-develop-and-test.md#product-checks) for prerequisites, focused commands, and Git hooks. Use Conventional Commits for every commit on a PR.

## Frontend conventions

- Keep TypeScript strict with `noUncheckedIndexedAccess`. Validate external `unknown` messages at runtime. Use discriminated unions for mutually exclusive states or props.
- Keep React state near its consumers. Derive values during render, handle user actions in handlers, and use effects for external systems such as SSE and preview frames.
- Place Tailwind utilities beside their JSX. Write complete class names for each variant. Define semantic tokens in `web/src/theme.css` and style Base UI controls with state attributes.
- Organize features in their own folders. Extract components with clear responsibilities. Put shared controls in `web/src/ui/`.
