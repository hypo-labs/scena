# Open the first Scena review

Run commands on the machine that should run Scena. For a new team instance,
run setup on the Docker host and publish from the machine with the HTML file.
Install the CLI on both machines if they differ.

Check `scena --version` and `scena start --help`. If the shell cannot find
Scena, check `~/.local/bin/scena` before installing. Preserve the active
skill, settings and existing files. If the CLI is missing, install it in
the user's home directory and check the version again.

```sh
curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh | bash
```

If the CLI predates `scena start`, use the alternatives below or update Scena
if the user asks. An update can interrupt reviews in the current profile.

## Choose a destination

For a new canvas, choose the destination before running `scena canvas new`.
For a review, use the built-in sample when the user wants to try Scena and has no file.
Otherwise pass the path of the HTML you created or the user supplied.
Use `scena start [path]` for the terminal wizard. In an agent shell, use
the explicit headless commands below.

1. Honor a direct request first. “Local this time” means this computer only.
   Keep the selected `SCENA_PROFILE`. Never change shell startup files.
2. If the request leaves the destination open, check `scena default --help`.
   If it lists `show`, run `scena default show --json`.
   Use `destination` (`local`, `tailscale`, or `remote`) to skip the destination
   question. Check the returned `remote` app URL and optional `organization`
   before publishing. Pass the matching destination flags explicitly.
   If reading a preference fails, report it and ask where to work.
   Leave the setting intact.
