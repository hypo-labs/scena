# CLI reference

Use the Scena CLI to open HTML, manage local review access, or work with a hosted review. Run `scena --help` for the commands supported by your installed version.

## Open Home or create a canvas

Run `scena` to open Home. Use `scena shortcut` to [install a desktop shortcut](/docs/install/#open-scena).
Run `scena canvas new "Product review" --local` to create and open a local canvas.
Omit the name for an automatic title. Use `--remote URL` for a hosted canvas.
If you saved a server, use `scena --local` to open the local Home.

## Run from an agent

Use `--agent` on commands that list it in their help. Scena skips prompts
and browser launches. For example, these commands open a local review, check
its comments and reopen it by ID.

```sh
result=$(scena open report.html --local --agent)
id=$(printf '%s' "$result" | jq -r .id)
scena threads list "$id" --local --agent
scena open --review "$id" --local --agent
```

Opening a review or canvas, creating a canvas and publishing HTML return
`schema_version: 2`, `resource`, `id`, `destination`, `browser_url` and
`browser_access` in agent mode. Keep the private link with the author.
`canvas list` and `review list` return arrays under `canvases` and `reviews`.
Inspection, comments and submissions keep their own schemas.
On an operation failure, read `error.code`, `error.message` and `error.hint`
from stderr and check the exit status. A saved destination alone cannot
authorize a file upload through `open` or `canvas add`. Pass the approved URL.

Existing scripts can keep `--json` and their current field names.
`threads dispatch --agent NAME` still selects the agent program.
Watch streams, PNG captures and HTML exports keep their original formats.

## Start a review

Run `scena start [PATH]` to choose where to open, share, or publish a review.
Omit the path to use the built-in sample. A saved local destination also
works with `--headless --json`. Otherwise, supply the destination with `--local`, `--ip IP`, `--tailscale`,
or `--remote URL`. Add `--write` with `--ip` or `--tailscale` for an author link. Use
`--organization ID` for an authenticated server.

Run `scena hosted interfaces --json` to list this machine's active private
IPv4 addresses and interface names. A listed address does not guarantee
another device can reach it.

To inspect an artifact's requested external API origins, run `scena inspect
FILE_OR_FOLDER --json`. The result includes `connect_requested` and
`revision`. With the author's approval, repeat `--allow-connect ORIGIN` on
`open`, `start`, or `publish` for each origin to allow. Pass the discovered
digest with `--expect-revision DIGEST` to reject approval if the revision
has changed. This also works with `open --review REVIEW_ID`. When declarations
exist, JSON review details include `connect_requested` and `connect_allowed`.
See [live data from an API](/docs/artifacts/#fetch-live-data-from-an-api).

## Default destination

Run `scena default show --json` to inspect the saved destination. Save one with
`scena default set --local`, `scena default set --tailscale`, or
`scena default set --remote URL`. Use `--organization ID` with an authenticated
server. Run `scena default clear` to forget the choice.

`--local` and `--remote URL` override that choice for individual commands.
Use the original profile or server when working with an existing review or
canvas. See [configuration](/docs/configuration/#default-destination).

## Open an existing hosted review

Run `scena open --review REVIEW_ID --remote URL` to open a published review.
To publish and open a new artifact, use `scena open FILE --remote URL`.
A saved server also works. When `open` sends a new file to that server,
Scena asks for confirmation in a terminal. Use an explicit server flag in
scripts. Add `--organization ID` for a new authenticated review.

## Local commands

| Command | Purpose |
| --- | --- |
| `scena open FILE_OR_FOLDER --local` | Open a local HTML file or a folder containing `index.html`. |
| `scena open --review REVIEW_ID --local` | Reopen a saved review in the current profile. |
| `scena share private REVIEW_ID [--ip IP] [--write]` | Share a link on a trusted LAN or VPN. With no IP, use the Tailscale interface. |
| `scena share invite REVIEW_ID --tunnel` | Create a guest invite through a Quick Tunnel. |
| `scena share list [REVIEW_ID]` | List invite metadata, optionally for one review. |
| `scena share revoke INVITE_ID` | Revoke one invite and its sessions. |
| `scena share stop REVIEW_ID` | Stop the review's tunnel. |
| `scena stop` | Stop the service for the current profile. |
| `scena update` | Update the CLI and an existing Scena skill. Restart the current profile if it is running. |

Use `open --no-browser` to suppress the desktop launch. With `open --json`,
open `browser_url` for the requested access. The result also includes
`review_id`, `review_url`, `launcher_url`, `source_path`, `browser_access`,
and `review_url_access`. See [browser link fields](/docs/delivery/#browser-link-fields).

## Canvas commands

Use the `id` from `new` or `list` as `CANVAS_ID`.

| Command | Purpose |
| --- | --- |
| `scena canvas new "Layouts"` | Create an empty canvas. |
| `scena canvas show CANVAS_ID` | Read the full canvas state. |
| `scena canvas list` | Find a saved canvas. |
| `scena canvas add CANVAS_ID ./index.html --x 0 --y 0` | Place an HTML preview at the origin. |
| `scena canvas open CANVAS_ID` | Open the canvas in your browser. |

For a local canvas, add `--local` to each command. To use a hosted canvas,
pass `--remote URL` or use the saved server. Uploading HTML with `canvas add`
requires an explicit server flag or confirmation in a terminal.

See [Canvas](/docs/canvas/) to compare two previews, inspect a marked area, or send feedback to an agent.

## Delete reviews and canvases

Use `scena delete` to permanently remove selected items from a local profile
or hosted instance. Find local review IDs in the review URLs in Home, or in
`review_id` from `scena open FILE --local --json`. On a hosted instance, use
`scena review list --remote URL`. Run `scena canvas list --local` or
`scena canvas list --remote URL` to find canvas IDs.

Pass `--local` or `--remote URL` explicitly. The command requires either
`--dry-run` or `--yes`, even if you have a saved destination.

```sh
scena delete --local --review "$REVIEW_ID" --dry-run
scena delete --local --review "$REVIEW_ID" --yes
scena delete --remote "$APP_URL" --canvas "$CANVAS_ID" --yes
scena delete --local --review "$REVIEW_ID" --review "$OTHER_REVIEW_ID" \
  --canvas "$CANVAS_ID" --yes --json
```

Repeat the review or canvas flag to delete multiple items in one command.
Scena ignores duplicate IDs of the same resource type. A dry run prints the
selected IDs and destination without contacting the service. Check the IDs
before replacing `--dry-run` with `--yes`.

Deletion removes the saved item and its dependent data, including placements
on other canvases. Local source HTML files stay on disk. On an authenticated
instance, sign in with an account that has management access to each selected
item. Peer links and review-scoped automation credentials cannot delete items.

A dry run reports every selected item. A confirmed run does the same after
Scena initializes its client. A setup error stops the command before the first
deletion request. Use `--json` or `--agent` to read the `items` array, including
the resource type, ID, status and any error. A dry run returns `planned`.
A deletion returns `deleted` on HTTP 204. Other non-5xx HTTP responses,
including 403 and 404, return `failed`.

A timeout, dropped connection or HTTP 5xx response returns `unknown`. The
service may have already completed the deletion. Check the item's current
state before retrying. Scena continues with the next item and exits with a
nonzero status if any deletion fails or cannot be confirmed.
Successfully deleted items stay deleted.

## Thread commands

| Command | Purpose |
| --- | --- |
| `scena threads list REVIEW_ID [--json]` | Read open and resolved threads. |
| `scena threads show REVIEW_ID/THREAD_ID [--json]` | Read a conversation and its target evidence. |
| `scena threads comment REVIEW_ID --anchor ID --body TEXT` | Start a thread on an authored anchor. |
| `scena threads reply REVIEW_ID/THREAD_ID --body TEXT` | Reply in an existing thread. |
| `scena threads watch REVIEW_ID [--follow]` | Wait for the next comment sent to an agent. |
| `scena threads ack REVIEW_ID/THREAD_ID` | Acknowledge delivery and advance the queue. |
| `scena threads dispatch REVIEW_ID --agent codex` | Run a local agent to handle queued feedback. |

Use `--remote URL` or the saved server for any thread command. On authenticated
servers, sign in through the CLI with Editor access to watch, acknowledge, or
dispatch requests. Use `--local` to override a saved server for a local review. See [agent delivery](/docs/delivery/#run-an-unattended-dispatcher) for dispatcher options.

## Form submission commands

Scena v0.10.0 added the local queue commands. Use the source machine's
profile for local, LAN, and Tailnet reviews. Private network and hosted submissions require
Scena v0.13.0 or later on the server and CLI. Pass `--remote URL` for each hosted queue
command. On a trusted private server, also pass `--submission-token-file FILE`.
[Trusted private HTTP deployments](/docs/self-hosting/#grant-form-submission-access)
require `--allow-insecure-submissions` and a literal private IPv4 app origin.

| Command | Purpose |
| --- | --- |
| `scena submissions list REVIEW_ID [--after SEQUENCE] [--json]` | List up to 100 responses without their values. |
| `scena submissions watch REVIEW_ID` | Wait for the oldest queued response and print one reference. |
| `scena submissions show REVIEW_ID/SUBMISSION_ID [--json]` | Read the stored values, revision, and status. |
| `scena submissions start REVIEW_ID/SUBMISSION_ID` | Claim a queued response before acting on it. |
| `scena submissions complete REVIEW_ID/SUBMISSION_ID` | Mark a working response as completed. |
| `scena submissions fail REVIEW_ID/SUBMISSION_ID` | Mark a working response as failed. |

| Access command | Purpose |
| --- | --- |
| `scena share private REVIEW_ID --submit` | Issue a seven-day Tailscale link to send responses to the local queue. For LAN HTTP add `--ip IP --allow-insecure-submissions`. |
| `scena submissions revoke-local REVIEW_ID GRANT_ID` | Revoke a private link issued by the local owner. |
| `scena submissions grant REVIEW_ID --user USER_ID --access ACCESS --ttl-days DAYS --remote URL` | Grant one account submission or queue access on an authenticated server. |
| `scena submissions revoke REVIEW_ID GRANT_ID --remote URL` | Revoke an account's submission or queue grant. |
| `scena hosted submissions grant REVIEW_ID --access ACCESS --ttl-days DAYS --public-url URL` | Issue a submission link or queue token on a trusted private server. Use the service's storage options. |
| `scena hosted submissions revoke REVIEW_ID GRANT_ID` | Revoke a submission link or queue token with the service's storage options. |

Use `submit` or `process` for `ACCESS`. Grants expire after 7 days by
default. Choose a lifetime from 1 to 30 days with `--ttl-days` for hosted grants.
See the
[submission workflow](/docs/delivery/#receive-form-submissions-from-a-local-review)
for the confirmation panel, HTTP receipt, and retry behavior.

## Hosted commands

Run `scena hosted setup` for the terminal wizard. Use Scena v0.6.1 or later, or a [matching source build](/docs/deploy/#build-from-a-checkout).

| Command | Purpose |
| --- | --- |
| `scena hosted setup --headless --private-ip IP --accept-full-access --output DIR` | Generate a private-IP Compose project. Add `--deploy` to start it. |
| `scena hosted setup --headless --app HOST --preview HOST --issuer URL --client-id ID --output DIR` | Generate an authenticated project. Use `--target compose`, `portainer` or `fly`. |
| `--deploy --secret-file FILE` | Start an authenticated Compose project and wait for container health. |
| `--dry-run --json` | Print the plan without writing files or starting services. |
| `scena hosted doctor --data-dir DIR` | Check private or authenticated storage as the service user. |
| `scena hosted doctor --private-ip IP` | Check private app and preview ports from a trusted device. |
| `scena hosted doctor --public-url APP --preview-origin PREVIEW` | Check routing and versions. Add `--review ID` to test the event stream after login. |
| `scena hosted doctor --backup FILE` | Inspect a private SQLite snapshot before a restore rehearsal. |
| `scena hosted first-review --create-organization NAME` | Publish a built-in sample as a new organization owner. For an existing team use `--organization ID`. |
| `scena hosted bootstrap --data-dir DIR` | Issue the initial administrator code on the server. Keep it private. |
| `scena hosted backup --data-dir DIR --backup FILE` | Take a standalone SQLite snapshot. |
| `scena hosted restore --data-dir NEW_DIR --backup FILE` | Restore a SQLite snapshot on separate storage and invalidate sessions. |
| `scena hosted verify-artifacts` | Verify stored external artifact bytes with the configured database and artifact storage. |
| `scena org list` | Find the organization IDs and your roles on an authenticated host. |
| `scena org members ORG_ID` | List members and roles as an organization owner or administrator. |
| `scena publish FILE_OR_FOLDER` | For a new review, pass `--organization ID` if you have several memberships. Use `--review REVIEW_ID` to update an existing review. |
| `scena review list` | List hosted reviews. |
| `scena review export REVIEW_ID -o FILE` | Download the current portable HTML. Omit `-o` to print it to stdout. |
| `scena serve --listen ADDRESS --data-dir DIR --public-url URL --preview-origin ORIGIN` | Run a hosted instance with SQLite. For PostgreSQL, omit `--data-dir` and configure the database through environment variables. |

Pass `--remote URL` or save the server with `scena default set --remote URL`.
Hosted submission commands require the explicit flag. Use the hosted app URL.
[Configuration](/docs/configuration/) lists the server variables.

See [Deploy Scena](/docs/deploy/) for configuration, login and recovery.
