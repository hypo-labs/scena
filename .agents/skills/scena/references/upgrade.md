# Upgrade and recover a local session

Check `scena --version` and `scena open --help`. A development build may share
a version number with a release. Look for `--agent` in help.

1. Record the profile, original source paths, review and canvas IDs, selected
   server, active listeners and intended access. Keep credentials private.
   Warn the owner that restarting interrupts previews, tunnels and private links.
2. For an authorized upgrade, run `scena update`. It restarts the current
   local profile if running. Follow its instructions for managed skills,
   then reload the skill in the agent. For a binary installed by another
   package manager, use that manager's update procedure.
3. If a stale local service remains, run `scena stop` with the original
   `SCENA_PROFILE`. Leave the profile directory and database intact.
   Never stop a hosted server to update a client.
4. Reopen with `scena open --review ID --local --agent` or
   `scena canvas open ID --local --agent`. Verify the ID, contents and
   `browser_access`. Deliver the fresh link and restore only authorized
   shares and listeners. On a server, verify the account and reopen the
   existing ID with `--remote URL`. Avoid publishing a duplicate.

For a development build with an old TOML file, keep the original. Check
`SCENA_CONFIG` before switching paths. With permission, copy the old
`[start]` destination, remote and organization into `default` and the three
notification booleans into `notifications` in [JSON](configuration.md).
Preserve existing JSON values and ask about conflicts. Point any explicit
override at the JSON file and verify with `scena default show --json`.
Never overwrite an invalid file or put tokens in the preferences.

If the user needs the old CLI, check its help. Use `open --no-browser --json`
and read `review_id`. Older builds use `board create`, `board read`, `connect`,
`tailnet`, `share ID --tunnel`, `list` and `export` for the corresponding
canvas, inspection, sharing and hosted operations. On builds without
`--local`, unset `SCENA_REMOTE` and `SCENA_BOARD_LINK` for local commands.
