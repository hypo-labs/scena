# Update Scena

Update the CLI and an existing Scena skill in one command.

After updating, run `scena home --local` to open Home. If you moved the binary, run `scena shortcut` again to update the desktop shortcut.

## Update the CLI

```sh
scena update
scena --version
```

The updater runs the GitHub installer, which verifies the release archive checksum before replacing the binary. It uses the current executable's directory by default. Set `SCENA_BIN_DIR` to select a different destination.

If your version predates `scena update`, run `scena stop` and repeat your original [installation command](/docs/install/).

## Reconnect after the update

A successful update restarts a running local Scena service for the current profile. Active previews disconnect and shared links need to be recreated. Your reviews and comments stay in the [profile](/docs/profiles/).

Set `review_id` to the ID from the original open command, then reopen it.

```sh
scena open --review "$review_id" --local
```

## Update the skill

Restart your agent after updating its skill. Use the [quickstart](/docs/quickstart/) to check that it can open the sample and read a comment.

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

## Update a hosted server

`scena update` updates the CLI on this machine. For a server, [verify a backup and change the image](/docs/operations/#update-the-server). Keep the project name and volume. Update the optional `scena-self-host` skill through its skill manager.

When upgrading from v0.16.1 to a release with migration 010, follow the
[organization membership upgrade procedure](/docs/operations/#upgrade-to-organization-membership).
Keep your existing Google configuration. Automatic membership starts off
for every organization.
