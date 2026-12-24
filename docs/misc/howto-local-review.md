# How to run a local review

Run `scena` to open your local library. The desktop shortcut and CLI use the
same background service for a given profile. Closing a tab leaves it running.
Use `scena stop` to stop it and its temporary shares. Run `scena` again to
open the library on the current port. Saved work persists across restarts.

- Choose **New canvas** for a blank canvas.
- Choose **Import HTML** to store a copy of a standalone file in the profile.
  Edits to the original file do not change the copy.
- Use `scena open ./proposal.html --local` to follow changes to the original file.

Keep the private Home launcher to yourself. It authorizes the browser tab to
open reviews and canvases in that profile as their author. To share one item,
use a link for that item. A plain local URL in a fresh browser session does
not carry Home access. If **New canvas** or **Import HTML** is unavailable,
open Scena from the desktop shortcut or run `scena --local`. Use that tab to
rename or delete items. After `scena stop`, reopen Home to renew access.

## Start with an agent

If you have the Scena skill, ask your agent to open a sample review. Give
it an HTML file if you already have one. It can open the review on this
computer, share it on your LAN or VPN, or publish to a server you run.

To choose in a terminal, run `scena start`. Pass a path to use your own
HTML. A local review follows the file on your computer. Shared local links
need that computer and Scena to stay online.

For an isolated trial, create a private absolute profile path in the terminal that launches Codex. Keep the value for both
conversations and any manual Scena commands during the trial.

```sh
export SCENA_PROFILE="$(mktemp -d /tmp/scena-profile.XXXXXXXX)"
chmod 700 "$SCENA_PROFILE"
codex
```

