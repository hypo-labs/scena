# Run an authenticated Scena instance

This guide installs Scena, Caddy and a dedicated SQLite volume on one host.
Use it to sign in, create an organization, and share a review from your CLI.

```text
Reviewer or CLI
  ├─ HTTPS reviews.example.org  → Caddy → Scena app and API
  └─ HTTPS preview.example.org  → Caddy → isolated artifact frame
                                           │
                              Scena → dedicated SQLite volume
                                └── HTTPS → your OIDC issuer
```

Use two hostnames. Serve both through the proxy. Keep the backend port
private and preserve each incoming Host at the proxy. The browser must
reach both names. Scena also needs outbound HTTPS to the identity provider.

The examples use [Docker Compose](../../deploy/authenticated/compose.yaml).
Install Docker with its Compose plugin. Install the same Scena version on
the author's machine. [Choose a deployment](howto-self-host.md) for the setup wizard and other platforms.
[Install the CLI](https://scena.hypolabs.co/docs/install/)

## Configure DNS, TLS, and sign-in

1. Point both hostnames at the proxy. Use valid certificates for both.
2. Register a confidential web client in one of the identity providers below.
   Save its client ID and secret. Use an exact redirect URI.
3. Choose authenticated hosting in `scena hosted setup` or use the
   [headless flags](howto-self-host.md#generate-a-compose-directory). Use the
   generated directory, or extract the matching
   `scena-hosting-vX.Y.Z.tar.gz` from [Releases](https://github.com/hypo-labs/scena/releases)
   into a private directory. Check its SHA-256 against SHA256SUMS. The archive
   pins the image in `.env.example`. For a checkout, run
   `docker build -t scena:local .` from the root and enter `deploy/authenticated`.
   Use the local image in `.env` when testing an unreleased CLI.
   Set the hostnames in `.env` before starting.
   For a host proxy, set `COMPOSE_PROFILES=` and
   `COMPOSE_FILE=compose.yaml:compose.external.yaml` in `.env`. Route both names
   to `127.0.0.1:8787` and preserve Host. For Caddy, keep `COMPOSE_PROFILES=proxy`
   and set `SCENA_BIND_IP` to the interface IP
   on the host. Allow TCP 80 and 443 to that proxy if Caddy obtains public
   certificates. Keep port 8787 closed.
4. If you used `--deploy`, skip the manual commands below and continue
   with [bootstrap](#bootstrap-and-share-a-review). Otherwise, supply the
   matching secret file. For Google, substitute `google-client-secret`
   and `auth.google.example.json` in the commands below. Apply the same
   file permissions to `secrets/issuer-ca.pem` if you use a private CA.
   The container runs as UID 568 and needs read access. Keep the secret out
   of version control, logs, and command arguments.

```sh
# Skip these three commands if setup generated the directory.
cp -n .env.example .env
cp -n auth.oidc.example.json auth.json
mkdir -m 700 -p secrets
# Edit .env and auth.json before continuing. Use a new secret file.
(umask 077; touch secrets/oidc-client-secret)
# Write the client secret using your secret manager or a private editor.
# Set the provider URL and client ID in auth.json.
sudo chmod 0400 auth.json secrets/oidc-client-secret
sudo chown 568:568 auth.json secrets secrets/oidc-client-secret
docker compose config --quiet
docker compose up -d
docker compose logs --tail 50
```

The container initializes an empty volume on startup. It refuses to convert
a trusted server automatically. Keep the Compose project name stable across
updates so Docker reuses the same named volume. When upgrading the previous
checkout recipe, add `SCENA_IMAGE` and `COMPOSE_PROFILES=proxy` to the existing
`.env` before restarting. Keep the original project directory and volume.
Back up first. For a new install, an unexpected file or empty database in
the data directory stops automatic initialization. Inspect the mount and
recover the expected data before retrying.

Use `auth.google.example.json` and `secrets/google-client-secret` for Google.
Configure multiple providers by adding entries with distinct IDs. Each entry
has its own callback. Protect the directory and its backup with your existing
secrets-management policy.

For a private network, use private DNS and HTTPS certificates trusted by all
clients. For example, use split-horizon DNS with a certificate issued through
DNS validation, then configure Caddy to load that certificate. Establish the
VPN before opening the review. The same sign-in and artifact permissions apply
on the private network. Every redirect uses the configured app origin.
[Caddy HTTPS](https://caddyserver.com/docs/automatic-https)

### Connect Google

In Google Auth Platform, configure Branding, Audience, and a **Web
application** client. Use an Internal audience for a Workspace-only
installation, or configure the External audience if collaborators use
other accounts. Register this exact redirect URI on your client.

```text
https://reviews.example.org/auth/callback/google
```

Copy the ID into the Google example. Save the secret to the mounted file.
Start Scena, open the app URL, and sign in from a browser that can resolve and
reach both configured hosts. Invite and grant access in Scena.
[Google web server flow](https://developers.google.com/identity/protocols/oauth2/web-server)
· [Google app audiences](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview)

### Connect another OIDC issuer

Use the issuer URL returned by its discovery document. Register one
confidential client for Scena with authorization code and S256 PKCE.
For the `local` provider in the example, register this redirect URI.

```text
https://reviews.example.org/auth/callback/local
```

Request the standard `openid`, `profile`, and `email` claims. The provider
handles passwords, MFA, and account recovery. To use local accounts,
create them in an issuer such as Keycloak. Use that issuer's HTTPS URL
in `auth.json`. For a private CA, mount the CA bundle and point
`ca_file` at its path in the container. Trust the relevant certificates
in browsers and CLI environments as well. Scena binds accounts to issuer
and subject. A verified email can confirm that a user can claim an invite.
[Keycloak administration guide](https://www.keycloak.org/docs/latest/server_admin/)

## Bootstrap and share a review

Verify both hosts from the author's computer.

```sh
APP=https://reviews.example.org
PREVIEW=https://preview.example.org
scena hosted doctor --public-url "$APP" --preview-origin "$PREVIEW"
docker compose exec scena scena hosted doctor --data-dir /data
```

1. From your deployment directory, generate the one-time bootstrap credential.

   ```sh
   docker compose exec scena scena hosted bootstrap --data-dir /data
   ```

2. Open `https://reviews.example.org/auth/bootstrap` in your browser. Enter
   the code and choose your administrator account at the sign-in provider.
   Keep the code out of chat and logs.
3. Sign in to the same app from the author's CLI. Publish the built-in
   sample in a new organization.

   ```sh
   APP_URL=https://reviews.example.org
   scena auth login --remote "$APP_URL"
   scena auth status --remote "$APP_URL"
   scena hosted first-review --create-organization Product --remote "$APP_URL"
   ```

   For an existing organization, run `scena org list --remote "$APP_URL"` and use
   `scena hosted first-review --organization "$ORG_ID" --remote "$APP_URL"` with its ID.
   To publish your own file, run `scena publish ./proposal.html --organization "$ORG_ID" --remote "$APP_URL"`.

4. Open the printed review URL. In **Manage access**, grant a member Viewer,
   Commenter, or Editor. For an external reviewer, create an invitation
   or share the review URL so they can request access. A recipient with an
   account signs in with a verified address and waits for approval. Confirm
   their identity and role in **Requests**.
5. Invite the reviewer through **Administration** or include sign-in access
   in the review invitation. In a separate browser profile, sign in as the
   reviewer. Open the
   review, submit a comment with Commenter access, and verify it appears
   in the owner's Inbox. Remove the reviewer's grant and verify the
   resulting capabilities in their open session.

Only an editor can publish a new internal revision. Manage access is a
separate capability. To share the current revision publicly, use the
public controls in **Manage access**. The public link exposes the pinned
HTML and title shown in the confirmation. If the review changes while the
confirmation is open, review the current revision before publishing again.
A later internal revision leaves an existing public link pinned.
Withdraw it to stop new public responses.

## Manage sign-in access

New accounts need an invitation by default. Open the account menu and choose
**Administration**. On **People**, choose **Invite someone**, enter the email
address, and select the sign-in provider. Copy the one-time link and share it
with the recipient. It expires after seven days. You can revoke a pending
invitation from this page.

On **Sign-in & access**, you can allow managed accounts from one exact Google
Workspace domain. Scena checks the signed ID token's hosted-domain claim.
You can also explicitly allow open sign-in. When you upgrade a hosted server, existing accounts retain access. Review
private access grants separately.

A new account starts with an empty catalog. An administrator who also manages
a review can include sign-in access when creating a review invitation. The
recipient receives both permissions after signing in with the invited account.

Disabling a person revokes their browser, CLI, and automation credentials.
Their existing reviews and comments stay available to other authorized people.
Restore their access from **People**. Scena protects the last active
administrator. Changing or removing a Workspace domain disables accounts
admitted solely through that domain.

## Use the CLI from another machine

Use browser sign-in on a machine with a graphical session. Set `APP_URL` to
the server app URL. In a terminal without a browser, use
`scena auth login --remote "$APP_URL" --no-browser`, open the printed
URL in a browser that can reach the CLI's loopback listener, and confirm.
For SSH, forward the printed loopback port to the machine running Scena if
your browser runs elsewhere. Use a separate `SCENA_PROFILE` for another CLI
identity on the same machine. Both login and logout apply to the selected
instance.

```sh
APP_URL=https://reviews.example.org
scena auth status --remote "$APP_URL"
scena list --remote "$APP_URL"
scena export "$REVIEW_ID" --output review.html --remote "$APP_URL"
```

While signed in as a manager, issue a credential for one review. Keep
the issued token in a private file. Use the credential ID to revoke it.

```sh
umask 077
credential_dir=$(mktemp -d)
chmod 700 "$credential_dir"
scena automation issue "$REVIEW_ID" --role commenter --expires-in 3600 --remote "$APP_URL" > "$credential_dir/issued.json"
jq -r '.token' "$credential_dir/issued.json" > "$credential_dir/automation.token"
chmod 600 "$credential_dir/automation.token"
CREDENTIAL_ID=$(jq -er '.id' "$credential_dir/issued.json")
rm "$credential_dir/issued.json"
SCENA_AUTOMATION_TOKEN_FILE="$credential_dir/automation.token" scena threads list "$REVIEW_ID" --remote "$APP_URL"
scena automation revoke "$REVIEW_ID" "$CREDENTIAL_ID" --remote "$APP_URL"
```

Check that the same job can no longer list threads with the revoked token.
Keep the ID until you confirm revocation. Remove the job's token file
and run `scena auth logout --remote "$APP_URL"` when you finish.

## Grant form submission access

Use Scena v0.13.0 or later on the server and CLI. Give
both recipients access to the review. Sign in to the CLI as a review
manager and set `APP` to the app origin. Set `REVIEW_ID` to the published
review ID. Ask each recipient to run `scena auth status --remote "$APP"`
on their signed-in CLI. Use the value on the `User` line for `SENDER_ID`
and `PROCESSOR_ID`.

```sh
scena submissions grant "$REVIEW_ID" --user "$SENDER_ID" --access submit \
  --ttl-days 7 --remote "$APP"
scena submissions grant "$REVIEW_ID" --user "$PROCESSOR_ID" --access process \
  --ttl-days 7 --remote "$APP"
```

The sender signs in to the browser and opens the review. The processor
signs in with `scena auth login --remote "$APP"`. Pass `--remote "$APP"`
on each queue command, even when you have a saved server.
If the shell sets `SCENA_AUTOMATION_TOKEN_FILE`, unset it before running
submission commands under the signed-in account.

```sh
scena submissions list "$REVIEW_ID" --remote "$APP" --json
```

Save the returned grant IDs. To remove either grant before it expires,
run this command as a review manager.

```sh
scena submissions revoke "$REVIEW_ID" "$GRANT_ID" --remote "$APP"
```

[Confirm and process a response](https://scena.hypolabs.co/docs/delivery/#receive-form-submissions-from-a-local-review).

## Upgrade, back up, or restore

### Back up the Compose volume

This procedure covers SQLite. Use [PostgreSQL recovery](howto-postgres.md#back-up-and-restore)
for an external database. If you configure a filesystem or S3 artifact
store, follow [paired recovery](howto-artifact-storage.md#back-up-and-restore)
before starting the restored instance.

In the original project directory, record the image digest and volume name.
Run this with a matching CLI on the host. It exports a snapshot from the
running container and restores a copy under a private temporary directory.

```sh
umask 077
CHECK=$(mktemp -d)
SNAP=$(docker compose exec -T scena mktemp -d)/scena.sqlite3
docker compose exec -T scena scena hosted backup --data-dir /data --backup "$SNAP"
docker compose cp "scena:$SNAP" "$CHECK/scena.sqlite3"
chmod 0600 "$CHECK/scena.sqlite3"
scena hosted doctor --backup "$CHECK/scena.sqlite3"
scena hosted restore --data-dir "$CHECK/restore" --backup "$CHECK/scena.sqlite3"
scena hosted doctor --data-dir "$CHECK/restore"
```

Copy `$CHECK/scena.sqlite3` to protected storage off the host. Keep your
provider configuration and secrets separately. After verifying the export,
remove the temporary snapshot from the container. Test the restored data
on an isolated instance before changing production.

### Update Compose

Update only `SCENA_IMAGE` in `.env` and run `docker compose up -d --wait`.
Check both origins and open a known review. If the new version fails,
stop it and restore the snapshot on separate storage with the old image.
Keep the original volume until you verify the restored review and thread.

### Migrate a trusted server

Stop the old trusted-hosted server before conversion. Back up the
database into a separate protected directory on durable storage. Keep a
copy for rollback. Migrate the existing volume with the new binary. The
migration preserves the review URLs if the app hostname stays the same.
Finish pending canvas requests first. Migration closes anonymous requests
because they have no signed-in recipient. The backup keeps the original queue.

```sh
scena hosted migrate --data-dir /srv/scena/data \
  --organization Product --backup /srv/backups/scena-before-auth.sqlite3
```

Start authenticated mode, bootstrap the instance admin, and find the imported
organization. Assign its initial owner and recover artifact management using
that owner's signed-in CLI session. Open a migrated review and compare the
revision, conversation, and original attribution with the old instance.

```sh
APP_URL=https://reviews.example.org
scena org list --remote "$APP_URL"
scena org set-member "$ORG_ID" "$OWNER_ID" --role owner --remote "$APP_URL"
scena org recover "$ORG_ID" "$REVIEW_ID" --user "$OWNER_ID" --remote "$APP_URL"
```

### Back up a host directory

Make a SQLite snapshot with the hosted backup command. Mount a separate
writable backup directory when taking a snapshot from the container.

```sh
scena hosted backup --data-dir /srv/scena/data --backup /srv/backups/scena.sqlite3
scena hosted restore --data-dir /srv/scena/restore --backup /srv/backups/scena.sqlite3
```

Restore into a fresh private directory as the user that runs Scena. Start a
separate instance on the restored data. Verify the expected access policy,
publication state, content, and history before bringing it into service.
An older snapshot can contain a link or invitation that someone later
withdrew. Review these records before reopening ingress.
Old browser and CLI sessions, automation credentials, and preview tickets
expire on restore. Users sign in again. Use the pre-migration snapshot and
old binary in an isolated trusted environment to rehearse rollback.

## Diagnose an installation

| Symptom | Check |
| --- | --- |
| Scena exits before it listens | Check the JSON configuration, secret permissions, OIDC discovery and HTTPS trust. Read `docker compose logs scena`. |
| Callback reports a redirect error | Compare the configured HTTPS hostname, path and provider ID with the registered URI character by character. |
| App loads and the frame stays blank | Test the preview name and certificate from the browser. Check proxy routing and the reviewer's effective access. |
| A signed-in user sees an access gate | Confirm the review ID, organization role, named grant and request status. |
| CLI sign-in waits | Check that the browser can reach the loopback URL printed by the sign-in flow and that the intended profile is active. |
| Updates arrive late | Keep the review event stream open at the proxy. Check browser connectivity and the active session. |
| Storage opens only with the old binary | Use the migration command against the stopped trusted volume. Confirm the backup path and directory owner. |

Use a pilot volume before migrating a live installation.
