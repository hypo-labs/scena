# Test hosted login

Run this in a disposable authenticated instance with local accounts on a
generic OIDC issuer. Scena uses the same authorization-code callback, token
verification, and session storage for Google. The test needs distinct app
and preview HTTPS origins.

## Start the fixture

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
export SCENA_REMOTE='<app-url>'
export SSL_CERT_FILE="$RUN/oidc/ca.pem"
export SCENA_PROFILE="$RUN/profile"
```

For a manual run, use the paths and URLs below.

```sh
export SCENA_REMOTE=https://localhost:18443
export SSL_CERT_FILE="$RUN/ca.pem"
export SCENA_PROFILE="$RUN/cli-profile"
curl -fsS --cacert "$SSL_CERT_FILE" "$SCENA_REMOTE/healthz"
curl -fsS --cacert "$SSL_CERT_FILE" https://127.0.0.2:18444/healthz
```

Sign in as the owner in the browser. Run
`target/debug/scena hosted bootstrap --data-dir "$RUN/data"` and enter the
code privately on the app's `/auth/bootstrap` page. Then start CLI login.

```sh
target/debug/scena auth login --no-browser
```

Open the printed URL, approve the CLI flow, and complete provider sign-in.
Repeat in the same browser while the issuer session is still active. Confirm
the CLI completes the loopback callback without a second password prompt or
a blocked form redirect. Check the CLI identity and publish a review.

```sh
target/debug/scena auth status
target/debug/scena hosted first-review --create-organization "QA Hosted"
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

## Internal login cases

| Case | Expected result |
| --- | --- |
| Fresh browser opens a private review link | One configured provider button is shown. The original relative review URL survives the OIDC round trip. The unauthenticated response contains no review data. |
| Approved local account signs in | The server records the configured issuer and subject. Reload sees the same session. The review opens after the account has Viewer access. |
| Another verified user signs in | The server establishes a separate session. Membership and artifact grants follow the authorization policy. |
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

## Test the Compose wizard

Build the CLI as above and install jq. Use a separate run instead of the native fixture. On Linux, free loopback
ports 443 and 8787 first. This mode exposes the disposable issuer to the
Docker bridge on port 18445. Use an isolated Docker host. Check that
`reviews.localhost` and `preview.localhost` both resolve to loopback.

```sh
mkdir -p .qa
RUN="$PWD/.qa/compose-oidc"
SCENA_QA_COMPOSE=1 bash tests/hosted-oidc/start.sh "$RUN"
docker build -t scena:local .
export SCENA_PROFILE="$RUN/profile" SCENA_REMOTE=https://reviews.localhost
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
target/debug/scena hosted doctor --public-url "$SCENA_REMOTE" \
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
