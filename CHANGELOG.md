# Changelog

## Unreleased

- Dock canvas arrows to shapes, notes, text and images. The target highlights before you release, the arrow follows the object when it moves, and you can drag either end to reconnect it. Type a label inside a rectangle, ellipse or diamond, and let notes, shapes and text boxes grow as you type. [Canvas guide](https://github.com/hypo-labs/scena/blob/main/docs/misc/howto-canvas.md#navigate-the-canvas)

## v0.12.0

- Review form responses in a panel inside your local review. Edit the form before sending or resume a retry after reloading.
- Find open reviews by their artifact or canvas title in the browser tab.

Run `scena update` to upgrade the CLI. For a hosted instance, back up your data and use `ghcr.io/hypo-labs/scena:v0.12.0`.

## v0.11.0

- Select text while browsing an artifact and choose **Comment** to start a thread on that passage.

- Send a response from a form inside an HTML artifact in a local author review. Scena shows the values before you confirm. The artifact displays the receipt after the response enters the agent queue. [Try the rollout form](https://scena.marcos.id/docs/delivery/#try-the-rollout-form)
- Recover the same receipt if the browser loses the connection after sending. If you reload the tab, Scena restores the retry prompt with the original values.

Run `scena update` to upgrade the CLI and an eligible copy of the Scena skill. Restart your agent so it loads the updated skill. For a hosted instance, back up your data and update the image to `ghcr.io/hypo-labs/scena:v0.11.0`.

## v0.10.0

- Collect structured form responses in a local artifact review. Run `scena submissions list` to see queued responses or `scena submissions watch` to wait for the next one. Responses stay on disk across restarts. [Local submission guide](https://scena.marcos.id/docs/delivery/#receive-form-submissions-from-a-local-review)
- `scena update` reports the CLI and skill results separately. It updates an eligible copy of the Scena skill and backs up the previous copy, including local edits, in your profile. Use your skill manager for installations it manages. [Update guide](https://scena.marcos.id/docs/update/)

Run `scena update` to upgrade the CLI. Run it again with v0.10.0 to update an eligible copy of the skill, then restart your agent to load it. For a hosted instance, back up your data and update the image to `ghcr.io/hypo-labs/scena:v0.10.0`.

## v0.9.0

- Keep reviews, comments and canvases in PostgreSQL so you can replace the Scena container without copying its local disk. The Kubernetes example uses one Scena replica. [PostgreSQL hosting guide](https://github.com/hypo-labs/scena/blob/v0.9.0/docs/misc/howto-postgres.md)
- Store new HTML revisions, canvas images and context screenshots on a persistent filesystem or in an S3-compatible bucket. You can enable either store with SQLite or PostgreSQL. Scena can still read artifacts already stored in the database. [Artifact storage guide](https://github.com/hypo-labs/scena/blob/v0.9.0/docs/misc/howto-artifact-storage.md)
- Fit a canvas to the window and keep its card controls usable at low zoom. Narrow cards put their actions in a menu. The tool strip brings the active tool into view when you use a shortcut.
- See where a thread points after someone changes its attachment. You can expand the original excerpt and jump to the current target. The composer also makes it clear when a comment will go to an agent.
- Keep browsing the last loaded catalog results if a refresh fails temporarily. Retry an artifact search on the canvas without retyping it.

Run `scena update` for the CLI. For a hosted instance, back up your data and update the image to `ghcr.io/hypo-labs/scena:v0.9.0`. Keep your existing volume and both origins. SQLite remains the default. Moving an existing SQLite instance to PostgreSQL requires a separate data migration.

## v0.8.0

- Open **Artifacts → New canvas** to compare HTML previews on a shared board. Connect them with arrows, group them in frames, or add sticky notes, drawings and images. You can still open each artifact on its own.
- Comment on a selection, an area or an element inside a preview. Check **Send to agent** to queue the conversation with its visual context. Follow progress in **Threads → Agent** and reply in the same thread.
- Share a local canvas over Tailscale or publish a copy to a Scena server. Agents can inspect the board, show their cursor and selection, and receive requests through the CLI.
- The Scena skill now checks how your agent session can receive feedback. It explains which sources it can monitor and when it needs to check manually.

Run `scena update` for the CLI. To update the skill, rerun the installer with `--with-skill` or use `npx skills update`.

For self-hosting, back up the database before upgrading to `ghcr.io/hypo-labs/scena:v0.8.0`. Keep the existing data volume and both origins. If you migrate a trusted server to authenticated hosting, finish pending canvas requests first. The migration closes anonymous requests and preserves the original queue in the backup.

## v0.7.1

- Agent comments and replies show a robot icon. In authenticated reviews, the label includes the account name, such as **Marcos's agent**.
- The default Google sign-in button now reads **Continue with Google**.
- The self-hosting skill now walks through verifying a backup on separate storage before upgrading the existing deployment.

Run `scena update` to update the CLI. The server image is now `ghcr.io/hypo-labs/scena:v0.7.1`. To upgrade a hosted instance, back up your data and replace the full image reference in your deployment. Keep the existing volume and access mode.

## v0.7.0

- Open **Artifacts** on your server to browse HTML previews, search by title, or switch to a compact list. Each visible preview runs the artifact in an isolated frame.
- Use **Reviews** to read the latest comment or reply on each artifact. Turn on **Open only** to find discussions that still need a response.
- Open an artifact in the full browser window. Select the chevron at the bottom to comment or read threads. On a server, the grid icon takes you back to **Artifacts**.
- Check which account will become the first administrator before you confirm the setup code. Sign-in, invitations, and access requests now use the same layout.

Run `scena update` to update the CLI. For a hosted instance, back up your data and update the server image to `ghcr.io/vmarcosp/scena:v0.7.0`. Keep the existing volume and access mode.

## v0.6.1

- Back up a running private server with `scena hosted backup`. Check the snapshot with `scena hosted doctor --backup` and restore it to empty storage. Restoring preserves the access mode and revokes authenticated sessions and credentials.
- Run `scena hosted doctor --private-ip ADDRESS` from a trusted device to check the app and preview ports.
- Check data ownership and permissions before upgrading. Scena rejects group or world writable data directories and database files readable by other users. For a private v0.6.0 server, [copy the volume before upgrading](https://scena.marcos.id/docs/hardening/).
- Add `--verify-provenance` to the installer to require a GitHub attestation for the downloaded archive. The default install still checks SHA-256.
- The [automation guide](https://scena.marcos.id/docs/authenticated-hosting/) now saves the credential ID for revocation.

## v0.6.0

- Ask the Scena skill to open your first review, or run `scena start` to try the built-in sample. Pass a file or folder to review your own HTML. The terminal wizard and headless commands support local reviews, private links and hosted instances.
- Share one review over a LAN, VPN or Tailscale while your computer stays online. Keep author links on your own devices. For a guest who needs to comment, create a named invite with `scena share`.
- Run `scena hosted setup` to keep reviews on a private server with one IPv4 address and two HTTP ports. Anyone who can connect has full access to every review. Keep both ports off the public internet.
- For sign-in on a private or public network, use two HTTPS hostnames with Google or OIDC. Provider-assigned names work when TLS and callback registration allow them. Compose can deploy directly. Portainer and Fly.io generate files for deployment on the platform.
- Existing instances keep their current storage and authentication. Use **Existing server** to publish to one. Trusted reverse proxies must preserve the original Host header. The CLI no longer follows HTTP redirects when uploading reviews.

[Choose a setup for your first review](https://scena.marcos.id/docs/start/)

## v0.5.0

- Run `scena hosted setup` to generate files for Docker Compose, Portainer or Fly.io. Choose Caddy or your own proxy. With Compose, add `--deploy` to start a new local instance.
- Check storage, backups, sign-in and both HTTPS origins with `scena hosted doctor`. Publish a sample with `scena hosted first-review`.
- Use the Linux image for amd64 or arm64. The `scena-hosting-v0.5.0.tar.gz` archive includes deployment files pinned to the image digest.
- Explore [how self-hosting works](https://scena.marcos.id/examples/self-hosting/). Download the interactive HTML guide or install the optional `scena-self-host` operator skill from the [deployment guide](https://scena.marcos.id/docs/deploy/).

Run `scena update` to update your CLI. For an existing server, [back up the database](https://scena.marcos.id/docs/authenticated-hosting/#upgrade-back-up-or-restore) before changing the image. Keep the same Compose project and volume. Trusted servers still require an explicit migration to enable sign-in.

## v0.4.0

- Run an authenticated Scena instance with Google or another OpenID Connect provider. Create organizations, invite reviewers, and grant access per artifact. Share a specific revision through a public link and withdraw it from **Manage access**. [Authenticated hosting guide](https://github.com/hypo-labs/scena/blob/v0.4.0/docs/misc/howto-authenticated-hosting.md)
- Sign in from the CLI with `scena auth login`. Issue expiring credentials scoped to one review for automation.
- Open a thread to scroll to its target in the preview. Thread titles for text selections use the first eight words, up to 72 characters. Scena can now match unique authored anchors across revisions even when the target has no captured text.
- Run `scena update` to see progress in the terminal while Scena downloads and installs the update.
- Choose Paper, Folio, Index, Signal, or Punch with a named taste such as `--taste folio` in the Scena skill. [Taste examples](https://scena.marcos.id/#tastes)
- Browse the new site for interactive artifacts and searchable guides. [Scena documentation](https://scena.marcos.id/docs/)

Run `scena update` to upgrade the binary. Reopen active reviews after the service restarts. Update the skill through your original installation method to use named tastes. If you are moving a trusted-network instance to authenticated hosting, stop the server and follow the migration steps in the hosting guide.

## v0.3.0

- Run `scena threads list REVIEW_ID --json` to read every comment and reply in a local or hosted review. The list includes resolved threads and comments posted without **Send to agent**.
- Run `npx skills add hypo-labs/scena` to install the public Scena skill on its own.

Run `scena update` to upgrade the binary. Reopen any active reviews after the server restarts.

## v0.2.0

- Reviews fill the viewport on desktop and mobile. Collapse the toolbar to a chevron centered along the bottom edge.
- Choose **Comment** to select a target. Choose it again or press Escape to return to the artifact controls.
- Use **Preview options** to change the controls theme or check the revision on any screen.
- Invoke the Scena skill with `--taste` to use the Paper visual style in an artifact.

Run `scena update` to upgrade. Reopen any active reviews after the server restarts.

## v0.1.1

- Desktop reviews give the artifact the full viewport. Browse, Comment, and Threads float at the bottom.
- The Inbox and conversations float over the artifact. Opening them keeps the artifact's size and scroll position.
- Preview options holds the review theme and the current revision on desktop.

## v0.1.0

First public release of Scena. Download the CLI for Linux or macOS on x86-64 or ARM64.

- Open a local HTML artifact and review it in the browser. The preview refreshes when you save.
- Comment on an element or text passage. Give your coding agent the thread reference so it can read the feedback.
- Reopen reviews and resolve threads. Your HTML file stays portable outside Scena.
- Invite a guest to review over a tunnel, or publish to a Scena server on a private network.
- Install the optional Scena skill to get interactive and document HTML starters.
