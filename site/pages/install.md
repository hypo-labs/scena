# Installation

Scena runs on macOS 11+ and Linux with glibc 2.35+ on ARM64 and x86-64. You need Bash, curl, tar, and either shasum or sha256sum.

## Before you install

If your agent can run terminal commands, [start with the setup prompt](/docs/quickstart/).
Check `scena --version`, `~/.local/bin/scena`, and the agent's installed skills first.
Keep working installations, settings, and local edits. If only one component
is missing, install [just that component](#cli-only). Ask before replacing a skill.

## CLI and skill

```sh
curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh | bash -s -- --with-skill
```

This replaces the Scena skill and both HTML starters in `~/.agents/skills/scena`, including local edits. Restart your agent and ask it to open your first Scena review. Tell it if others need to open the link. You can also run `scena start` to choose in a terminal.

## CLI only

```sh
curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh | bash
```

This leaves all skills and symlinks untouched. If a skill manager owns your installation, use it for updates.

To install just the skill, run `npx skills add hypo-labs/scena --skill scena` and select your agent. Restart it and ask it to open a sample Scena review. The skill guides your agent through installing the CLI, choosing who can connect and opening the first review.

## Server operator skill

The Scena skill can guide your first deployment. Install the optional operator skill for deployment checks, maintenance, and recovery.

```sh
npx skills add hypo-labs/scena --skill scena-self-host
```

Restart the agent and follow [Deploy Scena](/docs/deploy/). The installer’s `--with-skill` option updates only the main Scena skill.

## Check the installation

The [installer](https://github.com/hypo-labs/scena/blob/main/install.sh) verifies the release checksum and writes the binary to `~/.local/bin`. Add that directory to `PATH` if your shell can't find Scena.

```sh
scena --version
```

[Start your first review](/docs/quickstart/), [change the install location](/docs/configuration/#installer), or [update Scena](/docs/update/).

## Open Scena

Run `scena` to open Home in your browser and find your local work. Run
`scena canvas new "Product review"` to create and open a canvas. With no name, the
canvas is called **Untitled canvas**. If you saved a remote destination,
use `scena --local` and `scena canvas new --local` for local work.

Once you open Home, you can create canvases, edit, and comment in other tabs
of the same browser profile. If you restart the local service or switch
browser profiles, run `scena` again.

To add Scena to your desktop application menu, run `scena shortcut` after
installing the binary. The shortcut invokes the installed CLI and opens Home.
On Linux it installs `scena.desktop` in `$XDG_DATA_HOME/applications`
(default `~/.local/share/applications`). On macOS it creates
`~/Applications/Scena Home.app`. The shortcut is optional. Run the command
again if you move the binary, or delete the shortcut to remove it.

## Verify the release workflow

From v0.6.1, add `--verify-provenance` to require a GitHub attestation
before the installer extracts the archive. Install a recent GitHub CLI,
sign in with `gh auth login` and check `gh attestation verify --help`.
The check requires Scena's release workflow on `main` and a GitHub-hosted
runner. Failure leaves the existing binary and skills in place.

To pin both the installer and the build, set `SCENA_SOURCE_SHA` to the
40-character lowercase commit ID you reviewed for the release. Run these
commands in a fresh directory. Adjust the version when upgrading.

```sh
export SCENA_REF=v0.16.0
: "${SCENA_SOURCE_SHA:?Set the reviewed release commit first}"
export SCENA_SOURCE_SHA
curl -fsSL "https://raw.githubusercontent.com/hypo-labs/scena/$SCENA_SOURCE_SHA/install.sh" -o install.sh &&
  bash install.sh --verify-provenance --with-skill
```

For the hosting archive, download it from the same release and run
the following command in the download directory.

```sh
gh attestation verify "scena-hosting-$SCENA_REF.tar.gz" \
  --repo hypo-labs/scena --signer-workflow hypo-labs/scena/.github/workflows/release.yml \
  --source-ref refs/heads/main --source-digest "$SCENA_SOURCE_SHA" --deny-self-hosted-runners
```

Unset `SCENA_REF` and `SCENA_SOURCE_SHA` after the check. Every install
checks SHA-256. Repeat the verified installation for each upgrade if you
require provenance. The default `scena update` uses the standard checksum path.
