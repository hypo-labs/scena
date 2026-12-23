# Publish to a hosted instance

Publish portable HTML to a Scena server when reviewers need access while your machine is offline. The hosted instance keeps the published revisions and threads. Keep the editable source in your workspace.

## Publish a new review

Set the app URL in your shell or pass `--remote` on an individual command.
For a [trusted-network instance](/docs/self-hosting/), publish directly.

```sh
export SCENA_REMOTE=http://192.168.1.20:8787
scena publish ./proposal.html --title "Rollout proposal"
```

For an [authenticated instance](/docs/authentication/), sign in and choose an
organization where you can publish.

```sh
export SCENA_REMOTE=https://reviews.example.org
scena auth login
scena auth status
scena org list
```

Set `ORG_ID` to the ID of an organization where you have a role. With
multiple memberships, you must pass `--organization` for a new review.
Set it in scripts before a second organization adds your account.
The default for invitations has no effect on publishing.

```sh
scena publish ./proposal.html --organization "$ORG_ID"
```

For a new team, an administrator can run
`scena hosted first-review --create-organization Product` to create an
organization and publish the sample.

Replace the example URLs with your instance URL. Save the printed review ID
and open the review URL with the intended account. See [authentication](/docs/authentication/)
for the access model.

## Publish another revision

Edit the original file, set `review_id` to the saved ID, and publish to that review.

```sh
scena publish ./proposal.html --review "$review_id"
```

The URL and threads stay with the same review. Open browser tabs refresh when the server signals the new revision. Publishing an HTML file creates or updates a hosted review independently of any local threads on that file.

## List and export

```sh
scena list
scena export "$review_id" -o ./exported.html
```

The export contains the current portable HTML. The hosted instance retains the conversation. Set `thread_ref` to a browser reference, then run `scena threads show "$thread_ref" --json` with the same remote URL to read the feedback.
