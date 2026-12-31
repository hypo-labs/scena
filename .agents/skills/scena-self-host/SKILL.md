---
name: scena-self-host
description: Create an instance theme, set up, diagnose, upgrade, or recover a private or authenticated Scena server, including ephemeral hosts and external artifact storage.
---

# Run a Scena instance

Use the installed CLI as the source of truth. Run `scena --version` and
`scena hosted setup --help`. If setup is missing, install the current CLI with the [installer](https://github.com/hypo-labs/scena#get-started). For other platforms, use the
[deployment guides](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-self-host.md).

## theme

Use `scena-self-host theme` to turn approved brand inputs into one deployable
theme directory. This is a skill verb, not a CLI subcommand.

1. Inspect the server version, access mode, deployment and existing theme.
   Verify JSON support in the target release. Use its `deploy/theme/orbit`
   example and [contract](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-self-host.md#brand-a-hosted-instance).
   Preserve existing overrides. Back up the previous files and settings.
2. Collect the name, square symbol, horizontal logo, dark variants, fonts,
   palette, shape, states and elevation. Ask only for missing decisions.
   Identify inferred values. Use licensed artwork and fonts.
3. Write UTF-8 `theme.json` (16 KiB maximum). Require `name`. Set `icon`,
   `logo`, `iconDark`, `logoDark` and `css` only when needed. Dark variants
   require their base. Use regular sibling files up to 1 MiB each, square PNG
   icons and PNG or static SVG logos. Check decoded dimensions and the SVG
   restrictions in the contract. Use transparent artwork for standalone marks.
   For identity alone omit `css`. Otherwise reference `theme.css` and set
   semantic custom properties on `:root` using `light-dark()`. Cover typography,
   geometry, elevation, motion, states and destructive actions. Never add
   identity comments to a referenced stylesheet or import untrusted CSS.
   Preserve standalone legacy CSS, including inline PNG metadata, unless
   migration is requested. For migration, extract PNGs, map `icon-dark` and
   `logo-dark` to `iconDark` and `logoDark`, and remove the metadata header
   from the new stylesheet. Keep the original file for rollback.
4. Rehearse on a disposable matching server. Mount the directory read-only
   with `compose.theme.yaml` or set `SCENA_THEME_FILE` to the absolute manifest
   path. Check startup, health, browser errors, computed styles, tab title,
   image bytes, MIME types, favicon and installed app manifest. Verify that
   the preview origin returns 404 for brand assets. Without CSS, verify no
   instance stylesheet request and unchanged security policies. Recheck
   image URLs after a restart in the same browser profile.
   Exercise sign-in, Home, administration, review, canvas, slides, embeds,
   menus, dialogs and public sharing on desktop and touch. Test automatic,
   light and dark modes, long names, focus and untouched authored content.
   Check text contrast (4.5:1) and essential indicators (3:1) at rest, on
   hover, pressed, selected, disabled and destructive states. Unset the
   variable and restart to verify defaults. Rehearse restoring the old theme.
5. Return the files, deployment diff, screenshots, checks and untested paths.
   Apply to a live server only within the authorized scope. Preserve storage,
   URLs and access settings.

## Inspect first

Identify the deployment platform and check disk space where the service stores
data. Check whether this is a new installation, maintenance, or recovery. For
local or temporary shares, use the Scena skill’s first-review guide.

## Check access and storage

- Confirm the audience, both network routes and the VPN or firewall policy.
  A successful doctor check only describes this client's route.
- Check service ownership and data permissions before upgrading.
  Keep credentials out of chat and logs.

## Choose hosted storage

Choose the database and artifact storage separately. Use SQLite on a durable
volume for a single Docker host. Use a dedicated PostgreSQL database for a
replaceable Docker container or Kubernetes pod. Set one of
`SCENA_DATABASE_URL` or `SCENA_DATABASE_URL_FILE` in the server environment.
An explicit `--data-dir` selects SQLite and conflicts with either variable.
Use a direct PostgreSQL connection or a session pool. Run one serving
instance. Use a Kubernetes Deployment with one replica and `Recreate`.
Keep its database outside the disposable namespace. The
[PostgreSQL guide](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-postgres.md)
includes Docker and Kubernetes examples.

Set `SCENA_ARTIFACT_STORAGE` to one of these values on hosted servers.
It works with either database and in both access modes.

| Value | Settings and durable storage |
| --- | --- |
| `database` (default) | Store HTML and PNG bytes in SQLite or PostgreSQL. |
| `filesystem` | Set `SCENA_ARTIFACT_DIR` to a persistent directory writable by Scena. Mount it for UID/GID 568 in Docker or Kubernetes. |
| `s3` | Set `SCENA_S3_BUCKET`. Use `SCENA_S3_ENDPOINT` for an S3-compatible service. Set `SCENA_S3_REGION` to the bucket's region or `auto` for R2. Use `SCENA_S3_PREFIX` to dedicate a namespace to the instance. Keep HTTPS enabled. `SCENA_S3_ALLOW_HTTP` permits a plain HTTP endpoint for isolated tests. |

Set these variables on the server container or service before starting it.
On an ephemeral host, use PostgreSQL with database or S3 artifact storage.
Filesystem storage needs its own persistent mount. Keep bucket credentials
private and scope `GetObject` and `PutObject` to the configured location.
Prefer a workload role on AWS. For static keys, mount `AWS_ACCESS_KEY_ID_FILE`
and `AWS_SECRET_ACCESS_KEY_FILE` as read-only secrets. Use
`AWS_SESSION_TOKEN_FILE` for temporary credentials. R2 uses
`https://ACCOUNT_ID.r2.cloudflarestorage.com` as the endpoint.
Agents keep editing the local HTML and publishing through Scena.
Only the server needs access to the store.

External storage holds new HTML revisions, canvas images, and screenshot
context. Existing inline bytes stay readable. Scena pins the external
location on the first committed external write. Preserve it on restart.

Keep the server stopped during recovery. Configure the restored
database and artifact store, then run `scena hosted verify-artifacts`. Add
`--data-dir` for SQLite. If the restored location differs, copy the objects
first and pass `--adopt-location` to verify them and update the pin.
The [artifact storage guide](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-artifact-storage.md)
covers deployment, limits, and recovery. Keep the database and artifact
store from the same backup point. Restore both before opening the recovered
instance. Verify an older revision, a new revision, a canvas PNG, and an
attached screenshot. Keep the editable source in its original workspace.

## Set up a server on a trusted network

Confirm a private IPv4 address on the Docker host. Tell the operator that
anyone who can reach the HTTP service can read, publish, edit, and download all
reviews. Keep both published ports inside the trusted LAN or VPN. Get the
operator’s agreement before passing `--accept-full-access`.

Run on the Docker host. Add `--dry-run` for the plan. Set `--app-port` and
`--preview-port` if the default ports are in use.

```sh
scena hosted setup --headless --private-ip "$PRIVATE_IP" --accept-full-access \
  --output "$NEW_DIR" --deploy --json
```

With matching v0.6.1 or newer binaries, run
`scena hosted doctor --private-ip "$PRIVATE_IP" --json` from the client
network. Supply custom ports when applicable. Check that the app opens. Publish the built-in sample
with `scena start --remote "$APP_URL" --headless --json` or add the operator’s
HTML path. Open the review and verify that the preview loads and accepts a
comment. Return the URL and the saved deployment directory. If startup fails,
check the Compose project in the saved directory and recover it there.

## Prepare an authenticated instance

Confirm the proxy and two distinct HTTPS names. A provider can assign these
names when the operator has no domain of their own. Use `scena hosted setup`
for the terminal wizard. Run the headless flow yourself from an agent shell.

1. Preview the deployment. Use hostnames without schemes. Google uses `https://accounts.google.com`.
   Add `--external-proxy` for an existing proxy on the host. For Caddy,
   choose a local interface with `--bind-ip`. Use `--ca-file` for a private
   issuer and `--image` for a trusted local build or a release digest.
   For Portainer use `--target portainer --proxy-network "$NETWORK"`.
   For Fly.io use `--target fly --fly-app "$FLY_APP" --region "$REGION"`.
   Follow the corresponding deployment guide after generation. These
   targets only write files.

   ```sh
   scena hosted setup --headless --app "$APP_HOST" --preview "$PREVIEW_HOST" \
     --issuer "$ISSUER" --client-id "$CLIENT_ID" --output "$NEW_DIR" --dry-run --json
   ```

2. Show the callback from the plan. The operator registers the web client.
   If authorized to start local Compose, repeat without `--dry-run` and add
   `--deploy --secret-file "$PRIVATE_FILE"`. The operator must own that
   file and restrict it to mode 0600. Wait for readiness, then verify.
   Otherwise generate files without `--dry-run`. The operator writes
   the secret directly to the indicated file. Never request its value in chat,
   print the environment or capture login codes in logs.
3. Follow the generated permission steps. The image runs as 568:568. Point
   both names at the proxy. Preserve Host and stream events without buffering.
   Caddy binds to loopback until the operator chooses a reachable interface.
4. For manual Compose deployment, run `docker compose config --quiet` and
   `docker compose up -d --pull missing --wait` in the generated directory.
   Check `docker compose ps`. Keep port 8787 private.

## Verify the first authenticated review

Run server checks as the service user. For Compose, use
`docker compose exec -T scena scena hosted doctor --data-dir /data --json`.
For Portainer, run `scena hosted doctor --data-dir /data --json` in the
container console. For Fly.io, run it over SSH with `--data-dir /mnt/scena/data`.
Use the same console and data directory for SQLite bootstrap, backup and
restore. On PostgreSQL, omit `--data-dir` and use the server's database
environment for doctor and bootstrap. Use PostgreSQL tools for database
backup and restore.
The Compose examples below apply only to Compose projects.

From the client network run `scena hosted doctor --public-url "https://$APP_HOST" --preview-origin "https://$PREVIEW_HOST" --json`.
Report failed checks with their suggested fixes. Check DNS, TLS, and Host
routing when the container is healthy but the remote checks fail.

For an unassigned administrator on Compose, issue the code only after the
operator signs in. In the project directory, send it straight to an
operator-only file. Never echo it or include it in tool output.

```sh
umask 077
code_file=$(mktemp)
docker compose exec -T scena scena hosted bootstrap --data-dir /data > "$code_file"
printf '%s\n' "$code_file"
```

Tell the operator where to read the code privately and enter it at
`/auth/bootstrap`. Delete the temporary file after use. Skip this step
if an administrator already exists.

Set `APP_URL` to the app URL. Use `scena auth login --remote "$APP_URL"` and
`scena auth status --remote "$APP_URL"`. For a new organization only, run
`scena hosted first-review --remote "$APP_URL" --create-organization Product`.
For an existing one, use `scena org list --remote "$APP_URL"` and
`scena hosted first-review --remote "$APP_URL" --organization "$ORG_ID"`.
Offer to save the server with `scena default set --remote "$APP_URL"` if the
operator has no default. Save or replace an existing choice only on request.
Open the printed URL. Repeat the remote doctor command with `--review "$REVIEW_ID"`
to test event streaming. This sends the CLI credential to the app origin.
For issuer discovery, repeat the remote check without `--review` inside the
server container. Add `--auth-config /config/auth.json` for Compose and
Portainer or `--auth-config /mnt/scena/config/auth.json` on Fly.io. The
probe needs the configured secret and CA. Keep them on the server. Have another account comment and
verify delivery without a reload. Revoke the grant and verify the open tab.

## Maintain and recover

### Upgrade from v0.16.1 to migration 010

Check the target release notes for [organization membership](https://scena.hypolabs.co/docs/operations/#upgrade-to-organization-membership).
Use `docs/misc/howto-harden.md` in the matching hosting archive. Include
these checks in the deployment procedure below.

- Pause writes before the rollback snapshot. Keep the previous image,
  database backup and matching filesystem or S3 bytes. Rehearse on isolated
  storage. Run PostgreSQL cleanup only on a restored copy.
- Keep the Google client, callback, secrets and instance sign-in policy.
  Stop the old server before starting its replacement. Scena applies
  migration 010 at startup on authenticated SQLite hosts and on PostgreSQL.
  PostgreSQL advances from schema 8 to 10. Skip bootstrap and `scena hosted migrate`.
  If migration fails, inspect the startup log. Never downgrade in place.
- Compare a member and a nonmember before and after the upgrade. Check roles,
  shared reviews, canvases and direct grants. Existing memberships count as
  manual. Pending invitations keep their scope on upgrade. Restore revokes
  them. Verify that no default organization or automatic rule is set.
- Treat [membership changes](https://scena.hypolabs.co/docs/authenticated-hosting/#manage-organization-membership)
  as a separate operator decision. Owners and organization administrators
  can add selected existing accounts in bulk. Including an organization
  in a sign-in invitation also requires instance administration. An owner
  can opt in to automatic joins for an exact Google Workspace `hd` claim
  at the next completed sign-in. Before adding a second membership, run
  `scena org list` and check that scripts pass `--organization ID` to
  `scena publish`. The invitation default never chooses the publishing destination.

### Deployment and recovery procedure

For recovery alone, identify the instance and use the restore procedure for
the version that made the backup. Verify the recovered service before routing
traffic to it.

1. **Identify the running instance.** Record both URLs, access mode, running
   version, current image digest or build ID, database, and artifact location.
   Find the configuration used to deploy it. For Compose, recover the project name,
   working directory and ordered file list from the running container's labels
   or deployment records. For other platforms, identify the stack, app or
   service that owns the data. If several instances match, use their URLs and
   versions to ask which one to upgrade before interrupting any service. Check
   both origins and pick an existing review to compare after the upgrade.
2. **Choose the upgrade and backup path.** Read the release notes for the target
   version. For published images, use the digest in the matching hosting archive.
   For custom deployments, use the build or image the operator approved.
   For PostgreSQL, use [database backup and credential cleanup](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-postgres.md#back-up-and-restore).
   For filesystem or S3, use [paired database and artifact recovery](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-artifact-storage.md#back-up-and-restore).
   For SQLite, use the guide for the existing deployment. [Private or manual Docker](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-harden.md#back-up-before-an-upgrade) ·
   [Authenticated Compose](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-authenticated-hosting.md#upgrade-back-up-or-restore) ·
   [Portainer](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-portainer.md#upgrade-and-recover) ·
   [Fly.io](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-fly.md#upgrade-and-recover).
   For other service managers, use their existing deployment and storage
   procedures.
3. **Verify recovery before deploying.** Use the running version's backup tools.
   Private-network servers on v0.6.0 or earlier require an offline volume copy.
   If the platform needs an offline backup, include that interruption in the
   maintenance window. Store the backup on durable, protected storage and use
   an approved off-host destination if available. Keep auth configuration and
   secrets separately. Restore into empty, isolated storage and start the
   target build on that copy. Check a known review and its discussion if
   present. Test sign-in when the isolated instance has its own provider
   configuration. An authenticated restore revokes sessions and credentials.
4. **Update the existing deployment.** Use its original definition and platform
   controls to change the image or build. Preserve the database, artifact
   location, access mode, and both URLs. Prepare the image before the
   interruption if the platform allows it. Schedule the restart within the
   authorized maintenance window. Use
   `scena update` for the local CLI.
5. **Verify the live instance or recover it.** Confirm the new version and
   original storage configuration. From the client network, use a matching
   CLI to check both origins with `scena hosted doctor` where supported. If you selected a
   review, load its preview and check the discussion. Open a canvas image
   and screenshot when external artifact storage is enabled. For authenticated
   hosting, confirm access and test the review event stream with `--review`
   when a CLI login is available. If recovery is needed, stop the failed
   deployment and bring up the previous build from a fresh restore on separate
   storage. Preserve the original volume and account for writes made after
   the snapshot before switching traffic.

Report the deployed version, endpoints, backup location, checks and any gaps.
State when the only backup copy is on the server. Keep credentials and review
content out of the report.
