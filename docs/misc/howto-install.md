# How to install and update Scena

The [README](../../README.md#get-started) links to installation with or without
the agent skill. The installer downloads the latest stable
[GitHub release](https://github.com/hypo-labs/scena/releases) and checks the
archive's SHA-256 checksum before replacing the binary.

## Supported systems

Scena ships native Linux and macOS binaries for x86-64 and ARM64. The Linux
builds use Ubuntu 22.04 (glibc 2.35). The macOS builds target macOS 11 or newer
and run their release checks on macOS 15.

Installing requires Bash, curl, tar, and `sha256sum` on Linux or `shasum` on macOS.
The installer uses your home directory by default and runs without sudo.

## Choose how to manage the skill

By default, `install.sh` installs or updates only `~/.local/bin/scena`.
Use `npx skills add hypo-labs/scena --skill scena` to install the public `scena` skill. Choose your
agent and install scope when prompted. The QA and release skills stay available
to maintainers in the checkout and are hidden from default Skills CLI discovery.
Use `npx skills update` for subsequent skill updates.
See the [Skills CLI documentation](https://github.com/vercel-labs/skills/blob/main/docs/commands.md).

With `--with-skill`, the installer also copies the Scena skill and both HTML
starters from the release archive into `~/.agents/skills/scena`.
This replaces the Scena skill directory, including local edits and obsolete files.
Restart your agent to load the skill. If the skill directory is a symlink,
update it through its skill manager or choose a different destination.

Binary-only installation leaves existing skills and symlinks untouched.
Install the optional [operator skill](howto-self-host.md) separately with
`npx skills add hypo-labs/scena --skill scena-self-host`. The release archive
includes it under `skills/scena-self-host`. The installer leaves it alone.

## Open Scena

Run `scena` to open Home in your browser and find your local work. Run
`scena new "Product review"` to create and open a canvas. With no name, the
canvas is called **Untitled canvas**.

Both commands use the local profile. If `SCENA_REMOTE` or `SCENA_BOARD_LINK`
is set, run `scena home --local` or `scena new --local` to choose the local
profile explicitly. For scripts, use `scena home --no-browser --json` or
`scena new --no-browser --json`. Open the returned private `launcher_url`
on the same computer.

To add Scena to your desktop application menu, run `scena shortcut` after
installing the binary. The shortcut invokes the installed CLI and opens Home.
On Linux it installs `scena.desktop` in `$XDG_DATA_HOME/applications`
(default `~/.local/share/applications`). On macOS it creates
`~/Applications/Scena Home.app`. The shortcut is optional. Run the command
again if you move the binary, or delete the shortcut to remove it.

## Open your first review

After you load the Scena skill, ask your coding agent to open a sample review.
If you installed only the skill, the agent can install the CLI as part of that
request. Give it a file path to review your own HTML. Mention if someone needs
to open the link from another device.

From a terminal, run `scena start` for the built-in sample or
`scena start ./proposal.html` for your own file. The wizard lets you choose
where the review runs. For scripts, run `scena start --local --headless --no-browser --json`
for the sample. Open the private `launcher_url` on the same computer to
comment as the author. Keep it private. The local `review_url` is read-only.
Use
`scena start --help` for the private-link and server options.

For a shared server by IP or an instance with HTTPS sign-in, see the
[deployment guide](howto-self-host.md).

## Inspect or configure the installer

```sh
curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh -o install.sh
bash install.sh --help
SCENA_BIN_DIR="$HOME/.local/bin" SCENA_SKILLS_DIR="$HOME/.agents/skills" bash install.sh --with-skill
```

| Variable | Purpose | Default |
| --- | --- | --- |
| `SCENA_BIN_DIR` | Absolute binary destination | `~/.local/bin` |
| `SCENA_SKILLS_DIR` | Absolute skills parent, for `--with-skill` and `scena update` | `~/.agents/skills` |
| `SCENA_REF` | A release tag such as `v0.1.0`. Both `latest` and `main` select the latest stable release. | `latest` |
| `NO_COLOR` | Disable terminal colors when nonempty | Unset |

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
export SCENA_REF=v0.7.1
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

## Update

```sh
scena update
```

This command downloads and runs the GitHub installer with `curl` and Bash.
It installs the binary in the current executable's directory, or in `SCENA_BIN_DIR` if set.
After a successful install, it restarts a running Scena instance for the current profile.
Open previews and shared links disconnect when Scena restarts. Review state stays on disk.
Reopen a review with `scena open --review REVIEW_ID` and recreate any shared links you need.

If your installed version predates `scena update`, run `scena stop` and repeat your original installation command.

`scena update` looks for the first eligible copy of the Scena skill in
`~/.agents/skills`, `~/.claude/skills`, then `~/.codex/skills`.
To check a single directory, set the absolute path to its skills folder.

```sh
SCENA_SKILLS_DIR="$HOME/.agents/skills" scena update
```

The CLI replaces the existing `scena` directory and both HTML starters.
It saves the previous directory, including local edits, as `previous-skill.tar.gz`
in the current Scena profile (default `~/.local/state/scena`). Each update replaces that backup. Restart your agent to load the new skill.

If the skill is absent, the CLI leaves it absent. It skips symlinked skills,
linked skills folders, unrecognized copies, and skills listed in the parent's
`.skill-lock.json`. Use your skill manager for those installations.
For a binary-only update, run the installer without `--with-skill`.

If the CLI succeeds and the skill fails, check the reported path and write
permissions. Fix the error and run `scena update` again.

## Build from a checkout

To use an unreleased branch, check out that branch and run this from the
repository root.

```sh
./package.sh
```

Install the Rust version in `Cargo.toml`, Node.js 22.12 or newer, npm, and a C
compiler and linker. On macOS, `xcode-select --install` installs the toolchain.
On Ubuntu, install `build-essential`. The packaging script uses GNU tar on Linux.

The build embeds the browser UI in the executable. Extract the archive under
`target/` and copy `bin/scena` to your chosen binary destination. The archive
also contains the Scena skill, both HTML starters, and a proposal fixture.
