# Build and distribute Scena

The [release skill](../../.agents/skills/release/SKILL.md) covers versioning, release PRs, and publication checks. User installation and upgrade instructions live in the [public installation guide](https://scena.hypolabs.co/docs/install/) and [update guide](https://scena.hypolabs.co/docs/update/).

## Build an archive from a checkout

Use the Rust version in `Cargo.toml`, a native glibc Linux or macOS toolchain, Node.js and npm, and a C compiler and linker. On macOS, install the command-line tools with `xcode-select --install`. On Ubuntu, install `build-essential` and GNU tar.

```sh
./package.sh
```

The script builds the UI and embeds it in the executable. Extract the matching archive under `target/` and use its `bin/scena`. The archive contains the Scena and operator skills, both HTML starters, and a proposal fixture. Release builds cover Linux and macOS on x86-64 and ARM64. Linux uses Ubuntu 22.04 and macOS targets 11 or later.

## Pull request checks

[Release](../../.github/workflows/release.yml) and [Site](../../.github/workflows/site.yml) compare the proposed merge with its first parent. [The selector](../../.github/ci.py) checks both paths of a rename. Run `python3 -B .github/test_ci.py` when changing the rules.

- Site tests public pages, imported guides and the changelog. Keep the guide paths in [guides.ts](../../site/guides.ts) in sync with the site build.
- Hosting checks the extracted archive, local links and Compose configuration. Update the selector when adding guides to [hosting.sh](../../packaging/hosting.sh).
- `./packaging/check-docs.sh` stages the CLI files without compiling Rust. It checks skill links in the staged files and README links in the checkout.
- Runtime, installer and release changes run all four native builds and both Linux container checks. Container checks run alongside packaging. Only releases upload the archives.

Use `Release checks` and the Site workflow’s `check` for branch protection. The release check accepts skipped jobs only when the selector excludes them. New commits cancel older runs for the same PR. Publication on main runs the full release matrix independently of PR selection.

## Installer and updater contracts

The default installer replaces only the binary at `~/.local/bin/scena`. Binary-only installation leaves skills and symlinks untouched. `--with-skill` installs the main Scena skill and both starters at `~/.agents/skills/scena` by default. The operator skill is managed separately. Never overwrite manager-owned symlinks during an update. `scena update` replaces eligible existing copies and keeps a backup in the current profile. Preserve the separate CLI and skill outcomes.

Read [install.sh](../../install.sh), [src/update.rs](../../src/update.rs), and [tests/update.sh](../../tests/update.sh) for destination and retry handling. When changing installation behavior, verify both binary-only and `--with-skill` paths. Update the public installation and update guides together with the README when the first-use instructions change.

The installer verifies the archive checksum. The optional `--verify-provenance` path verifies the GitHub release workflow attestation before extracting. See the [release workflow](../../.github/workflows/release.yml) for platform builds, checksums, attestations, and container publication.

## Hosting bundle

On Linux, use GNU tools, Docker Compose, Git, Python 3.9 or later, and jq to generate and verify a version-matched bundle with a release image or digest.

```sh
packaging/hosting.sh v0.15.0
packaging/check-hosting.sh target/scena-hosting-v0.15.0.tar.gz ghcr.io/hypo-labs/scena:v0.15.0
```

The bundle includes deployment recipes and their operator guides. Verify that links to included files resolve within the archive. Keep private configuration and credentials out of the bundle.
