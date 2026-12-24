# Publish to a hosted instance

Publish portable HTML to a Scena server when reviewers need access while your machine is offline. The hosted instance keeps the published revisions and threads. Keep the editable source in your workspace.

## Publish a new review

Use `--remote` with the app URL to publish to a
[trusted-network instance](/docs/self-hosting/).

```sh
APP_URL=http://192.168.1.20:8787
scena publish ./proposal.html --remote "$APP_URL" --title "Rollout proposal"
```

For an [authenticated instance](/docs/authentication/), sign in and choose an
organization where you can publish.

```sh
APP_URL=https://reviews.example.org
scena auth login --remote "$APP_URL"
scena auth status --remote "$APP_URL"
scena org list --remote "$APP_URL"
```

Set `ORG_ID` to the ID of an organization where you have a role. With
multiple memberships, you must pass `--organization` for a new review.
Set it in scripts before a second organization adds your account.
The default for invitations has no effect on publishing.

```sh
scena publish ./proposal.html --remote "$APP_URL" --organization "$ORG_ID"
```

For a new team, an administrator can run
`scena hosted first-review --remote "$APP_URL" --create-organization Product` to create an
organization and publish the sample.

Replace the example URLs with your instance URL. Save the printed review ID
and open the review URL with the intended account. See [authentication](/docs/authentication/)
for the access model.

If you use the same server regularly, save it with
`scena default set --remote "$APP_URL"`. Add `--organization "$ORG_ID"`
to save an authenticated organization. Subsequent publish commands can use
that saved destination without the flag.

## Publish another revision

Edit the original file, set `review_id` to the saved ID and `APP_URL` to the original server. Publish to that review.

```sh
scena publish ./proposal.html --remote "$APP_URL" --review "$review_id"
```

The URL and threads stay with the same review. Open browser tabs refresh when the server signals the new revision. Publishing an HTML file creates or updates a hosted review independently of any local threads on that file.

## List and export

```sh
scena review list --remote "$APP_URL"
scena review export "$review_id" --remote "$APP_URL" -o ./exported.html
```

The export contains the current portable HTML. The hosted instance retains the conversation. Find the comment with `scena threads list "$review_id" --remote "$APP_URL"`. Set `thread_ref` to `<review-id>/<thread-id>`, then run `scena threads show "$thread_ref" --remote "$APP_URL" --json` to read the feedback.

## Transfer a local review with its history

Open your file-backed local review from its private launcher. Expand the
review controls, open Preview options, and choose **Transfer review**.

Enter the destination app URL. For an authenticated instance, first sign in
from the CLI using the same local profile. Select the organization where you
want to keep the review. Scena creates it with private access for your account.
On a trusted-network instance, anyone who can reach the instance can access
the review. Confirm that access before transferring.

If a local agent request is pending, Scena shows its thread reference and
keeps the review open for edits. Set `thread_ref` to that reference and read
the request with `scena threads show "$thread_ref" --local`. After handling it,
run `scena threads ack "$thread_ref" --local` and retry the transfer.
[Resolving the thread](/docs/threads/) leaves the request in the queue.

If you transferred a review with an older version of Scena, you can still
acknowledge pending requests in the original local profile. The hosted review
keeps the comments without sending them to an agent again.

Scena pauses local replies and accepted revisions during the transfer. It
copies the retained HTML revisions, comments, replies, and original targets.
You can interrupt the upload and retry from the same panel, including after
restarting the local service. Cancel contacts the destination before reopening
local writes. If the destination cannot be reached or your account is signed
out, the local history stays read-only until Scena can confirm the outcome.
If the destination already accepted the transfer, Scena completes the handoff.

The editable source stays in your workspace. Once the transfer completes,
choose **Open hosted review** to continue the conversation there. The local
review retains its transferred history as a read-only record.

Edit the source file and choose **Publish revision** in the transfer panel to
send a new revision to the same hosted review. The local revision selector
includes a copy of the acknowledged publication. Open the hosted review to
see its current discussion. Alternatively, use
`scena publish` with that hosted review ID and app URL. Local access links,
agent delivery state, and external connection approvals remain local. Grant
new access and connection permissions on the hosted instance as needed.
