# How to run a hosted Scena review

Run Scena on a home server or VPN host so teammates can comment while your
laptop is offline. Private-IP setup uses Docker Compose and the server's
stable IPv4 address. It serves HTTP without DNS, TLS, or a sign-in provider.

> Anyone who can connect can read, publish, edit, and download all reviews.
> Keep both ports on a trusted network and off the public internet. Use
> [authenticated hosting](howto-authenticated-hosting.md) for sign-in and roles.

## Requirements

- Install Scena v0.6.1 or later and Docker with Compose on the server.
  [Install the CLI](https://scena.hypolabs.co/docs/install/)
- Choose a stable private IPv4 address on the Docker host. Setup accepts
  RFC 1918 addresses, including `192.168.1.20`, and shared VPN addresses in
  `100.64.0.0/10`. Use `127.0.0.1` for a test on the server itself.
- Allow clients on the trusted network to reach both ports. The default app
  port is `8787`. The isolated HTML preview uses `8788`. Share the app URL
  with reviewers. Their browsers reach the preview port when they open a review.

## Run the wizard

On the server, run `scena hosted setup` and choose Private network. Pick
the server address with the arrow keys or type it. Review both URLs.
Run `scena hosted interfaces --json` to list addresses from a script. Press `E` to change ports, the
output directory, or whether Scena saves the files or starts the server.
Confirm that everyone who can connect can have full access.
Keep the generated directory. Its Compose project owns the SQLite volume.

## Run setup headless

Replace `192.168.1.20` with the server's address. Choose a new output directory.

```sh
scena hosted setup --headless --private-ip 192.168.1.20 \
  --accept-full-access --output scena-private --deploy
```

Remove `--deploy` to generate files without starting the server. Add
`--dry-run --json` to print the plan without writing files or contacting
Docker. Both paths still require `--accept-full-access`. If the default
ports are busy, choose two distinct ports with `--app-port` and
`--preview-port`. For a source build, pass `--image scena:local`.
[Build from a checkout](howto-self-host.md#build-from-a-checkout)

## Check from the reader network

Use the two URLs printed by setup. Confirm both listeners respond and the
preview rejects app API requests with HTTP 404.

```sh
curl -fsS http://192.168.1.20:8787/healthz
curl -fsS http://192.168.1.20:8788/healthz
curl -sS -o /dev/null -w '%{http_code}\n' http://192.168.1.20:8788/api/reviews
APP_URL=http://192.168.1.20:8787
scena start --headless --remote "$APP_URL"
```

Open the printed sample review and post a comment. Restart with
`docker compose restart` from the generated directory. Reload the link and
check that the review and comment remain. Pass your own HTML file to
`scena start --remote "$APP_URL"` for a new review. Use
`scena publish FILE --review REVIEW_ID --remote "$APP_URL"`
to update an existing review and keep its URL and threads.

If startup fails after setup writes the files, run `docker compose ps` and
`docker compose logs --tail 50` in that directory. Fix the cause and run
`docker compose up -d --wait` there to keep the original project and volume.

With v0.6.1 or later, run `scena hosted doctor --private-ip 192.168.1.20`
from a trusted device. [Back up and rehearse recovery](howto-harden.md)
before upgrading, especially from a private v0.6.0 instance.

## Build and run with Docker

For a manual deployment, run this from the root of the [Scena repository](https://github.com/hypo-labs/scena).

```sh
docker build -t scena .
```

### Loopback test (no reverse proxy)

Use `127.0.0.1` for the app origin and `localhost` for the preview origin so the browser treats them as separate origins:

```sh
docker volume create scena-data
docker run -d --name scena-hosted \
  -p 127.0.0.1:8787:8787 \
  -v scena-data:/data \
  -e SCENA_LISTEN=0.0.0.0:8787 \
  -e SCENA_DATA_DIR=/data \
  -e SCENA_PUBLIC_URL=http://127.0.0.1:8787 \
  -e SCENA_PREVIEW_ORIGIN=http://localhost:8787 \
  scena
APP_URL=http://127.0.0.1:8787
```

### Behind a reverse proxy on a private network

For an existing trusted HTTPS installation without sign-in, choose
**Existing server** in `scena start`, enter the app URL and select the private
HTTPS option. To publish a file directly, run `scena publish ./proposal.html --remote https://scena.example.lan`.
Keep the proxy private. TLS alone gives no access control.

Point both hostnames at a reverse proxy on the Docker host with certificates trusted by browsers and the CLI. Route both names to `127.0.0.1:8787`. Preserve the original `Host` and strip client-supplied `X-Forwarded-Host`, or replace it with the original host at the proxy. Forward event streams as they arrive so open reviews can refresh.

```sh
docker volume create scena-data
docker run -d --name scena-hosted \
  --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  -v scena-data:/data \
  -e SCENA_LISTEN=0.0.0.0:8787 \
  -e SCENA_DATA_DIR=/data \
  -e SCENA_PUBLIC_URL=https://scena.example.lan \
  -e SCENA_PREVIEW_ORIGIN=https://scena-preview.example.lan \
  scena
APP_URL=https://scena.example.lan
```

To use a bind mount, create the host directory first. The image runs as UID and GID 568, so set the directory owner to `568:568` and mode to `0700` before mounting it.

## Verify a manual deployment

Publish a file and open the review URL.

```sh
scena publish ./proposal.html --remote "$APP_URL" --title "Architecture proposal"
```

Post a comment, run `docker restart scena-hosted`, and reopen the link. Check that the artifact and comment are still there.

Publish another revision with the same review ID to keep the link and threads.

## Grant form submission access

Use Scena v0.13.0 or later on the server and CLI. Use
HTTPS for submission links and processor tokens. Keep both origins private.

Run these commands in the deployed container or as the service account.
Set `REVIEW_ID` to the published review ID, `APP` to the app origin, and
`DATA_DIR` to the server's SQLite directory. For PostgreSQL, omit
`--data-dir` and use the service's database environment.

```sh
scena hosted submissions grant "$REVIEW_ID" --access submit --ttl-days 7 \
  --data-dir "$DATA_DIR" --public-url "$APP"
scena hosted submissions grant "$REVIEW_ID" --access process --ttl-days 7 \
  --data-dir "$DATA_DIR" --public-url "$APP"
```

Give the `url` from the submit grant to the person filling out the form.
Save the `token` from the process grant in a file with mode `0600` on
the processing machine. Each grant returns a `grant_id` for revocation
and an `expires_at` timestamp in Unix seconds. Keep both credentials private.

On the processing machine, set `TOKEN_FILE` to the token file. Pass the app
origin and token file on every queue command.

```sh
scena submissions list "$REVIEW_ID" --remote "$APP" \
  --submission-token-file "$TOKEN_FILE" --json
```

To revoke either grant, run this command on the server.

```sh
scena hosted submissions revoke "$REVIEW_ID" "$GRANT_ID" --data-dir "$DATA_DIR"
```

For HTTP on a trusted private network, use a literal private IPv4 app
origin. Set `SCENA_ALLOW_INSECURE_SUBMISSIONS=1` in the service environment.
In Compose, add it to the `scena` service's `environment` and recreate the
service. Pass `--allow-insecure-submissions` when issuing each grant and on
each processor queue command. On a plain LAN this carries credentials and
responses over unencrypted HTTP.

[Confirm and process a response](https://scena.hypolabs.co/docs/delivery/#receive-form-submissions-from-a-local-review).
