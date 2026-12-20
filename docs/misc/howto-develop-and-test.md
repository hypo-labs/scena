# How to develop and test Scena

Use [`$scena-qa`](../../.agents/skills/scena-qa/SKILL.md) from the repository root to
generate an artifact and open its authorized HTTP review URL in Playwright MCP.
[`$scena`](../../.agents/skills/scena/SKILL.md) is already available as a project skill.
The installer uses the same skill with `--with-skill`. The `skills/scena` symlink also supports the Linux archive.

See [review storage](howto-local-review.md#review-storage) for profile contents.

QA puts artifacts, a private profile, and browser evidence under an ignored
`.qa/run.*` directory. Stop the owner with that profile before deleting the run.
Keep the run if you need to reopen the review or inspect its evidence. A new run
and a fresh browser context reset both Scena and browser state.

For video evidence of a feature or fix, use
[`$scena-video`](../../.agents/skills/scena-video/SKILL.md) with the same QA run.
It defines the device profiles, recording procedure, and video presentation.

## Hosted development instance

From the repository root on Linux, run `scripts/qa-hosted up private`. The
script builds the checkout, serves it on loopback, and prints the URL of a
published sample review. It uses Python 3.9 or later and a kernel with pidfd
support (Linux 5.3 or later), plus the usual npm and Cargo build tools.

Use `scripts/qa-hosted up auth` for login and access checks. This mode also
needs Docker, OpenSSL, and curl. It starts Keycloak and Caddy with a test CA and
two local accounts. Follow [Hosted login QA](howto-test-hosted-login.md) to
complete bootstrap and publish the first authenticated review.

Pass the run ID printed by `up` to `status`, `logs`, `down`, or `reset`.
Each run has its own profile and data directory under `.qa/`. Ports are
chosen automatically. Use `up private --port 8787` to pin the server port.
`down` stops the run and keeps its data. `reset` stops it and deletes its
directory.

## Browser smoke test

Run all commands from the repository root. The test opens the built Scena binary's `file://`
launcher with a fresh profile. It checks browsing, posting a comment using the toolbar,
and revealing its target.

```sh
npm --prefix web ci
npm --prefix web exec -- playwright install chromium
npm --prefix web run build
cargo build --locked --target-dir target
npm --prefix web run test:e2e
```

With Tailscale connected, also run `SCENA_TEST_TAILNET=1 npm --prefix web run test:e2e`.
The Tailscale test uses the host's private IP and opens separate author and reader sessions.

## Rust tests

Build the browser interface first, then run the CLI and service tests:

```sh
npm --prefix web ci
npm --prefix web run build
cargo test --locked
```

## PostgreSQL contracts and recovery

Run `scripts/qa-postgres` with Docker and Python 3.10 or later. The script
builds the checkout, starts PostgreSQL 17 and runs the app with a read-only
filesystem. Pass `--image IMAGE` to reuse an image built from the checkout.
The drill checks replacement, reconnection, single-server ownership,
revision bytes, comments, canvas images, discussions, agent requests and
backup recovery. It also restores a separate authenticated fixture and
checks credential cleanup.

To run the same hosted access tests on PostgreSQL, point
`SCENA_TEST_POSTGRES_URL` at a disposable PostgreSQL maintenance database.
Use a test role that can create databases. Each test creates a separate
database with a generated name and drops it afterward. Keep this role
separate from the application role. Build the web assets first.

```sh
SCENA_TEST_POSTGRES_URL="$(cat "$HOME/.config/scena/test-database-url")" \
  cargo test --locked --bin scena store::hosted_access::tests -- --test-threads=4
```

With that variable unset, the tests exercise the SQLite upgrade path.
See the [measured workload](../architecture/external-storage-comparison.md#measured-scena-workload)
for the latency and storage comparison.
