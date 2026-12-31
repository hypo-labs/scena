# Deploy Scena

Run one Scena server with persistent storage. Run `scena hosted setup` on the
server to open the terminal wizard. It can generate files or start Compose
and wait for the server. Use `--headless` with flags in a script or agent
session.

Choose [private IP](howto-hosted-review.md) on a network where everyone who
can connect can have full access. Scena serves HTTP on two ports of one IP.
Choose [authenticated hosting](howto-authenticated-hosting.md) for accounts
and access controls. Reviewers sign in on one HTTPS hostname. Their browsers
load the artifact from a second hostname. Both modes use SQLite by default.
Choose the database and artifact backend independently. See
[hosting configuration](https://scena.hypolabs.co/docs/configuration/#hosted-service-and-client)
for environment variables. Use [PostgreSQL](howto-postgres.md) for a replaceable
application container. Both databases store artifact bytes by default, and
[artifact storage](howto-artifact-storage.md) supports a persistent filesystem
or an S3-compatible bucket for new HTML and PNGs.

| Where do you want to run it? | Start here | Validation |
| --- | --- | --- |
| Trusted LAN or VPN with Docker Compose | [Private IP](howto-hosted-review.md) | Two HTTP ports on one private IPv4 address |
| Linux server or VPS with Docker | [Compose](howto-authenticated-hosting.md) with Caddy or your own proxy | Local configuration and login tests |
| Docker Standalone with a web console | [Portainer](howto-portainer.md) | Local Compose runtime test, web console unverified |
| Managed Machine with a local disk | [Fly.io](howto-fly.md) | Offline configuration only |
| Kubernetes or EKS with an external database | [PostgreSQL](howto-postgres.md) | Template checked offline, live cluster unverified |

[Check network access and rehearse recovery](howto-harden.md) before your first upgrade.
Keep private-IP instances off public networks. Plan for downtime during
updates. Keep a backup on separate storage.

## Brand a hosted instance

Set `SCENA_THEME_FILE` to the path of one UTF-8 CSS file on the server.
Both access modes read it at startup. The same theme applies to every
organization. You can change the UI without rebuilding Scena or writing JavaScript.

Start with [Orbit](https://github.com/hypo-labs/scena/blob/main/deploy/theme/orbit.css).
The hosting archive includes the example and a Compose override under
`deploy/theme/`. Copy the following files beside your project's `compose.yaml`.
Keep your existing project name, environment file, profiles and other Compose
files. Append the theme override last.

```sh
cp deploy/theme/orbit.css theme.css
cp deploy/theme/compose.theme.yaml .
docker compose -f compose.yaml -f compose.theme.yaml config --quiet
docker compose -f compose.yaml -f compose.theme.yaml up -d --force-recreate --no-deps scena
```

The override mounts `./theme.css` read-only at `/etc/scena/theme.css`. Make
the file readable by the container user (UID 568). With Kubernetes, mount
a ConfigMap at that path, set the same environment variable on the server
and restart the pod. With a service manager, set the variable to the absolute
path on the host. To roll back, recreate the service without the override
or unset the variable and restart.

Only deploy CSS you trust. Anyone who can open the sign-in page can read
the theme. CSS can hide controls, change what a person sees or request
resources where the page policy permits it. Keep secrets, remote imports
and third-party tracking out of the file. Keep the file under 1 MiB.

### Serve a logo and icon from disk

Set `SCENA_BRAND_FILE` to the absolute path of a JSON manifest. Use it on its
own to keep the default styles, or alongside `SCENA_THEME_FILE`. The manifest
replaces all CSS identity comments. Existing CSS-only deployments still work.

Save this example as `brand/brand.json` and put the images beside it.

```json
{
  "name": "Orbit",
  "icon": "icon.png",
  "logo": "orbit.svg",
  "logo-dark": "orbit-dark.svg"
}
```

Only `name` is required. The logo appears on Home, Administration, sign-in
and opening screens. Compact headers use the icon when available. The icon
also supplies the favicon and installed app icon. Add `icon-dark` or
`logo-dark` to override its light counterpart in dark mode. The installed
app manifest always uses the base icon. To show just a symbol, supply the
same transparent artwork for both roles. The name stays available to screen
readers and in tab titles.

The hosting archive includes a working set. Keep your existing Compose files
in order and append the brand override. For example, from the project directory,

```sh
cp -R deploy/theme/brand .
cp deploy/theme/compose.brand.yaml .
docker compose -f compose.yaml -f compose.brand.yaml config --quiet
docker compose -f compose.yaml -f compose.brand.yaml up -d --force-recreate --no-deps scena
```

Mount a dedicated directory read-only. Use regular files readable by UID 568.
The manifest accepts up to 16 KiB. Each image can use up to 1 MiB. Use plain
filenames with lowercase extensions. Paths, URLs and symlinks are rejected.

- Use a square PNG for icons. Logos accept PNG and static SVG.
- PNGs must be static, at most 4096 pixels per side and 32 MiB decoded.
- Export SVG with the SVG namespace, a viewBox, shapes, paths, text and
  presentation attributes. Outline custom fonts. Expand symbols and convert
  styles to attributes. Scripts, event handlers, external references, embedded
  images, style blocks, inline styles and `use` elements are unsupported.

At startup Scena reads only the declared files. It serves the images at
content-based URLs under `/assets/`. Anyone can fetch these images. Scena
does not serve the manifest file or list the directory. The isolated embed
prompt embeds the favicon as PNG data. Restart after changes. To revert,
remove the brand override and recreate the service.

### Define the identity and styles

```css
/* name: Orbit */
:root {
  --margin-action: light-dark(#5233d5, #ceff64);
  --margin-on-action: light-dark(#fff, #131332);
  --margin-primary-hover: light-dark(#4021bf, #b5ed48);
  --margin-primary-pressed: light-dark(#301592, #a2dc30);
  --font-heading: system-ui, sans-serif;
  --radius-control: 6px;
  --button-radius: 24px;
  --line-width: 2px;
  --margin-shadow: 0 5px 18px #23168322;
}
```

Put optional metadata first, one comment per line. Use `name` for plain
text, `icon` for the square symbol and home screen, and `logo` for the
horizontal signature. Supply each image as a single `data:image/png;base64,...`
URL. To generate an icon line on a Unix shell, run
`printf '/* icon: data:image/png;base64,%s */\n' "$(base64 < icon.png | tr -d '\n')"`.
Use `icon-dark` and `logo-dark` only alongside their base images. A name alone
removes the default artwork. A CSS-only file preserves the Scena identity.
Custom identities omit the bundled Apple launch images. Installed shortcuts
can cache older icons.

Set `--margin-primary-fill` and `--margin-primary-ink` to change buttons
independently of action text. Pair them with `--margin-primary-hover`,
`--margin-primary-selected` and `--margin-primary-pressed`. Destructive controls
use `--margin-danger-fill`, `--margin-danger-ink`, `--margin-danger-hover` and
`--margin-danger-pressed`. Error text keeps `--margin-danger`. Set
`--brand-header-width` and `--brand-header-height` to size the desktop logo.

Use `light-dark()` for the app's Automatic, Light and Dark settings. Standalone
pages follow the system. Set variables on `:root` so portaled menus and
dialogs inherit them too. For a custom font, use `@font-face` with an inline
`data:font/woff2;base64,...` source and set `--font-body` or `--font-heading`.
The app blocks remote font URLs. The [palette](https://github.com/hypo-labs/scena/blob/main/web/src/palette.css)
and [app stylesheet](https://github.com/hypo-labs/scena/blob/main/web/src/theme.css)
list the defaults. Use unlayered CSS for custom rules.

| Surface | Controls |
| --- | --- |
| Home, administration, opening and access screens | `--margin-paper`, `--margin-heading`, `--margin-muted`, `--margin-rust`, `--font-body`, `--font-heading`, `--type-display` |
| Buttons, fields and menus | `--button-padding`, `--button-weight`, `--button-shadow`, `--button-primary-border`, `--button-primary-shadow`, `--margin-field`, `--margin-field-border`, `--icon-stroke` |
| Hover, selection, focus, busy, disabled and error states | `--margin-hover`, `--margin-active`, `--margin-pressed`, `--margin-focus`, `--focus-width`, `[aria-busy=true]`, `--margin-disabled-action`, `--margin-on-disabled-action`, `--margin-danger` |
| Share dialogs, access requests, notifications and mobile drawers | `--line-style`, `--margin-border`, `--radius-surface`, `--radius-phone-drawer`, `--margin-modal-shadow`, `--margin-scrim`, `--dialog-gutter`, `--motion-control` |
| Review toolbar, inspector, pins, threads, forms and tours | `--margin-panel`, `--inspect-blue`, `--inspect-fill`, `--pin-shadow`, `--margin-selection`, `--margin-accent` |
| Canvas editor, tools, embedded reviews, presentation and shared slide controls | `--margin-dot`, `--margin-frame`, `--margin-text`, `--control-target`, `--control-icon`, `--margin-overlay` |

Target React roots with `[data-surface="home"]`, replacing `home` with
`administration`, `access`, `opening`, `review`, `canvas` or `slides`.
Use `.access-gate` on server-rendered sign-in pages. Internal class names
can change across releases. Public links and the external embed prompt
use `[data-surface="public"]` and `[data-surface="embed"]` on the root element. Check those pages separately.
The theme leaves authored HTML, drawings, third-party frames, the identity
provider, local desktop pages and CLI command names alone.

After restarting, check `/healthz`, the image URLs and, if configured, `/assets/instance.css`. Open a fresh
browser session and check sign-in, Home, a review, Canvas and a public link.
Switch themes, open a dialog, tab through controls and check mobile widths.
Aim for at least 4.5:1 contrast for normal text in each state. A missing
configured file or invalid image header stops startup. Browsers skip invalid
CSS declarations. Check computed styles before deploying to other users.

## Install the CLI

For Docker Compose, install Docker with the Compose plugin on your host.
Install Scena v0.6.1 or later on the same host. The wizard uses the matching
image from GitHub Container Registry by default.

```sh
curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh | bash
scena --version
```

If your shell cannot find Scena, add `$HOME/.local/bin` to `PATH`.
Run the wizard on a host with a terminal.

```sh
scena hosted setup
```

Choose Private network or authenticated hosting. To script the setup, use the
[private-IP command](howto-hosted-review.md#run-setup-headless) or
[generate an authenticated Compose directory](#generate-a-compose-directory).
See [managed hosts](#generate-files-for-a-managed-host) for Portainer and Fly.io.

## Build from a checkout

Skip this section if you installed the release. To test changes from source,
build the CLI and server from the same checkout. Run from the repository root with
Rust, Node.js, npm and Docker installed.

```sh
npm --prefix web ci
npm --prefix web run build
cargo build --locked
export PATH="$PWD/target/debug:$PATH"
docker build -t scena:local .
scena hosted setup --help
```

Pass `--image scena:local` to setup on that Docker host. For a remote
host, push your build to a registry accessible to that host and supply
the full image reference. Never use a local-only tag on Fly.io.

## Start with an agent

Install the [Scena skill](https://scena.hypolabs.co/docs/install/), restart your
coding agent and ask it to open your first review. It can install the CLI and
start the server.
For maintenance and recovery, add the optional operator skill.

```sh
npx skills add hypo-labs/scena --skill scena-self-host
```

For private IP, tell your agent which host to use and who can reach it.
For example, "Set up Scena on this home server over our private network.
Anyone on that network can have full access."
For authenticated hosting, give the agent your proxy, two hostnames, and
sign-in provider. Register the OAuth client and complete sign-in yourself.
Keep the client secret and bootstrap code out of chat.

## Generate a Compose directory

Use the same release for the CLI and image. For a source build, follow the
[checkout instructions](#build-from-a-checkout).

Choose authenticated hosting in `scena hosted setup`. The wizard shows the
callback before asking for your client ID. To preview a headless plan, replace
the two names and client ID below. Use DNS names your reviewers can resolve.
Choose public DNS names for automatic public certificates.

```sh
scena hosted setup --headless --app scena.example.lan --preview scena-preview.example.lan \
  --issuer https://accounts.google.com --client-id YOUR_CLIENT_ID \
  --output scena-hosted --dry-run --json
```

Remove `--dry-run` to write the files. The output directory must be new.
For generic OIDC, use the exact issuer URL from the discovery document.
The plan prints the callback to register, the secret path and the next steps.

## Use managed HTTPS names

You can use hostnames issued by a hosting provider or managed proxy. Get
two stable names, one for the app and another for the preview. Confirm the
provider serves a valid TLS certificate for each and forwards the original
Host to the same Scena instance. For an existing proxy on the Docker host,
choose the external proxy option in the wizard or pass `--external-proxy`.

Choose whether reviewers reach the proxy over the public internet or only
through your private network. Scena still requires sign-in and checks review
permissions in either case. Register the exact app callback shown by setup
with your sign-in provider. Confirm the provider accepts that hostname
before deploying.

## Start Compose from the CLI

On the Docker host, save the client secret in a private file owned by you
with mode 0600. Use a local Docker socket and a trusted image. Prepare DNS
and the proxy before starting. This example uses an existing host proxy
that forwards both names to `127.0.0.1:8787` and preserves Host.

```sh
scena hosted setup --headless --app reviews.example.org --preview preview.example.org \
  --issuer https://accounts.google.com --client-id YOUR_CLIENT_ID \
  --output scena-hosted --external-proxy \
  --deploy --secret-file "$HOME/.config/scena/client-secret"
```

- For Caddy, replace `--external-proxy` with `--bind-ip` and the local interface
  IP. The default loopback binding only accepts local traffic.
- Supply `--ca-file issuer-ca.pem` for a private issuer. This configures
  issuer trust inside Scena. Clients must trust the two server certificates too.
- Pass `--image "$(cat SCENA_IMAGE)"` from the hosting archive to use the
  release digest. For a checkout build, pass `--image scena:local`.
- Add `--dry-run --json` to inspect the plan without starting services or
  reading secret files. Deployment uses an isolated helper to assign the
  generated files to UID 568. It leaves the source secret alone.

If startup fails after generation, inspect `docker compose ps` and
`docker compose logs --tail 50` in the saved directory. Fix the cause and
run `docker compose up -d --wait` there. A new directory can create a different
database. Keep the original directory and project name during upgrades.

Complete [administrator bootstrap](howto-authenticated-hosting.md#bootstrap-and-share-a-review).
If you choose **New server** in `scena start`, the wizard can issue the
one-time code after Compose starts. Enter it at the app's `/auth/bootstrap`
page, then sign in with your administrator account.
To resume on your workstation, run `scena start --remote https://reviews.example.org`
with your app URL and choose or create an organization.
Sign in from your CLI and publish a sample.

```sh
APP_URL=https://reviews.example.org
scena auth login --remote "$APP_URL"
scena hosted first-review --create-organization Product --remote "$APP_URL"
```

For an existing organization, use `scena org list --remote "$APP_URL"` and pass
`--organization ID` instead. The sample contains no local project files.
Open the review and invite someone to comment through **Share**.

## Generate files for a managed host

For [Portainer](howto-portainer.md), add `--target portainer --proxy-network ingress`
to the generation command. Use the actual shared Docker network name.
Import the generated stack and its `.env`. For [Fly.io](howto-fly.md), add
`--target fly --fly-app my-team-reviews --region gru`. The two TOML files use
the same app, image, region and volume. Follow the platform guide to
provision storage and transfer the provider files. Neither target creates
cloud resources or sends credentials to the provider.

## Check an authenticated installation

Run the first check as the service user on the server. Run the second from
a reviewer's network. With a private CA, set `SSL_CERT_FILE` to its PEM bundle.

```sh
docker compose exec scena scena hosted doctor --data-dir /data
scena hosted doctor --public-url https://reviews.example.org \
  --preview-origin https://preview.example.org --json
```

Local checks cover ownership, SQLite integrity, foreign keys and the
administrator. A missing administrator or missing snapshot produces a
warning. Use `scena hosted doctor --backup FILE` to check an exported snapshot.

Remote checks cover TLS, readiness, host roles, version compatibility,
anonymous login options and rejection of app requests on the preview host.
Repeat the remote check in the serving container with `--auth-config PATH`
to verify OIDC discovery and print the expected callbacks. Use the same
config, secret and CA as the running service. This cannot
verify the OAuth client's registered redirects or replace a real login.

Add `--review ID` after login to test event delivery with the saved CLI
credential. Only this probe sends the credential to the matching app host.
A failed check exits nonzero. Inspect the JSON checks, including warnings.

## Bring another platform

Use the same image on Coolify, Dokploy, TrueNAS or another container host.
These are compatibility guidelines. We haven't tested those platforms.

- Run one replica with arguments `--authenticated --init-if-empty`. Disable
  overlapping deployments. Mount persistent local storage at `/data` with
  owner 568:568 and mode 0700. Avoid shared network filesystems.
- Mount the provider JSON and secrets read-only. Pass `SCENA_AUTH_CONFIG`,
  `SCENA_PUBLIC_URL` and `SCENA_PREVIEW_ORIGIN` as in the
  [Portainer stack](../../deploy/portainer/compose.yaml). A provider may use
  `client_secret_env` with an environment variable name instead of
  `client_secret_file`.
- Route both hosts to port 8787. Preserve Host and stream events without
  buffering. Serve HTTPS on both hosts. Never expose the backend directly.
- Probe `/healthz` for process health. Send the actual hostname to
  `/readyz` to check routing and database access.
- Keep access to a shell or an equivalent command runner for bootstrap and
  [recovery](howto-authenticated-hosting.md). Verify a restore on separate
  storage before relying on the deployment.
