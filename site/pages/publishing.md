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

Set `ORG_ID` to the organization's ID, then publish.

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
scena list --remote "$APP_URL"
scena export "$review_id" --remote "$APP_URL" -o ./exported.html
```

The export contains the current portable HTML. The hosted instance retains the conversation. Set `thread_ref` to a browser reference, then run `scena threads show "$thread_ref" --remote "$APP_URL" --json` to read the feedback.
