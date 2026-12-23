# Run Scena in a Portainer stack

Use a Docker Standalone environment and an existing HTTPS reverse proxy
on the same Docker host. The proxy and Scena share a Docker network. Two
DNS names, one for the app and one for isolated previews, point to the
proxy. SQLite stays in a private directory on the Docker host.

The stack starts in Docker Standalone with Docker Compose and Keycloak.
Both hostnames pass readiness checks after a restart. This recipe still
needs a deployment test through the Portainer interface.

## Generate a stack

Choose a release that includes `scena-hosting-vX.Y.Z.tar.gz`. If your
release lacks that archive, [build from a checkout](howto-self-host.md#build-from-a-checkout)
and replace `"$(cat SCENA_IMAGE)"` below with the image reference available
to your host. Skip the archive download in that case.

Download the hosting archive and matching CLI from the
[Scena release](https://github.com/hypo-labs/scena/releases). From the
extracted directory, replace the sample values and run the wizard.

```sh
scena hosted setup --target portainer --proxy-network ingress \
  --app reviews.example.org --preview preview.example.org \
  --issuer https://sso.example.org --client-id YOUR_CLIENT_ID \
  --image "$(cat SCENA_IMAGE)" --output scena-portainer
cd scena-portainer
```

Register the printed callback and save the secret in the indicated file
with mode 0600. Transfer the directory privately to the Docker host if
needed. Run the next commands inside that directory. For Google, replace
both occurrences of `oidc-client-secret` with `google-client-secret`.
If you used `--ca-file`, install `secrets/issuer-ca.pem` in
`/srv/scena/secrets/` with the same ownership and permissions.

## Prepare the Docker host

Run these commands on the Docker host that Portainer manages. The
[stack](../../deploy/portainer/compose.yaml) uses absolute host paths.
Update the bind sources in the stack if you use a different directory.

If you prepare the files manually, follow the [OIDC setup guide](howto-authenticated-hosting.md#configure-dns-tls-and-sign-in).
Use absolute paths under `/secrets` for files in the container.

```sh
sudo install -d -m 0700 -o 568 -g 568 /srv/scena/data /srv/scena/config /srv/scena/secrets
sudo install -m 0400 -o 568 -g 568 ./auth.json /srv/scena/config/auth.json
sudo install -m 0400 -o 568 -g 568 ./secrets/oidc-client-secret /srv/scena/secrets/oidc-client-secret
```

## Deploy the stack

1. Use `compose.yaml` and `.env` from the generated directory. If you
   configured the stack manually, use `deploy/portainer/compose.yaml`
   from the archive and the variables below.
2. In Portainer, select the Docker Standalone environment. Open **Stacks**
   and choose **Add stack**. Set the name to `scena`.
3. Paste the stack into the **Web editor**. Load the generated `.env`
   or enter the variables manually. Keep the secret on the Docker host.
4. Choose **Deploy the stack**. Check that the container becomes healthy.
   Inspect the container logs if it exits or stays unhealthy.
   [Portainer stack editor](https://docs.portainer.io/user/docker/stacks/add)

| Variable | Value |
| --- | --- |
| `SCENA_IMAGE` | The full image reference in the release archive's `SCENA_IMAGE` file. |
| `SCENA_PUBLIC_URL` | The HTTPS app origin, such as `https://reviews.example.org`. |
| `SCENA_PREVIEW_ORIGIN` | The distinct HTTPS preview origin, such as `https://preview.example.org`. |
| `SCENA_PROXY_NETWORK` | The existing Docker network that the proxy uses. |

## Route both hostnames

Use the same upstream, `http://scena:8787`, for both hosts. Preserve the
original Host header and terminate TLS for both names at the proxy. Keep
port 8787 private. For server-sent events (SSE), disable response buffering
and allow long-lived requests.

For Caddy on the shared Docker network, both sites can use one block.
Caddy preserves the Host header for this HTTP upstream and streams SSE
responses. [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```caddyfile
reviews.example.org, preview.example.org {
	reverse_proxy http://scena:8787
}
```

Verify both names from the author's computer.

```sh
curl -fsS https://reviews.example.org/healthz
curl -fsS https://preview.example.org/healthz
scena hosted doctor --public-url https://reviews.example.org \
  --preview-origin https://preview.example.org --json
```

## Bootstrap the administrator

In Portainer, open the Scena container's
**Console** and connect using `/bin/sh` as user `scena`. Run the following.

```sh
scena hosted bootstrap --data-dir /data
```

Enter the one-time credential at `https://reviews.example.org/auth/bootstrap`
in your browser. Sign in as the administrator, then connect your local CLI.

```sh
APP_URL=https://reviews.example.org
scena auth login --remote "$APP_URL"
scena auth status --remote "$APP_URL"
```

Follow the
[CLI and review walkthrough](howto-authenticated-hosting.md#bootstrap-and-share-a-review)
to create an organization and publish an artifact.
Open the review in two browser sessions and confirm a new comment arrives
without a reload. The review event stream should return `text/event-stream`
and stay open in the browser's Network panel.

## Upgrade and recover

These examples use the default SQLite volume. If your instance uses
[PostgreSQL](howto-postgres.md#back-up-and-restore), follow its recovery
procedure. For external artifact bytes, [back up both stores](howto-artifact-storage.md#back-up-and-restore).

Take a SQLite snapshot before updating `SCENA_IMAGE` in the stack. Run these
commands on the Docker host with the current release archive. Use a fresh
filename for each snapshot and a fresh directory for each restore.

```sh
SCENA_IMAGE=$(cat ./SCENA_IMAGE)
SCENA_SNAPSHOT="scena-$(date -u +%Y%m%dT%H%M%SZ).sqlite3"
sudo install -d -m 0700 -o 568 -g 568 /srv/scena/backups
docker run --rm --entrypoint scena \
  --mount type=bind,src=/srv/scena/data,dst=/data \
  --mount type=bind,src=/srv/scena/backups,dst=/backups \
  "$SCENA_IMAGE" hosted backup --data-dir /data --backup "/backups/$SCENA_SNAPSHOT"

sudo install -d -m 0700 -o 568 -g 568 /srv/scena/restore
docker run --rm --entrypoint scena \
  --mount type=bind,src=/srv/scena/restore,dst=/data \
  --mount type=bind,src=/srv/scena/backups,dst=/backups,readonly \
  "$SCENA_IMAGE" hosted restore --data-dir /data --backup "/backups/$SCENA_SNAPSHOT"
```

Copy snapshots to protected storage off the Docker host. Keep a protected
copy of the auth configuration and secret files separately. Complete the
[restore rehearsal](howto-authenticated-hosting.md#upgrade-back-up-or-restore)
on an isolated instance before changing production routing.
