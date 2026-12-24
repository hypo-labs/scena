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
two local accounts. Follow [Hosted login QA](#hosted-login-qa) to complete bootstrap and publish the first authenticated review.

Pass the run ID printed by `up` to `status`, `logs`, `down`, or `reset`.
Each run has its own configuration, profile and data directory under `.qa/`. Ports are
chosen automatically. Use `up private --port 8787` to pin the server port.
`down` stops the run and keeps its data. `reset` stops it and deletes its
directory.

## Product checks

From the repository root, install the tooling and run the fast checks. Use Node 22.22.1 or later, Python 3, and the Rust version in `Cargo.toml` with rustfmt.

```sh
npm ci
npm --prefix web ci
npm run check
```

`npm run check` tests the CI file selection and runs rustfmt, Biome, TypeScript, and Vitest. Use `scripts/check web` for the frontend alone. To run one test file, use `npm --prefix web test -- reply-composer`.

Put logic tests in `web/tests/*.test.ts`. For React interactions, use `.test.tsx` with the jsdom environment and query controls by role and name. Keep real browser behavior, cross-frame interactions, and CLI integration in `web/e2e/`. Wait for an observable result or advance the browser clock when the delay itself matters.

`scripts/check rust` builds the web assets and runs the Rust, CLI, and preview bridge tests. For the full local product suite, install Chromium and the desktop alert dependencies below, then run `npm test`. This runs the fast checks, builds the app, and runs the Rust and Chromium suites. PostgreSQL and Tailscale have separate setup steps below.

On pull requests, the Release workflow checks commit messages and selects jobs from the merge diff. Changes confined to Vitest tests or Biome and Vitest configuration run the frontend checks. Rust integration tests and browser tests run the product checks without packaging release archives. The product job repeats the hosted access tests on PostgreSQL 17. Two Chromium jobs split the suite and reuse the same Linux binary. The Release checks job fails if any selected job fails or skips.

## Commit checks

Use Conventional Commits, for example `test(cli): cover interrupted delivery`. Check the commits your branch adds with `npm run commitlint -- --from origin/main --to HEAD` after fetching the base branch.

To check staged TypeScript and Rust files and validate the commit message, run `git -c core.hooksPath=.githooks commit`. To enable both hooks for a dedicated clone, run `git config --local core.hooksPath .githooks`. This setting replaces the clone's hook path and applies to linked worktrees. Use the per-command form when you share a clone across branches.

## Chromium tests

Run the browser suite on its own from the repository root. The local review tests open the built binary’s `file://` launcher with a fresh profile.

```sh
npm --prefix web ci
npm --prefix web run typecheck
npm --prefix web exec -- playwright install chromium
npm --prefix web run build
cargo build --locked --target-dir target
npm --prefix web run test:e2e
```

With Tailscale connected, also run `SCENA_TEST_TAILNET=1 npm --prefix web run test:e2e`.
The Tailscale test uses the host's private IP and opens separate author and reader sessions.

The desktop alert test uses a private D-Bus session on Linux. Install `dbus-daemon`,
`python3-dbus`, and `python3-gi` to run it. On macOS, the test uses a fixture in
place of terminal-notifier. The tests do not need permission to show alerts on
the host desktop.

```sh
npm --prefix web run test:e2e -- desktop-alerts.spec.ts
```

## Rust tests

Build the browser interface first, then run the CLI and service tests:

```sh
npm --prefix web ci
npm --prefix web run build
cargo test --locked --target-dir target -- --test-threads=3
```

Runtime tests share the compiled executable and use disposable profiles. The update test copies the executable because it replaces the binary.

## Form submission checks

After building the UI and debug binary, run the browser and service checks:

```sh
npm --prefix web run test:e2e -- review.spec.ts --grep 'form submission'
cargo test --locked --test runtime submissions::
```

The checks use disposable profiles and verify approved values, concurrent submissions, claims, retries, and recovery.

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
Run `scripts/qa-artifact-storage` to exercise external artifact storage. Use the [storage benchmark script](../../scripts/benchmark-storage) on Linux with Docker and a release build to compare database latency and storage usage:

```sh
npm --prefix web ci
npm --prefix web run build
cargo build --release --locked
scripts/benchmark-storage --binary target/release/scena --repeats 200
```

## Hosted login QA

Run this in a disposable authenticated instance with local accounts on a
generic OIDC issuer. Scena uses the same authorization-code callback, token
verification, and session storage for Google. The test needs distinct app
and preview HTTPS origins.

### Start the fixture

From the repository root, run `scripts/qa-hosted up auth` to build and launch
the fixture and Scena together. Use the printed directory as `RUN`. The script
stores the fixture under `$RUN/oidc` and the Scena database under `$RUN/data`.
Use the app and preview URLs printed by the script.

To start the fixture and Scena separately, use the commands below.

Run the launcher from the repository root on a Linux host with Docker,
OpenSSL, curl, and Python 3. It imports two local users in Keycloak and
starts Caddy with a two-day test CA. All endpoints default to loopback.

```sh
npm --prefix web ci
npm --prefix web run build
cargo build --locked
mkdir -p .qa
RUN="$PWD/.qa/hosted-oidc"
bash tests/hosted-oidc/start.sh "$RUN"
target/debug/scena hosted init --data-dir "$RUN/data"
target/debug/scena serve --authenticated --data-dir "$RUN/data" \
  --auth-config "$RUN/auth.json" --listen 127.0.0.1:19877 \
  --public-url https://localhost:18443 --preview-origin https://127.0.0.2:18444
```

Use separate browser contexts for the owner and requester. The fixture
directory contains `scena-realm.json` with the generated test accounts. Keep
those credentials and the bootstrap code out of the evidence. Verify each
endpoint with curl and the test CA, and trust the CA in a disposable browser
profile. For CLI login, point the client at the test CA and use a private
Scena profile.

For a script-managed run, set the following variables and replace `<app-url>`
with the printed app URL.

```sh
APP_URL='<app-url>'
export SSL_CERT_FILE="$RUN/oidc/ca.pem"
export SCENA_PROFILE="$RUN/profile" SCENA_CONFIG="$RUN/config.json"
```

For a manual run, use the paths and URLs below.

```sh
APP_URL=https://localhost:18443
export SSL_CERT_FILE="$RUN/ca.pem"
export SCENA_PROFILE="$RUN/cli-profile" SCENA_CONFIG="$RUN/config.json"
curl -fsS --cacert "$SSL_CERT_FILE" "$APP_URL/healthz"
curl -fsS --cacert "$SSL_CERT_FILE" https://127.0.0.2:18444/healthz
```

Run
`target/debug/scena hosted bootstrap --data-dir "$RUN/data"` and enter the
code privately on the app's `/auth/bootstrap` page. Sign in as the owner, then start CLI login.

```sh
target/debug/scena auth login --remote "$APP_URL" --no-browser
```

Open the printed URL, approve the CLI flow, and complete provider sign-in.
Repeat in the same browser while the issuer session is still active. Confirm
the CLI completes the loopback callback without a second password prompt or
a blocked form redirect. Check the CLI identity and publish a review.

```sh
target/debug/scena auth status --remote "$APP_URL"
target/debug/scena hosted first-review --create-organization "QA Hosted" --remote "$APP_URL"
```

Stop a script-managed run with `scripts/qa-hosted down <run-id>`. For a manual
run, stop Scena and the launcher containers using the names it prints.
[Authenticated hosting guide](howto-authenticated-hosting.md)

For a migration rehearsal, build the pre-authentication and current
versions and point the runner to both binaries and a new private directory.

```sh
python3 tests/hosted-oidc/check-upgrade.py \
  /path/to/previous/scena target/debug/scena "$PWD/.qa/hosted-upgrade"
```

### Internal login cases

| Case | Expected result |
| --- | --- |
| Fresh browser opens a private review link | One configured provider button is shown. The original relative review URL survives the OIDC round trip. The unauthenticated response contains no review data. |
| Approved local account signs in | The server records the configured issuer and subject. Reload sees the same session. The review opens after the account has Viewer access. |
| A new user signs in without an invitation under the default policy | The server denies access before creating an account or issuing credentials. |
| The user accepts a sign-in invitation with the correct provider and verified email | The server establishes a separate session. Private reviews still require their own grants. |
| Wrong password or cancelled consent at the issuer | The browser remains signed out and can retry. |
| Expired or reused login transaction, mismatched state or invalid token | The callback fails without creating or extending a session. |
| Logout and replay against a protected route | The server refuses the old session. Another user in a separate browser context stays signed in. |
| CLI opens the browser and completes sign-in | The saved credential is scoped to that instance. Logout or operator revocation denies further authenticated commands. |

For collaboration QA, request access from the review link and approve it
from the owner context. Verify browser and CLI permissions separately.
Test an inherited-role downgrade and full loss of Viewer. Withdraw a public
link while a visitor holds an unredeemed preview ticket. After restoring a
backup, replay the old browser session, CLI credential, and automation
credential. All three should fail.

Google release qualification needs a registered client and real account.
Capture that result separately from the generic issuer run.

### Test the Compose wizard

Build the CLI as above and install jq. Use a separate run instead of the native fixture. On Linux, free loopback
ports 443 and 8787 first. This mode exposes the disposable issuer to the
Docker bridge on port 18445. Use an isolated Docker host. Check that
`reviews.localhost` and `preview.localhost` both resolve to loopback.

```sh
mkdir -p .qa
RUN="$PWD/.qa/compose-oidc"
SCENA_QA_COMPOSE=1 bash tests/hosted-oidc/start.sh "$RUN"
docker build -t scena:local .
export SCENA_PROFILE="$RUN/profile" SCENA_CONFIG="$RUN/config.json"
APP_URL=https://reviews.localhost
export SSL_CERT_FILE="$RUN/ca.pem"
target/debug/scena hosted setup --external-proxy --app reviews.localhost \
  --preview preview.localhost --client-id scena --image scena:local \
  --issuer "$(jq -r .issuer "$RUN/origins.json")" --ca-file "$RUN/ca.pem" \
  --output "$RUN/stack" --deploy --secret-file "$RUN/oidc-secret"
```

Follow the [bootstrap walkthrough](howto-authenticated-hosting.md#bootstrap-and-share-a-review)
using the two fixture hostnames. Run Compose commands inside `$RUN/stack`.
Check both routes and the event stream with the published review ID.

```sh
target/debug/scena hosted doctor --public-url "$APP_URL" \
  --preview-origin https://preview.localhost --review "$REVIEW_ID" \
  --auth-config "$RUN/auth.json"
```

After testing, run `docker compose down --volumes` only inside this
disposable stack directory. From the original shell, stop the two fixture
containers using the prefix saved at startup.

```sh
prefix=$(cat "$RUN/container-prefix")
docker rm -f "$prefix-issuer" "$prefix-proxy"
```
