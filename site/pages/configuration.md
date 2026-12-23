# Configuration

Use a local profile for desktop reviews, a remote URL for hosted client commands, and SQLite storage or a PostgreSQL database for a hosted server.

## Default destination for new reviews

Run `scena default set --local` once to open new reviews on this computer.
The next time you run `scena start checkout.html`, Scena skips the destination
picker. The setting applies across projects and local profiles for your OS account.

```sh
scena default show
scena default show --json
scena default set --local
scena default set --tailscale
scena default set --remote https://reviews.example.org
scena default set --remote https://reviews.example.org --organization <UUID>
scena default clear
```

Each `set` replaces the previous choice. Use the app origin, without credentials,
paths, queries, or fragments. A private IPv4 server can use HTTP. An organization
UUID requires HTTPS. Scena keeps sign-in credentials in the selected profile.

For a single review, pass `--local`, `--ip ADDRESS`, `--tailscale`, or `--remote URL`
to `scena start`. An explicit destination wins over `SCENA_REMOTE`, which wins over
the saved choice. An override leaves the saved choice intact. The saved organization
applies only when Scena uses the saved server.

Scena asks before sharing over Tailscale or publishing to a saved server.
Without a terminal, or with `--headless` or `--json`, only a saved local choice
can run on its own. Pass `--tailscale` or supply a server with `--remote URL` or
`SCENA_REMOTE` to authorize network access. Existing reviews, `scena open`,
`scena publish`, and canvas commands keep their own destinations.

`scena default show --json` reports the saved `destination` as `local`, `tailscale`,
`remote`, or `null`. A remote choice includes `remote` and, when set, `organization`.
Scena stores these fields under `[start]` in the same file as notification settings.
Set `SCENA_CONFIG` to override the file path. Otherwise Scena uses
`$XDG_CONFIG_HOME/scena/config.toml` when that directory is absolute, or
`$HOME/.config/scena/config.toml`.

## Local reviews

| Variable | Effect |
| --- | --- |
| `SCENA_PROFILE` | Selects the private directory for local review state. |
| `XDG_STATE_HOME` | Places the default profile at `$XDG_STATE_HOME/scena` when the value is an absolute path. |
| `SCENA_NO_BROWSER` | Suppresses desktop launch when set, like `scena open --no-browser`. |
| `NO_COLOR` | Turns off terminal color when set to a nonempty value. |

Use the same profile for the terminal, agent, and service. See [profiles](/docs/profiles/) for its default location and contents.

## Hosted service and client

Pass these flags to `scena serve` or set their environment equivalents. An explicit flag takes precedence.

| Flag | Environment variable | Effect |
| --- | --- | --- |
| `--listen` | `SCENA_LISTEN` | Binds the server to a socket address, such as `0.0.0.0:8787`. |
| `--data-dir` | `SCENA_DATA_DIR` | Selects a dedicated SQLite directory on a persistent volume. |
| Environment only | `SCENA_DATABASE_URL` or `SCENA_DATABASE_URL_FILE` | PostgreSQL connection URL or the path to a secret file containing it. Set only one. |
| `--public-url` | `SCENA_PUBLIC_URL` | Sets the app URL used by the browser and CLI. |
| `--preview-origin` | `SCENA_PREVIEW_ORIGIN` | Sets the separate origin that serves sandboxed previews. |
| `--authenticated` | Flag only | Require OIDC and protected storage. |
| `--auth-config` | `SCENA_AUTH_CONFIG` | Path to the OIDC provider JSON. |
| `--init-if-empty` | Flag only | Initialize new authenticated storage at startup. Existing trusted volumes require an explicit migration. |
| Environment only | `SCENA_ALLOW_INSECURE_SUBMISSIONS` | Set to `1` to enable submissions over unencrypted HTTP on a trusted private IPv4 app origin. The grant and processor commands also require `--allow-insecure-submissions`. |

See [Deploy Scena](/docs/deploy/) for setup and diagnostics.

A listen address selects hosted mode. Supply both origins and a storage
configuration. A PostgreSQL URL takes precedence over `SCENA_DATA_DIR`.
An explicit `--data-dir` conflicts with the PostgreSQL variables.

Use two ports on a [trusted private IPv4 address](/docs/self-hosting/) or two
HTTPS hostnames for an [authenticated server](/docs/authenticated-hosting/).

The database holds review and canvas state, comments, and access records.
For published HTML and PNGs, choose a storage backend separately.

| Variable | Effect |
| --- | --- |
| `SCENA_ARTIFACT_STORAGE` | `database` (default), `filesystem`, or `s3`. |
| `SCENA_ARTIFACT_DIR` | Absolute path to a persistent, writable directory for filesystem storage. |
| `SCENA_S3_BUCKET` | Private S3 bucket. |
| `SCENA_S3_ENDPOINT` | Custom S3-compatible HTTPS origin. Omit for AWS S3. |
| `SCENA_S3_REGION`, `SCENA_S3_PREFIX` | Signing region and optional key prefix. |

Follow the [PostgreSQL setup guide](../../docs/misc/howto-postgres.md) or
[artifact storage guide](../../docs/misc/howto-artifact-storage.md) for
credentials, storage requirements, and backup and recovery procedures.

On the client, set `SCENA_REMOTE` to the app URL. Use `--remote URL` to
override it for an individual command.
Pass the flag explicitly for hosted submission commands. See the
[trusted private submission guide](/docs/self-hosting/#grant-form-submission-access) for HTTP setup.

For a scoped Tailnet canvas, set `SCENA_BOARD_LINK` to the full private link.
Unset it before switching servers. See [Canvas](/docs/canvas/#work-together)
for shared canvas access and agent sessions.

## Deployment files

Private-IP setup writes the image, address, ports, and project name directly
in `compose.yaml`. Authenticated [setup](/docs/deploy/) writes the variables
below to `.env`. Keep the project name and volume when you update the image.
Apply the change with `docker compose up -d --wait` in the project directory.

| Variable | Purpose |
| --- | --- |
| `SCENA_IMAGE` | Image reference. Use the digest in the matching hosting archive. |
| `SCENA_APP_HOST`, `SCENA_PREVIEW_HOST` | Distinct DNS names without schemes or paths. |
| `SCENA_BIND_IP` | Host interface for Caddy. The default is loopback. |
| `COMPOSE_PROJECT_NAME` | Identifies the project and named volumes. Preserve it across updates. |
| `COMPOSE_PROFILES`, `COMPOSE_FILE` | Select bundled Caddy or the existing host proxy configuration. |

[Portainer](/docs/portainer/) uses full HTTPS origins and `SCENA_PROXY_NETWORK`. [Fly.io](/docs/fly/) uses two TOML files. Keep the OAuth client secret in the file referenced by `auth.json`.

## Installer

| Variable | Effect |
| --- | --- |
| `SCENA_BIN_DIR` | Overrides the binary destination. The installer defaults to `$HOME/.local/bin`. |
| `SCENA_SKILLS_DIR` | Selects the only skills folder to check for `scena update`. The installer uses it with `--with-skill` and defaults to `$HOME/.agents/skills`. |
| `SCENA_REF` | Selects a release tag. The default, `latest`, selects the latest stable release. |

Use absolute destination paths. See [installation](/docs/install/) and [updates](/docs/update/) for how the installer handles the binary and skill.
