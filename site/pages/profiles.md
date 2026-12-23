# Local profiles

A profile stores the local review registry, comments, and private browser launchers. Use a dedicated profile for a trial or test. Use the default profile for everyday reviews.

## Find the current profile

Scena uses these locations in order.

1. The directory specified by `SCENA_PROFILE`.
2. `$XDG_STATE_HOME/scena`, when `XDG_STATE_HOME` is an absolute path.
3. `$HOME/.local/state/scena`.

The profile directory must belong to your user and have owner-only permissions. It contains `reviews.sqlite3`, lock files, and one private launcher per review. The service writes `owner.json` while it runs. Your editable HTML stays in its original directory.

## Start an isolated profile

Run this before launching your agent. The agent and Scena commands in that terminal inherit the setting.

```sh
export SCENA_PROFILE="$(mktemp -d /tmp/scena-profile.XXXXXXXX)"
scena open ./proposal.html --local
```

If you open another terminal, set `SCENA_PROFILE` there to the same absolute path before you look up threads or reopen the review. The saved destination applies across profiles. Set `SCENA_CONFIG` to a separate absolute TOML path to isolate configuration as well.

## Stop and reopen

```sh
scena stop
scena open --review "$review_id" --local
```

Use the saved review ID and the original profile. Stopping the service disconnects open previews and shared links. Scena opens the saved review and reconnects to the source file when it is available. See [local reviews](/docs/local/) for the desktop and headless paths.
