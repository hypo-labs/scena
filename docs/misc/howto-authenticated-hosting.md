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

4. Open the printed review URL. In **Share**, grant a member Viewer,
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
public controls in **Share**. The public link exposes the pinned
HTML and title shown in the confirmation. If the review changes while the
confirmation is open, review the current revision before publishing again.
A later internal revision leaves an existing public link pinned.
Withdraw it to stop new public responses.

## Manage sign-in access

An account lets Ana sign in. To open a review shared with Product, she
needs a membership in Product or another grant for that review. In v0.16.1,
the **Member** label in Administration describes an account. Check the
organization's member list before assuming Ana belongs to it.

From Home, open the account menu and choose **Administration**. Instance
administrators manage accounts and the sign-in policy. New accounts need
an invitation by default. **Sign-in & access** also allows open sign-in
or one exact Google Workspace domain. Neither policy grants membership
by itself.

Disabling an account revokes its browser, CLI and automation credentials.
Other authorized people keep access to its reviews and comments. You can
restore the account later. Scena protects the last active instance
administrator. Changing or removing the instance sign-in domain disables
accounts admitted solely through that domain.

## Manage organization membership

Use a server with [migration 010](howto-harden.md#upgrade-to-organization-membership).
In **Administration**, open **Organizations** and select the organization.
To start a team as an instance administrator, choose **Create organization**.
Check **Owner** before saving. Scena selects your account by default.
For an imported organization without an owner, choose **Assign first owner**.

Check the organization name before adding people. Members can publish
there and access existing reviews and canvases shared with that organization.
Canvas access includes the artifacts shared through the canvas. Other
private reviews still require a separate grant.

### Add existing accounts

As an organization owner or administrator, choose **Add accounts**.
Instance administrators can browse all accounts. Other managers look up
the exact verified email. Check the issuer and account ID if two accounts
share an address. Select one or more accounts and choose **Add selected**.
Scena applies the whole batch together and preserves existing roles.

Scena adds accounts as members. To promote someone to administrator,
choose **Edit**, change **Organization role** and save. Only owners can
assign or change an owner role. Scena protects the last owner.
Instance administration alone gives no organization role.

### Invite someone

As an instance administrator, choose **Invite someone**. Enter the email
address and sign-in provider. Choose the scope before creating the link.

| Intended access | What to choose |
| --- | --- |
| Sign in only | Choose **Instance only**. |
| Sign in and join Product | Select Product. You must administer the instance and own or administer Product. Scena checks both permissions at creation and acceptance. |
| Review one artifact | From the review's **Share**, invite the reviewer with the intended role. If you manage the review and administer the instance, you can include sign-in access. |

Create the invitation and copy the one-time link. Share it privately with
the recipient. Sign-in invitations require the matching provider and
verified address, expire after seven days and can be revoked before use.
A review invitation grants no membership. For requests that need approval,
verify the account and role in **Requests**.

An instance administrator can choose **Set as default** for an organization.
This preselects it only for senders who can add members there. They can
choose another eligible organization or **Instance only**. Changing or
clearing the default leaves outstanding invitations unchanged. When the
verified recipient accepts an organization invitation, Scena adds them as
a member and preserves any existing role.

### Join on Google Workspace sign-in

Only an organization owner can enable automatic membership. Before saving,
check the work already shared with this organization. Ask authors who may
gain a second membership to [set a publishing destination](https://scena.hypolabs.co/docs/publishing/#publish-a-new-review)
in their scripts.

1. Under **Automatic membership**, choose **Configure rule**. Turn on the
   Google Workspace rule and enter one exact domain, such as `example.org`.
2. Confirm the organization and choose **Save rule**. Existing sessions
   stay as they are. To add someone immediately, use **Add accounts**.
3. Have a matching account sign in again through Google. Check its role
   and open an organization-shared review. Verify that an account outside
   the domain still needs a separate grant.

After the instance admits the account, Scena checks Google's verified
`hd` claim at each new browser or CLI sign-in. An email suffix alone
cannot qualify. A rule for `example.org` excludes `team.example.org`.
For CLI login, the rule applies when the CLI exchanges the code for a
credential. An abandoned login adds nobody.

An account can join several matching organizations in one sign-in.
This includes existing accounts and recipients of instance-only or review
invitations. Existing roles stay intact. Scena skips organizations that
previously removed the account.

### Stop automatic joins or remove members

Changing or disabling a rule stops future joins under the old rule.
Current members keep access. Choose **Review automatic members**, select
the accounts to remove and confirm **Remove selected**. If a selected
membership changed role, became manual or came from another domain,
Scena cancels the batch. Refresh the list and check the selection again.

To remove one member, choose **Edit** and **Remove from organization**,
or run `scena org remove-member "$ORG_ID" "$USER_ID"`. Both paths block
future automatic joins for this account in this organization and revoke
pending invitations to it for the same issuer and verified address.
Direct grants and other memberships remain. To restore membership,
add the account again or send a new organization invitation.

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
scena review list --remote "$APP_URL"
scena review export "$REVIEW_ID" --output review.html --remote "$APP_URL"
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

For the first upgrade from v0.16.1 to a release with migration 010,
follow the [organization membership upgrade procedure](howto-harden.md#upgrade-to-organization-membership).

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

Before stopping the trusted server, pause new transfers. Ask each author to
check the original local profile. For a paused upload, use **Retry transfer**
or **Cancel**. Wait for the local review to show the hosted destination or
become editable again. After the switch to authenticated hosting, the local
profile can no longer complete or cancel a pending trusted transfer, even
if the server URL stays the same.

Stop the trusted server before conversion. Back up the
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
Restore revokes pending invitations, browser and CLI sessions, automation
credentials and preview tickets. It also withdraws public links. Users sign
in again. Reissue invitations and links as needed. To rehearse rollback,
use the pre-migration snapshot and old binary in an isolated environment.

## Diagnose an installation

| Symptom | Check |
| --- | --- |
| Scena exits before it listens | Check the JSON configuration, secret permissions, OIDC discovery and HTTPS trust. Read `docker compose logs scena`. |
| Callback reports a redirect error | Compare the configured HTTPS hostname, path and provider ID with the registered URI character by character. |
| App loads and the frame stays blank | Test the preview name and certificate from the browser. Check proxy routing and the reviewer's effective access. |
| A signed-in user sees an access gate | Confirm the review ID, organization role, named grant and request status. |
| CLI sign-in waits | Check that the browser can reach the loopback URL printed by the sign-in flow and that the intended profile is active. |
| Updates arrive late | Keep the review event stream open at the proxy. Check browser connectivity and the active session. |
| Schema migration fails during an upgrade | Check the startup log, selected database and permissions. Follow the [rollback procedure](howto-harden.md#roll-back-after-migration) if needed. |

Use a pilot volume before migrating a live installation.
