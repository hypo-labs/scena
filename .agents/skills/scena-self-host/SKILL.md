---
name: scena-self-host
description: Set up, diagnose, upgrade, or recover a private or authenticated Scena server with Compose, Portainer, or Fly.io and a separate preview origin.
---

# Run a Scena instance

Use the installed CLI as the source of truth. Run `scena --version` and
`scena hosted setup --help`. If setup is missing, install the current CLI with the [installer](https://github.com/hypo-labs/scena#get-started). For other platforms, use the
[deployment guides](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-self-host.md).

## Inspect first

Identify the deployment platform and check disk space where the service stores
data. Check whether this is a new installation, maintenance, or recovery. For
local or temporary shares, use the Scena skill’s first-review guide.

## Check access and storage

- Confirm the audience, both network routes and the VPN or firewall policy.
  A successful doctor check only describes this client's route.
- Check service ownership and data permissions before upgrading.
  Keep credentials out of chat and logs.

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
Use the same console and data directory for bootstrap, backup and restore.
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

Set `SCENA_REMOTE` to the app URL. Use `scena auth login` and
`scena auth status`. For a new organization only, run
`scena hosted first-review --create-organization Product`. For an existing
one, use `scena org list` and `scena hosted first-review --organization "$ORG_ID"`.
Open the printed URL. Repeat the remote doctor command with `--review "$REVIEW_ID"`
to test event streaming. This sends the CLI credential to the app origin.
For issuer discovery, repeat the remote check without `--review` inside the
server container. Add `--auth-config /config/auth.json` for Compose and
Portainer or `--auth-config /mnt/scena/config/auth.json` on Fly.io. The
probe needs the configured secret and CA. Keep them on the server. Have another account comment and
verify delivery without a reload. Revoke the grant and verify the open tab.

## Maintain and recover

For recovery alone, identify the instance and use the restore procedure for
the version that made the backup. Verify the recovered service before routing
traffic to it.

1. **Identify the running instance.** Record both URLs, access mode, running
   version, current image digest or build ID, and the data mount. Find the
   configuration used to deploy it. For Compose, recover the project name,
   working directory and ordered file list from the running container's labels
   or deployment records. For other platforms, identify the stack, app or
   service that owns the data. If several instances match, use their URLs and
   versions to ask which one to upgrade before interrupting any service. Check
   both origins and pick an existing review to compare after the upgrade.
2. **Choose the upgrade and backup path.** Read the release notes for the target
   version. For published images, use the digest in the matching hosting archive.
   For custom deployments, use the build or image the operator approved.
   Use the guide for the existing deployment. [Private or manual Docker](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-harden.md#back-up-before-an-upgrade) ·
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
   controls to change the image or build. Keep the data mount, access mode and
   both URLs. Prepare the image before the interruption if the platform allows
   it. Schedule the restart within the authorized maintenance window. Use
   `scena update` for the local CLI.
5. **Verify the live instance or recover it.** Confirm the new version and
   original data mount. From the client network, use a matching CLI to check
   both origins with `scena hosted doctor` where supported. If you selected a
   review, load its preview and check the discussion. For authenticated
   hosting, confirm access and test the review event stream with `--review`
   when a CLI login is available. If recovery is needed, stop the failed
   deployment and bring up the previous build from a fresh restore on separate
   storage. Preserve the original volume and account for writes made after
   the snapshot before switching traffic.

Report the deployed version, endpoints, backup location, checks and any gaps.
State when the only backup copy is on the server. Keep credentials and review
content out of the report.
