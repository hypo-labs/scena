# Working on Scena

Scena is a local-first tool for making and reviewing portable artifacts with coding agents. Start with the [documentation index](docs/readme.md) and the [backlog](BACKLOG.md).

Read the [architecture overview](docs/architecture/readme.md) and [ADRs](docs/architecture/adr/readme.md) for implementation boundaries and design decisions.

Keep repo docs in US English. Use kebab-case filenames under `docs/`. Update the owning document when a decision changes. Keep examples runnable and describe which path you verified.

## Find instructions by task

Keep the public README focused on what Scena does, its experimental status,
installation, and first use. Put operational how-to guides in `docs/misc/howto-*.md`.

| Task | Read |
| --- | --- |
| Change installation, updates, destinations, or skill distribution | [Installation guide](docs/misc/howto-install.md) and `install.sh` |
| Open a review, use thread references, or manage a profile | [Local review guide](docs/misc/howto-local-review.md) |
| Build, package, or run CLI and browser tests | [Development and QA guide](docs/misc/howto-develop-and-test.md) |
| Edit, test, or deploy the public site | [Site guide](docs/misc/howto-site.md) |
| Run browser QA as an agent | [Scena QA skill](.agents/skills/scena-qa/SKILL.md) |
| Record QA evidence or release demos | [Scena video skill](.agents/skills/scena-video/SKILL.md) |

When changing installation behavior, update the README examples and installation guide together.
Verify binary-only installation leaves skills untouched, including manager-owned symlinks.
Verify `--with-skill` installs both HTML starters and updates only the Scena skill.
