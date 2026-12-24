# Maintain a hosted instance

Choose who can read the most sensitive review before you decide where to run
Scena. For a single review, a named guest invite can be enough. For a whole
server, choose the access policy first.

| Who should have access? | Deployment | What to verify |
| --- | --- | --- |
| Everyone who can reach the service may read and edit everything | [Trusted private IP](howto-hosted-review.md) | Both HTTP ports stay on a trusted network. |
| Only specific accounts, even inside a VPN | [Authenticated hosting](howto-authenticated-hosting.md) | Both HTTPS names work. An unapproved account cannot read a private review. |
| People on the internet | Authenticated hosting | Keep the application port behind the proxy. Publish only approved revisions for anonymous readers. |

## Check the network from a reader's device

For private hosting, use the server's stable IPv4 address. Check VPN access
rules and the host firewall for **both** ports. A private IP alone does not
identify the reader. Docker can route published ports across interfaces
when IP forwarding is enabled. Check the [Docker networking guidance](https://docs.docker.com/engine/network/port-publishing/)
and [Tailscale access policy](https://tailscale.com/kb/1018/acls) if you use them.

Run one of these checks with Scena v0.6.1 or later. Replace the example
addresses with your own. Use a matching server version. For custom private ports, add `--app-port` and
`--preview-port`.

```sh
scena hosted doctor --private-ip 192.168.1.20 --json
```

```sh
scena hosted doctor --public-url https://scena.example.com \
  --preview-origin https://preview.example.com --json
```

A successful check covers the route from this device. It cannot tell you
which other networks can reach the server. Check your access rules separately.
For HTTPS, keep the two hostnames distinct and preserve the original Host
header. Keep credentials on the app host. Use an ordinary account to confirm
that the reader can open the intended review and post a comment if allowed.

## Protect credentials and files

- Run Scena as the service account. The official image uses UID and GID 568.
  Keep the data directory accessible only to its owner. Check the existing
  owner and mount before changing permissions. Before upgrading, confirm
  that the service account owns the data directory and `reviews.sqlite3`.
  Other users must have no write access to the directory and no access to
  the database file. Use modes `0700` and `0600` respectively. Stop the
  server and back up the volume before any repair.
- Keep the OIDC secret in an owner-only file with mode `0600`. Store it
  separately from the database backup. Keep bootstrap codes, author links,
  tokens and private review content out of chat, logs and build artifacts.
- Give each automation job the minimum role on one review and an expiration.
  [Revoke its credential](howto-authenticated-hosting.md) when the job ends.
- Verify [release provenance](https://scena.hypolabs.co/docs/install/#verify-the-release-workflow) before installing on a server.
  The hosting archive records the published image digest in `SCENA_IMAGE`.

## Record the running configuration

Plan a maintenance window before changing the server. Record the database
and artifact backend. For filesystem or S3, also record the pinned location
and use the [paired recovery procedure](howto-artifact-storage.md#back-up-and-restore).
Keep the image reference, OIDC configuration, and author source files separately.

For a [private-IP Compose deployment](howto-hosted-review.md), keep a copy of
`compose.yaml`. It contains the image reference, project name, and both
URLs. In the project directory, use `docker compose ps` to find the
container. Get its named volume by inspecting the `/data` mount.

```sh
container=$(docker compose ps -q scena)
docker inspect --format '{{.Image}}' "$container"
docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$container"
```

For the manual Docker example, the container is `scena-hosted` and the
volume is `scena-data`. Save any reverse proxy configuration separately.

## Back up before an upgrade

The commands below back up SQLite. For PostgreSQL, see
[PostgreSQL backup and restore](howto-postgres.md#back-up-and-restore).
For external artifact storage, follow the [paired database and artifact backup](howto-artifact-storage.md#back-up-and-restore) procedure.

Keep the Compose project, original image digest and volume name. A restart
test checks persistence. A recovery test needs a separate copy of the data.

For Compose, work in the original project directory and run
`container=$(docker compose ps -q scena)`. For the manual Docker example,
run `container=scena-hosted` instead. Confirm the target with
`docker inspect --format '{{.Name}} {{.Image}}' "$container"` before you
stop or copy anything. Keep this shell open throughout the rehearsal.

For a **private server running v0.6.0 or earlier**, the built-in backup
command only supports authenticated storage. Before changing the image, stop
writes and back up the whole volume. Run this Bash block while the service is running. It briefly stops the service.

```bash
(
  set -eu
  umask 077
  image=$(docker inspect --format '{{.Image}}' "$container")
  check=$(mktemp -d)
  docker stop "$container"
  trap 'docker start "$container"' EXIT
  docker run --rm --volumes-from "$container:ro" --entrypoint tar "$image" \
    -C /data -cf - . > "$check/volume.tar"
  tar -tf "$check/volume.tar" >/dev/null
  printf 'Volume backup saved in %s, original image %s\n' "$check" "$image"
)
```

Restore this archive to a new volume using the original image. Set `ARCHIVE`
to the absolute path of the saved tar file and `IMAGE` to the original image
ID. Keep the new volume name for the rehearsal below. Keep a protected copy off the host.

```sh
RECOVERY=$(docker volume create)
docker run --rm -i -v "$RECOVERY:/data" --entrypoint tar "$IMAGE" \
  -C /data -xf - < "$ARCHIVE"
```

For **v0.6.1 or later**, use a matching CLI and server. The following
commands take a SQLite snapshot of a running private or authenticated
Docker server. Run each step in order and stop if a command fails.

```sh
umask 077
CHECK=$(mktemp -d)
SNAP=$(docker exec "$container" mktemp -d)/scena.sqlite3
docker exec "$container" scena hosted backup --data-dir /data --backup "$SNAP"
docker cp "$container:$SNAP" "$CHECK/scena.sqlite3"
chmod 0600 "$CHECK/scena.sqlite3"
scena hosted doctor --backup "$CHECK/scena.sqlite3"
docker exec "$container" rm -- "$SNAP"
```

Copy the verified backup to protected storage outside the host. Store the
author's source files separately. To rehearse recovery, use a new volume.
The container reads the snapshot from standard input. Set `IMAGE` to the
matching image ID from the running container.

```sh
IMAGE=$(docker inspect --format '{{.Image}}' "$container")
RECOVERY=$(docker volume create)
docker run --rm -i -v "$RECOVERY:/data" --entrypoint sh "$IMAGE" -ec '
  umask 077
  check=$(mktemp -d)
  cat > "$check/scena.sqlite3"
  scena hosted restore --data-dir /data --backup "$check/scena.sqlite3"
  scena hosted doctor --data-dir /data
' < "$CHECK/scena.sqlite3"
```

## Rehearse recovery

For **private storage only**, start the restored copy on unused loopback
ports. Keep the original server and its volume separate.

```sh
test_server=$(docker run -d --rm -v "$RECOVERY:/data" \
  -p 127.0.0.1:28787:8787 -p 127.0.0.1:28788:8787 \
  -e SCENA_PUBLIC_URL=http://127.0.0.1:28787 \
  -e SCENA_PREVIEW_ORIGIN=http://127.0.0.1:28788 "$IMAGE")
curl --retry 5 --retry-connrefused -fsS http://127.0.0.1:28787/healthz
scena --remote http://127.0.0.1:28787 list
```

With matching v0.6.1 or newer binaries, also run
`scena hosted doctor --private-ip 127.0.0.1 --app-port 28787 --preview-port 28788`. Open a known review on
the restored app, compare the HTML and read an existing comment. Stop only
the test container with `docker stop "$test_server"`. Keep the original
volume and backup until you verify the upgrade.

For **authenticated storage**, use a separate [authenticated instance](howto-authenticated-hosting.md)
with its own HTTPS names and provider configuration. Sign in again after
restore. Check a known review and comment, then confirm old sessions and
automation credentials no longer work. Restoring preserves the access mode.

## Upgrade to organization membership

Use this procedure when upgrading from v0.16.1 to a release that includes
migration 010. Check the target release notes and download the matching
`scena-hosting-vX.Y.Z.tar.gz`. Verify its checksum against `SHA256SUMS`.
The archive includes this guide in `docs/misc/howto-harden.md` and the
pinned image reference in `SCENA_IMAGE`.

On authenticated hosts, keep your Google or other OIDC client, callback URL,
scopes and secrets unchanged. Leave the instance sign-in policy in place.

### Prepare a rollback point

1. Record the running version and image digest. On an authenticated host,
   pick a member and an account outside the organization. Check which reviews
   and canvases each can open. Record their roles and any pending invitation
   scopes without copying invitation links.
2. Pause incoming traffic and jobs. Let writes finish before taking the
   rollback snapshot. Use the running version's [SQLite backup](#back-up-before-an-upgrade)
   or a [PostgreSQL backup](howto-postgres.md#back-up-and-restore). If you use
   filesystem or S3 storage, [back up the matching artifact bytes](howto-artifact-storage.md#back-up-and-restore)
   while writes remain paused. Keep the previous image and a protected copy
   of the backup off the host.
3. [Rehearse recovery](#rehearse-recovery) on separate storage. For PostgreSQL,
   run the matching [cleanup script](howto-postgres.md#invalidate-restored-credentials-and-links)
   only on the restored copy. Verify external bytes with
   `scena hosted verify-artifacts` before starting the copy. Add
   `--data-dir "$RESTORED_DATA_DIR"` for SQLite. Test the target release
   there, restart it and repeat the access checks.

### Replace the server and check access

Stop the old server. [Update the image](#update-the-server) in the existing
deployment and start one server against the original database and artifact
store. Keep both URLs and the hosting mode. Skip bootstrap.
Reserve `scena hosted migrate` for converting a trusted SQLite instance to
authenticated hosting.

Scena applies migration 010 once at startup. Authenticated SQLite hosts
detect the installed tables and check the required columns. PostgreSQL
advances from schema 8 to 11 in both hosting modes. Schema 11 adds receipts
for canvas creation and HTML imports. If migration fails,
the transaction rolls back and startup stops. Check the server log and the
database target before retrying. Leave the schema and version marker alone.

Check both origins with a matching CLI and `scena hosted doctor`.
Open a known revision, comment and canvas. Before reopening traffic on
an authenticated host, compare the two accounts with your earlier checks.

- Existing accounts keep their status. Scena marks existing memberships
  as manual and preserves roles, direct grants and organization audiences.
  Recorded removals still block automatic joins unless someone restored
  the membership.
- No default organization or automatic membership rule exists after the
  upgrade, even with one organization and a Google Workspace sign-in domain.
  An account without a membership stays outside the organization.
- Pending invitations keep their original scope. A sign-in link issued by
  v0.16.1 still grants sign-in alone. A review invitation still applies to
  its review. Older clients that omit the organization keep this behavior.

If you want to [add accounts or enable automatic membership](howto-authenticated-hosting.md#manage-organization-membership),
check publishing scripts first. When an account joins a second organization,
new reviews require an explicit destination. Run `scena org list` and pass
`--organization ID` to `scena publish`. The invitation default never selects
a publishing destination.

### Roll back after migration

Stop the replacement server and keep its storage for reconciliation.
Restore the pre-upgrade snapshot and matching bytes into separate storage.
Use the previous release's restore tools and image. Verify external bytes
before starting the old image. Never point it at the upgraded database.

SQLite restore and PostgreSQL cleanup invalidate sessions, credentials,
pending invitations and public links. Sign in again, repeat the checks
and reissue needed links. Reconcile writes made after the snapshot
before switching traffic.

## Update the server

For authenticated servers, follow the upgrade steps for
[Compose](howto-authenticated-hosting.md#upgrade-back-up-or-restore),
[Portainer](howto-portainer.md#upgrade-and-recover) or
[Fly.io](howto-fly.md#upgrade-and-recover).

For a private server, test the new image with the restored volume first.
Back up the running server. For a Compose project, change the image in the
original `compose.yaml` and run `docker compose up -d --wait` in that directory.
For a manual deployment, start the replacement with the original volume
and URLs. Check the catalog and publish a test revision. To roll back,
run the previous image with a fresh restore of its backup.

Update the CLI separately on each author's machine with `scena update`.