Start Codex CLI in the project where you want to create artifacts. Codex discovers skills under `.agents/skills`.
Use `/skills` to check discovery and type `$scena` in your prompt to invoke the installed skill.
Restart Codex if you installed the skill after starting the session.
[Codex skill discovery](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

Ask Codex to copy a starter into a path you choose before editing it. You can also reuse a
standalone HTML file or ask for a new page. Keep the artifact as UTF-8 HTML up to 5 MiB.
Scena also accepts a directory with an `index.html`.
Inline CSS and JavaScript, and embed media as data URLs or inline SVG.
An optional favicon uses `rel="icon"` or `rel="shortcut icon"` with an image data URL in `href`.
Keep external and relative assets, script imports, and nested documents out.
For optional live API data, declare each exact HTTPS origin with
`scena:connect` metadata. Run `scena inspect FILE --json` to discover the
requested origins and revision digest. Approve them on `scena open` or
`scena start` with `--allow-connect ORIGIN`. Use `--expect-revision DIGEST`
with the digest from discovery to reject a changed revision. In the review,
open **Connections Off** beside the bottom chevron, check the destinations,
and select **Allow**. Changing access reloads the preview and may discard
unsaved artifact state. Check **Remember for this version in this browser**
to reuse your choice on a later visit. Select **Turn off** under
**Connections On** to clear that choice and reload offline.
Approval applies to one revision. Revoke approval with
`scena open --review REVIEW_ID --local --deny-connect`. See the
[live data guide](https://scena.hypolabs.co/docs/artifacts/#fetch-live-data-from-an-api).

Open your file or copy the installed interactive starter.

```sh
# For a skill installed with install.sh --with-skill:
cp "$HOME/.agents/skills/scena/assets/interactive/index.html" ./proposal.html
scena open ./proposal.html --local
```

The agent opens the Scena review preview in the desktop browser before returning the artifact.
The `Review URL` line gives you the local HTTP link for reading and resolving existing threads in a new tab.
The desktop tab opened by `scena open` also has access to post comments and replies. Use `--no-browser`
when you only need the link or when the desktop browser is unavailable.
`SCENA_NO_BROWSER` also suppresses the desktop launch when set.

The printed `file://` URL points to a private launcher. It connects the browser to
Scena on loopback on the same machine under the same account. Browser tools that
reject `file://` URLs can open the authorized HTTP destination using the
[agent browser instructions](../../.agents/skills/scena/references/browser-preview.md).
Keep the HTTP URL fragment private; it grants write access to the review.
The owner process stays available after the command or agent turn exits. Keep the launcher and its contents private.

Use the review ID to recover the launcher after a restart. Run the following
with the same profile, replacing `REVIEW_ID` with the saved ID.

```sh
scena open --review REVIEW_ID --local
```

To check portability, copy `proposal.html` to a different directory. Run `scena stop` with the
same profile and disable browser network access. Open the copied file directly and try its controls. Check that the page still responds
without Scena or a network connection.

## Notifications

Run `scena --local` and open the bell to see comments and replies across local
reviews. Without Home access, a private launcher limits the bell to one review.
See [notification settings](https://scena.hypolabs.co/docs/local/#notifications)
for the configuration file and optional desktop notifications.

## Read all comments in a review

Replace `REVIEW_ID` with the ID printed by `scena open`. Use the same profile.

```sh
scena threads list REVIEW_ID --json --local
```

The output has `schema_version` (currently 1), `review`, `revision`, and
`threads`. Each thread includes its ID, `lifecycle` status, original comment, and replies.
The list includes open and resolved threads, with or without **Send to agent**.
Combine `review` and a thread's `thread` ID as `<review>/<thread>` for
`scena threads show REF --json --local`. Omit `--json` to indent the output.

## Send a comment to your agent

Open the artifact with your agent and ask it to watch the review. In the
comment composer, select **Send to agent** and post. The checkbox starts
unchecked for each new comment. Scena queues the request even if the agent
is offline.

### Watch from the same conversation

For a hosted review, use the server URL and review ID from the published link.
If the server requires sign-in, anyone with comment access can send a request.
To receive it, sign in through the CLI with an account that has Editor access.
On a trusted network, anyone who can reach the server can send and acknowledge requests.

```sh
scena --remote "$server" threads watch "$review_id" --follow
```

For each reference, run `scena --remote "$server" threads show "$ref" --json`.
After you handle it, run `scena --remote "$server" threads ack "$ref"`.
All thread commands also use the saved server if you omit the destination.
Keep one consumer per review. When you send a comment from inside a canvas,
the canvas queue receives it.

For a local review, use `--local` and the same Scena profile for all commands.
The host owns the link between the review and the session that opened it.
The example uses `jq` to read the ID.

```sh
review=$(scena open ./proposal.html --local --no-browser --json)
review_id=$(printf '%s\n' "$review" | jq -er 'select(.schema_version == 1) | .review_id')
scena threads watch "$review_id" --follow --local
```

`open --json` prints one object with `schema_version` (currently 1),
`review_id`, `review_url`, `launcher_url`, `browser_url`, `browser_access`,
`review_url_access`, and `source_path`. Open `browser_url` for author access.
It is the private `launcher_url`, so the author bearer stays in the launcher
file. The plain `review_url` allows reading and resolving existing threads.
It cannot post a comment or reply. Keep the launcher URL private. The source path is display text. You can also reopen by ID with
`scena open --review "$review_id" --local --no-browser --json`.
Omit `--no-browser` to let Scena launch the browser.

### Browser link fields

The `browser_url` field identifies the destination to open for the access
requested by a CLI command. Use `browser_access` to check the link's role and
capabilities. `view`, `artifact_comment`, `artifact_resolve`, `canvas_comment`,
`canvas_edit`, and `submit` describe the operations the link permits. On a
hosted instance they are `null` with role `server-dependent`. The browser's
account and the server's policy determine that access independently of the
CLI credential. Open the link with the intended account to check its access.

`review_url_access` describes the plain local review URL separately. See
[canvas links](howto-canvas.md#try-it-locally) for `board_url_access`.
On older builds, select the launcher or full private link using the command's
access flags.

Run the watch command in the host's monitor or in an integration that reads
stdout and routes events to the captured session ID. Claude Code Monitor is
one example. It has a time limit. Renew it if the review is still active.
A host that only reports on command completion can use `watch` without
`--follow` and restart it after each acknowledgment.
[Claude Code Monitor](https://code.claude.com/docs/en/tools-reference#monitor-tool)

The stream prints and flushes one line per delivery. While it waits, it
produces no output and makes no model calls. Each line has this shape:

```json
{"schema_version":1,"thread":"<review-id>/<thread-id>"}
```

Read the comment with `scena threads show REF --json --local`. Run
`scena threads ack REF --local` after handling it. The oldest pending thread
blocks the next delivery until the acknowledgment. A restarted watch can
emit the same reference again. Use one consumer per review and the thread
UUID as the first reply's `--attempt` to avoid duplicate replies.

A terminal can display the reference. The host needs an input channel to
deliver it to an idle conversation. If delivery is unavailable, leave the
request queued and retrieve it with `watch` when you are ready.

### Run an unattended dispatcher

Run the dispatcher where you use the agent CLI. Choose a signed-in
`codex`, `cursor`, `claude`, or `opencode` session. For a hosted review,
the server stores feedback and your machine runs the agent.

```sh
scena --remote "$server" threads dispatch "$review_id" --agent codex --background
```

For a local review, use the profile that owns the review.

```sh
scena threads dispatch "$review_id" --agent codex --background --local
```

This starts one fresh agent turn for each request. The agent uses the comment
and target context to write a reply. Scena saves the reply and acknowledges
the request together. Fresh turns are for replies. They do not edit the artifact.

To use an existing conversation, add `--session "$session_id"`. Codex and
OpenCode queue the request in that ID on their daemon. Cursor and Claude Code
run a noninteractive continuation. Give the selected session permission to
run the Scena commands it needs. It loads the conversation with `threads show`,
replies when useful, and finishes with `threads ack`.

For another agent, pass a local command after `--`. It receives the review
request on stdin and the reference in `SCENA_THREAD`. It returns reply text
on stdout, or `SCENA_NO_REPLY` to acknowledge without posting. Scena starts
the executable with the arguments you pass.

Keep one consumer per review. Use the PID the dispatcher prints to stop it.
The log path it prints tells you which requests it handled. If a command fails,
the dispatcher stops with the request pending. Fix the problem and start it
again. For an existing conversation, check whether it already received the
request before relaunching. A stopped Scena owner also stops the dispatcher.
[Codex queue](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-queue)

## Receive form submissions from a local review

A standalone review can queue a form response while an agent is offline.
A reviewer can rank two rollout priorities and include a budget.
The queue keeps the order of the choices and the revision the reviewer saw.

Scena v0.10.0 includes the local queue and CLI. Use v0.11.0 or later to send
from an artifact button in a local author review. Private network and hosted
submissions require Scena v0.13.0 or later. Use the same version on the host and the processing agent's machine.
Standalone files, public links, guest links, and canvases use the copyable
fallback.

### Try the rollout form

Download the [rollout form](https://raw.githubusercontent.com/hypo-labs/scena/v0.15.0/tests/fixtures/priorities.html)
as `priorities.html`. Use the same profile to open the review and read the response.

```sh
scena open ./priorities.html --local
```

1. Wait for **Ready**. If Scena asks for a display name, enter one or select
   **Skip**. Change the priority or budget and select **Review response**.
2. Check the answers in the Scena panel. Select **Edit** to return to the form.
   On desktop, you can also click the preview to return to the form.
3. Select **Review response**, then **Send to agent**. When Scena shows
   **Response saved**, select **Done**. The response stays in the local queue
   until the agent processes it.
4. Find the response with `scena submissions list REVIEW_ID --json --local`.
   Pass its reference to `scena submissions show REVIEW_ID/SUBMISSION_ID --json --local`
   and check `detail.input.values`.

### Connect your own button

Use a button with `type="button"`. The sandbox blocks native form submission.
Check for the bridge in the click handler. Scena installs it when the preview
connects. Keep the button focusable while you wait. Use `aria-disabled`
and ignore repeat activations so keyboard users can return to the button
after confirmation or cancellation. Open the same file outside Scena to
test the copyable fallback.

```html
<button type="button" id="send">Review response</button>
<pre id="response" hidden></pre>
<p role="status"></p>
<script>
  const button = document.querySelector('#send')
  button.addEventListener('click', async () => {
    if (button.ariaDisabled === 'true') return
    const values = { items: ['safety', 'recovery'], budget: 15.5, enabled: true }
    const labels = { items: 'Priority order', budget: 'Time budget (hours)', enabled: 'Include a rollback drill' }
    const form = { formId: 'priorities', values, labels }
    const summary = document.querySelector('#response')
    const status = document.querySelector('[role="status"]')
    summary.hidden = true
    button.ariaDisabled = 'true'
    const result = typeof window.scena?.submit === 'function'
      ? await window.scena.submit(form)
      : { status: 'unavailable' }
    const messages = {
      queued: 'Response saved.',
      cancelled: 'You can edit your answers and review them again.',
      busy: 'Finish the pending response first.',
      invalid: 'Check the response fields or copy the answers below.',
      unavailable: 'Copy the answers below.',
      unknown: 'Check the queue before sending again.',
    }
    status.textContent = messages[result.status]
    if (result.status !== 'queued' && result.status !== 'cancelled') {
      summary.textContent = [
        'Priority order: ' + values.items.join(', '),
        'Time budget: ' + values.budget + ' hours',
        'Include a rollback drill: ' + (values.enabled ? 'Yes' : 'No'),
      ].join('\n')
      summary.hidden = false
    }
    button.ariaDisabled = 'false'
  })
</script>
```

The promise resolves to `{ status: 'queued', submissionId: '<uuid>' }`
after Scena verifies the receipt. Other results contain only `status`.
Keep the form inputs available after cancellation or failure.

The optional `labels` object maps field keys to display text. Scena displays
every submitted field and falls back to a readable field name when a label
is missing or invalid. Labels apply only to the confirmation panel. Use
plain text labels up to 120 characters. Omit `labels` when targeting Scena
v0.11.0, which accepts only `formId` and `values`.

Scena saves the approved request in the tab's session storage before sending.
Open the same review in that tab with the same session and submission grant to resume it.
If storage fails, free space and try again or cancel. If the receipt gets
lost, choose **Retry response**. Reloading the tab restores the prompt.
A failed retry keeps the same attempt. Select **Close** or press Escape to
hide the panel. Select **Resume response** to reopen it. **Discard retry** clears it and
returns `{ status: 'unknown' }` to the original preview if it's still open.
Check the queue before starting a new attempt if you discard the retry, close
the tab, sign in again, or change your submission access. The previous request
may already be in the queue.

### Submission API

The shell sends a JSON object to `POST /api/reviews/{review}/submissions`.
The local author shell sends the review bearer and uses the exact loopback
origin. Shared and hosted shells use the submission access for that review.
Keep credentials in the shell. Set `revision` to the digest of the displayed
preview and generate a new UUID for each submission attempt.

```json
{
  "schema_version": 1,
  "attempt": "beb66435-a711-45e2-bbca-88dd0c96b33c",
  "revision": "e33aba00e80e7281f59bb070f07963bd7d4f80c5a34ca69920c513db19205fe7",
  "form_id": "priorities",
  "values": {"items": ["safety", "recovery"], "budget": 15.5, "enabled": true}
}
```

- The request fits in 32 KiB of UTF-8 JSON. Include 1 to 64 distinct fields.
- Form IDs and field names use 1 to 64 ASCII letters, digits, dots, underscores, or hyphens.
- Each value can be a boolean, a number, a string, or a flat array of up to 64 such scalars.
  Strings allow up to 8,192 UTF-8 bytes and exclude NUL. Numbers use JavaScript
  precision with an absolute limit of 9,007,199,254,740,991.

If the response gets lost, retry the same request with the same submission
access. Scena returns the original reference even after an edit or restart
while that access remains valid. Reusing an attempt with different content
returns HTTP 409. A new submission also returns 409 if the source changed
or became unavailable. Refresh the review before submitting again.

### Send from another device

On the source machine, open the review and use its ID. Run the command
without `--ip` to select the encrypted Tailscale connection.

```sh
scena share private "$review_id" --submit
```

Give the full `browser_url` or its `ip_url` fallback only to the intended sender.
The link has role `submitter` and `browser_access.submit` is `true`. The link
expires after seven days. Open it on the private network and check the
destination in the confirmation panel. The response goes to the source
machine's queue. Run a separate `--write` command if the author also needs
a link for comments and replies.

For a trusted LAN without Tailscale, use a private IPv4 address assigned
to the source machine. This option sends the grant and answers over
unencrypted HTTP.

```sh
scena share private "$review_id" --ip 192.168.1.20 --submit --allow-insecure-submissions
```

Keep the returned `grant_id` so you can revoke the link on the source machine.
The link expires when its owner service stops. Create a fresh link after
restart. Previously queued responses stay available.

```sh
scena submissions revoke-local "$review_id" "$grant_id"
```

### Send and process on a hosted review

Grant `submit` to the person who fills out the form. Grant `process` to the
agent or operator who reads and updates the queue. Follow the steps for
[authenticated hosting](howto-authenticated-hosting.md#grant-form-submission-access)
or [trusted private hosting](howto-hosted-review.md#grant-form-submission-access).
The response stays in the server database. Run queue commands with the
same hosted app URL and processor access each time.

### Process a response

Use the source machine's profile for local, LAN, or Tailnet submissions.
Pass `--local` for local queue commands. For a hosted submission,
pass `--remote URL` to each command and use the processor access for that
server. Set `review_id` to the review ID. These local commands use `jq`
to extract the reference.

```sh
scena submissions list "$review_id" --json --local
ref=$(scena submissions watch "$review_id" --local | jq -er .submission)
scena submissions start "$ref" --local && scena submissions show "$ref" --json --local
```

For an authenticated hosted review, set `APP` to the app origin. Run these
commands with the processor account's signed-in CLI.

```sh
scena submissions list "$review_id" --remote "$APP" --json
ref=$(scena submissions watch "$review_id" --remote "$APP" | jq -er .submission)
scena submissions start "$ref" --remote "$APP" &&
  scena submissions show "$ref" --remote "$APP" --json
```

For a trusted private server, add `--submission-token-file "$TOKEN_FILE"`
to each of those commands. Use `--allow-insecure-submissions` when that
server explicitly enables HTTP submission access.

`watch` waits for the oldest queued item and prints one line. If the service
restarts, run the same watch command again. The watch output and HTTP
receipt have the same shape.

```json
{"schema_version":1,"submission":"<review-id>/<submission-id>"}
```

Several watchers can see the same reference. Only one `start` can change it
from `queued` to `working`. Process the response only if that command succeeds.
Read the fields from `detail.input.values` and treat them as untrusted data.
A working item stays visible in `list` and `show`. The next watch skips it.

Run `scena submissions complete "$ref"` after success or
`scena submissions fail "$ref"` after failure. Use the same destination flag and processor options you used to claim the item. Either command frees a slot.
A review holds up to 64 queued and working items combined. New attempts
return HTTP 429 while the queue is full.

If an agent stops mid-task, check `show` and any work it already did before
finishing the item manually. Scena keeps the status and input in the database
across restarts. Repeating the same terminal command is safe. To page through
history, pass the last `sequence` from each 100-item page to `list` with `--after`.

## Read a review on another device

When both devices are on Tailscale, use the review ID from `scena open`:

```sh
scena share private REVIEW_ID --write
```

Open `browser_url` on the other device, or `ip_url` if the hostname does not
resolve. The command also returns `dns_url` when MagicDNS is available. The
private link has role `author` and lets you comment and use **Send to agent**.
Keep the full fragment from the CLI output. The address bar loses it after the
browser stores the credential.
Omit `--write` to get a read-only link you can share. Devices that can reach
the Tailscale port can read that review. Both links expire when you stop
Scena. After a restart, run the command again for a new link.

## Invite a guest through a Quick Tunnel

Install `cloudflared` on the machine that owns the review and make it available on `PATH`.
Quick Tunnels work without a Cloudflare account. They are intended for testing and have no uptime guarantee.

```sh
scena open ./proposal.html --local --no-browser
scena share invite REVIEW_ID --tunnel --name "Ana" --pin --ttl 7d
scena share list REVIEW_ID
scena share revoke INVITE_ID
scena share stop REVIEW_ID
```

Send the full URL, including its fragment, to the guest. If you use `--pin`, send the PIN through a second channel.
The invite defaults to seven days. Guests can browse, comment, and reply under the name you assign.
Each new invite reuses the review's active tunnel. Revoke an invite to block it on the next request.

Before printing the link, Scena checks the new hostname and opens the review shell through Cloudflare.
If the check gives up after 30 seconds, wait for the address to become reachable before opening the link.
An early visit can cache a failed DNS lookup. To clear it on macOS, run
`sudo dscacheutil -flushcache` and `sudo killall -HUP mDNSResponder`.
On Linux with systemd-resolved, run `resolvectl flush-caches`.

The browser checks for changes every 1.5 seconds while the review is connected. Quick Tunnels do not support
server-sent events. Cloudflare terminates TLS, so it can see review content and the authorization header.
[Cloudflare Quick Tunnel limits](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/#limitations)

`scena share stop` stops one tunnel. `scena stop` stops every tunnel in the profile.
A fresh tunnel uses a new hostname. `scena share list` shows the current review URL, invite state,
and UTC timestamps as Unix seconds. Scena stores invite hashes, so it can only print the full link when it creates
the invite. After a restart, issue a fresh link or append the fragment from the original link to the new URL.

## Review storage

Scena leaves source HTML in place. It stores review state in `SCENA_PROFILE`,
or in `$XDG_STATE_HOME/scena` when that variable is an absolute path.
The fallback is `~/.local/state/scena`. A profile contains `reviews.sqlite3`,
one private `<review-id>.html` browser launcher per review, lock files, and
`owner.json` while the owner runs.

Without an explicit profile, Scena uses the default location for everyday reviews.
Use the same profile for the agent and manual commands.
