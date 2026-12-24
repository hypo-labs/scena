# Troubleshooting

Check the source file, the review service, and the browser connection in that order when a review fails to open or update.

## Scena rejects the HTML

Check the path first. If you pass a directory, Scena looks for `index.html` inside it. If the error names an unsupported resource, inline or embed that dependency and reopen the file. Check that the file is UTF-8 and at most 5 MiB. See [portable HTML](/docs/portability/).

## The browser tab is disconnected

Use the same [profile](/docs/profiles/) that opened the review. Set `review_id` to the saved ID.

```sh
scena open --review "$review_id" --local
```

If you use `--no-browser`, open the private launcher on the machine running Scena. A remote browser needs a route to that machine. See [local reviews](/docs/local/) for access from a headless host.

## A save leaves the old preview visible

Scena keeps the last valid revision if the file disappears or the new version fails validation. Restore a valid file to its original path to resume live updates. If you moved the file on purpose, open it at the new path to start a separate review.

If the preview reports **Blocked resource**, remove the runtime dependency named in the message. Try your main interaction from a copied file with the network off.

## An agent cannot find a thread

Check both IDs with `scena threads list "$review_id"`. Enter the reference as `<review-id>/<thread-id>`. For a local review, check `SCENA_PROFILE` in both the agent and the terminal. For a hosted review, check the app URL in `scena default show` or the explicit `--remote` flag. See [threads](/docs/threads/).

## A guest link fails

Confirm Scena still runs in the original profile and `cloudflared` is available on `PATH`. Check `scena share list "$review_id"` for the invite state. Send the full URL from the create command, with the fragment. After a restart, create a fresh invite and send the new URL. See [sharing](/docs/sharing/).

## A hosted review fails to load

Check the release first. If `scena hosted setup --help` fails, see [Build from a checkout](/docs/deploy/#build-from-a-checkout). For a running instance, test both HTTPS names from the reviewer's network.

```sh
scena hosted doctor --public-url https://reviews.example.org \
  --preview-origin https://preview.example.org --json
```

| Symptom | Next check |
| --- | --- |
| The app works but the preview stays blank | Check the preview DNS record, certificate and Host header. Route both names to the same instance. |
| Comments arrive only after reloading | Sign in on the CLI and repeat the check with `--review ID`. Disable response buffering for the event stream. |
| Login returns a redirect error | Compare the registered callback URL with the one printed by setup. Check the provider ID and app hostname. |
| The container exits after an upgrade | Check the original project name, volume and UID 568 permissions. Preserve the data and [rehearse a restore](/docs/authenticated-hosting/#upgrade-back-up-or-restore). |