3. If the destination is still unknown (`destination` is null or the CLI
   lacks `default`), offer two choices in the user's language.
   - **Local.** The HTML stays here. Ask whether the author will use this
     computer or a tablet on a private network. For a tablet, keep this
     computer awake and confirm the network and comment access.
   - **Existing server.** The review stays online when this computer is off.
     Ask for the Scena app URL. Skip deployment and [check access](#publish-and-check).
4. A saved choice selects a destination. Confirm the file, audience and
   destination before upload or network sharing unless the user has already
   authorized that action. Always honor a request to ask before uploading.
   If the destination fails, explain why and offer a local review.

For a guest, offer read-only access or a scoped invite. Set up a new
server only on request. A trusted private catalog requires consent to full
access for everyone who can reach it. Use authenticated HTTPS for public access.

For LAN and VPN options, run `scena hosted interfaces --json` on the machine
that will serve the review. Match the network the reader uses. Loopback works
only on this machine. Never guess which network is trusted.

## On this desktop

Clear `SCENA_BOARD_LINK` for the local commands. Run `scena start --local --headless --no-browser --json` for the sample. Add the
HTML path for an existing file. Use `browser_url` (or `launcher_url` on older builds) to open the author view in
the user's browser on this machine. Keep that URL private. If the CLI lacks `start`, use `scena open` with the user's file. For a sample,
set `SKILL_DIR` to the directory containing this skill's SKILL.md and copy
the bundled starter first. Keep the copy while the review is active.

```sh
sample_dir=$(mktemp -d)
cp "$SKILL_DIR/assets/document/index.html" "$sample_dir/proposal.html"
env -u SCENA_BOARD_LINK scena open "$sample_dir/proposal.html" --no-browser --json
```

## From another device on a private network

Clear `SCENA_BOARD_LINK` for these local commands.
For the author's own device, use `scena start --tailscale --write --headless --json`
for the sample. Add the HTML path for an existing file.
For a trusted LAN, replace `--tailscale` with `--ip 192.168.1.2` using the actual
private IP assigned to the Scena host. Omit `--write` for a read-only guest link.
Anyone with the `--write` link can act as the author. Use a named invite for guest feedback.
The Scena process and source stay on the author's machine.

For a shared sample, keep the returned `review_id` as `REVIEW_ID`. If the share
response omits `source_path`, run `scena --local open --review "$REVIEW_ID" --no-browser --json`
(omit `--local` on versions without destination preferences)
in the same local profile. Use its `source_path` for edits. Give the tablet user
the original private network link.

With an older CLI, open the source or the starter copy as above, then run
`scena tailnet <review-id> --write` for the author's Tailscale device. Check `scena tailnet --help` for
`--ip` before using another VPN or LAN address. Give the full `browser_url` (including its fragment) and `ip_url` fallback to
its intended recipient. Use `dns_url` when an older build lacks `browser_url`. Keep write links private. Confirm that the recipient
can reach the selected private interface.

## Invite a temporary guest

When the author requests an external guest, check that `cloudflared` is installed.
Use an existing review ID or run `scena start --local --headless --json` with
the optional source path. Run `scena share invite "$REVIEW_ID" --tunnel --name "$GUEST" --pin --ttl 24h`
with the agreed name and lifetime. Give the private invite to its intended
recipient and keep the PIN on a separate channel. Run `scena share revoke "$INVITE_ID"`
to invalidate the invitation or `scena share stop "$REVIEW_ID"` to stop the tunnel.
The computer must stay online.

## On a new server by private IP

Use this for a permanent review library on a trusted LAN or VPN. Confirm the
host and private IP. Explain that anyone who reaches the HTTP service can
read, publish, edit, and download every review. Get the operator's agreement
before using `--accept-full-access`. Keep both ports inside the trusted network.

Run this on the server. Add `--dry-run` to check the plan first. If a port is
in use, select a free port with `--app-port` or `--preview-port`.

```sh
scena hosted setup --headless --private-ip 192.168.1.2 \
  --accept-full-access --output scena-private --deploy --json
```

With matching v0.6.1 or later binaries, run
`scena hosted doctor --private-ip 192.168.1.2 --json` from the client using
the actual server address and ports. Use the app URL from setup to open
the first review from the client. If startup
fails after setup writes its files, diagnose the saved deployment in place.
Keep the original directory and data volume.

## On an authenticated server

Use authenticated hosting when viewers must sign in, whether they connect
through a private network or over the internet. Confirm two distinct HTTPS
names and an OIDC provider. A provider can assign the names when the operator
has no domain of their own. Check the [deployment guide][deploy] for TLS and
proxy routing and [managed HTTPS names][managed-names] for assigned names.

Run `scena hosted setup` for the terminal wizard. From an agent shell, get the
callback by planning the deployment. Use the exact issuer URL. Google uses
`https://accounts.google.com`. This example assumes an existing proxy that
routes both names to `127.0.0.1:8787` and preserves the `Host` header.

```sh
scena hosted setup --headless --app "$APP_HOST" --preview "$PREVIEW_HOST" \
  --issuer "$ISSUER" --client-id "$CLIENT_ID" --output "$NEW_DIR" \
  --external-proxy --dry-run --json
```

Use a placeholder client ID for this plan if the operator needs the callback
before creating the OIDC client. Have them register the callback and save the
client secret to a private file they own, with mode `0600`. Rerun with the
actual client ID and add `--deploy --secret-file "$PRIVATE_FILE"` in place of
`--dry-run`. For Caddy, use `--bind-ip` with a reachable local interface in
place of `--external-proxy`. Run setup and diagnostics yourself when authorized.

Only Compose supports `--deploy`. For Portainer use `--target portainer --proxy-network "$NETWORK"`.
For Fly.io use `--target fly --fly-app "$FLY_APP" --region "$REGION"`.
Omit Compose flags for those targets. Setup only generates files. Follow the
target guide to finish deployment and check the app before publishing.

Use the `next_steps` from setup to verify the app and preview from the client
network. On a new instance, have the operator sign in and finish administrator
bootstrap. For an unassigned administrator on Compose, issue the code only after the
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

## Publish and check

For a server that already runs, start with its app URL and skip server setup.
For an authenticated instance, check the
client login with `scena --remote "$APP_URL" auth status`. Ask the operator to
complete browser sign-in with `scena --remote "$APP_URL" auth login` as needed.
Scena uses the account's only organization by default. If there are several,
list them with `scena --remote "$APP_URL" org list` and pass `--organization`.

Before publishing, name the file or sample, app URL, organization if applicable,
and intended readers. Ask for confirmation if the user requested it or has
not yet authorized this upload. Then run
`scena start --remote "$APP_URL" --headless --json` for the sample. Add the
HTML path to publish an artifact and `--organization "$ORG_ID"` for the selected
organization. If the CLI predates `start`, use `scena publish "$FILE" --remote "$APP_URL" --json`
with the same organization option when supported. Use the starter copy above
for a sample on older builds.

For a new instance, choose its first organization name with the operator.
After confirming publication of the sample, use
`scena --remote "$APP_URL" hosted first-review --create-organization Product`
for the sample. To publish the operator's HTML first, get their user ID from
`auth status` and create the organization with
`scena --remote "$APP_URL" org create Product --owner "$USER_ID"`. Then
publish their HTML into the new organization.

Check the review in a browser from the reader's network when available. Check
that the preview loads and that the intended reader can view or comment. Give
the review URL first, then the review ID and source path if there is one.

## Remember a choice

After opening the review, offer to save the destination across projects on
this computer if the CLI supports it and the user has no default. Ask
before saving and run only the command for the agreed choice. Keep
one-time choices and explicit overrides temporary. Change an existing default
only on request. Never save a link with a fragment, credentials or a LAN IP
for a one-off share.

- This computer: `scena default set --local`.
- This user's Tailscale devices: `scena default set --tailscale`.
- Existing server: `scena default set --remote "$APP_URL"`. Add
  `--organization "$ORG_ID"` for the chosen organization.
- Forget the choice on request with `scena default clear`.

Verify the result with `scena default show --json`. On older CLIs, explain
that this choice applies only to the current review. Do not claim it was saved.

## Teach one edit

Give the private author link or server review URL first. Keep the
review ID and local `source_path` for the edit. Show the user these steps.

1. In **Our first review**, choose **Select element** and click or tap the proposal.
   For a different file or older starter, name a real element from that file.
2. Type “Start with a launch checklist.” Choose **Post comment**.
3. Ask me to find the launch checklist comment and make the edit.
   If an agent is listening, **Send to agent** and **Post and send**
   can queue the request instead.

Run `scena threads list "$REVIEW_ID" --json` against the same destination.
Match the comment by text and target. If multiple threads match, ask which one
to use. Read the [thread](feedback.md) and check its target before editing. For a hosted
sample without a source path, export it to a fresh file with
`scena --remote "$APP_URL" export "$REVIEW_ID" -o "$FILE"`.
Verify the local refresh or publish the approved revision to the same
server review with `scena --remote "$APP_URL" publish "$FILE" --review "$REVIEW_ID"`.
Ask the user to check the preview and resolve the thread in **Threads**.

To move a local draft to a server, confirm the destination and audience,
then publish the local source as a new review. Return the new link and
explain that local threads stay on the original review. Offer to switch
the default if supported.

[deploy]: https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-self-host.md
[managed-names]: https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-self-host.md#use-managed-https-names
