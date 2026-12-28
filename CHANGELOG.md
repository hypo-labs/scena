# Changelog

## v0.20.0

On your phone, tap **Review** to open the [review toolbar](https://scena.hypolabs.co/docs/review/). Choose **Comment** to mark part of the artifact. Open **Threads** to read replies, then drag the Inbox down to close it. The panel follows your finger.

- On phones and desktop, the bell now sits inside the toolbar. **Share** stays beside **Threads** when you can manage access. The last button opens **Preview options**.
- Choose **Hide controls** on your phone to hide the Review button too. Press and hold the page for one second to bring it back. If your browser supports motion access, you can also shake your phone to hide or show the controls.
- Open another local review without entering your name or skipping the tour again. Scena remembers your choices in the same browser and profile, even when the port changes. Use the same hostname and keep cookies enabled. Writable Tailscale links keep their own preferences. You can change your name or replay the tour in **Preview options**.
- Add a hosted Scena instance to your Home Screen for a shortcut to the catalog. On team servers, the header shows the selected organization by name. Check that name before importing HTML or creating a canvas.

<video controls playsinline preload="none" poster="/assets/releases/v0.20.0-iphone.webp" style="aspect-ratio: 9 / 16; max-width: 32rem; margin-inline: auto" aria-label="Add a comment and drag the Inbox down on iPhone">
  <source src="/assets/releases/v0.20.0-iphone.webm" type="video/webm">
  <source src="/assets/releases/v0.20.0-iphone.mp4" type="video/mp4">
</video>

[Watch the iPhone demo](https://scena.hypolabs.co/assets/releases/v0.20.0-iphone.mp4).

<video controls playsinline preload="none" poster="/assets/releases/v0.20.0-android.webp" style="aspect-ratio: 5 / 8; max-width: 32rem; margin-inline: auto" aria-label="Hide and restore the toolbar with a long press and simulated motion">
  <source src="/assets/releases/v0.20.0-android.webm" type="video/webm">
  <source src="/assets/releases/v0.20.0-android.mp4" type="video/mp4">
</video>

[Watch the Android tablet demo](https://scena.hypolabs.co/assets/releases/v0.20.0-android.mp4).

<video controls playsinline preload="none" poster="/assets/releases/v0.20.0-ipad.webp" style="aspect-ratio: 3 / 4; max-width: 32rem; margin-inline: auto" aria-label="Open notifications and change settings on iPad">
  <source src="/assets/releases/v0.20.0-ipad.webm" type="video/webm">
  <source src="/assets/releases/v0.20.0-ipad.mp4" type="video/mp4">
</video>

[Watch the iPad demo](https://scena.hypolabs.co/assets/releases/v0.20.0-ipad.mp4).

<video controls playsinline preload="none" poster="/assets/releases/v0.20.0-desktop.webp" aria-label="Keep a display name across Tailscale ports and check the import destination on a team server">
  <source src="/assets/releases/v0.20.0-desktop.webm" type="video/webm">
  <source src="/assets/releases/v0.20.0-desktop.mp4" type="video/mp4">
</video>

[Watch the desktop demo](https://scena.hypolabs.co/assets/releases/v0.20.0-desktop.mp4).

Run `scena update` to update the CLI. If you installed the Scena skill through a skill manager, update it there and restart your agent.

**Self-hosting.** [Back up your database and external artifact files](https://scena.hypolabs.co/docs/operations/#back-up-before-an-upgrade) before upgrading to `ghcr.io/hypo-labs/scena:v0.20.0`. Upgrading from v0.19.0 requires no configuration changes or database migrations.

## v0.19.0

Send feedback from a hosted HTML review to a coding agent. Select **Send to agent** and choose **Post and send**. The local CLI delivers the comment to a watching agent with access to the review. In a canvas, you can reopen a saved HTML thread and resume an interrupted send from the same browser tab. [Set up agent delivery](https://scena.hypolabs.co/docs/agents/).

- Open **Home** and choose **With comments** to find items with a thread, including canvases. On team servers, use **My items** to see what you created. The [glossary](https://scena.hypolabs.co/docs/glossary/) describes each view.
- On a review, open **Share** beside **Threads**. Comment actions are visible on each message, and Scena asks before deleting one.
- Select text across formatted phrases and line breaks. Existing comment pins return when Scena can verify the same selection after a reload.
- Find HTML used only by one visible canvas inside that canvas. Other artifacts appear in the catalog with their original publisher when Scena has that information. Canvas thumbnails can reuse a previous load while access remains the same.
- If a creation or import loses its response, choose **Retry canvas** or **Retry import** in the same dialog to recover the result without creating a duplicate. Scena also warns before reloading a canvas with unsaved text.
- Resolve pending local feedback before transferring its review. If publishing a canvas stops partway through, the CLI reports the IDs of objects the server already confirmed.
- Reviews, canvases, and administration share button sizes, keyboard focus, and form feedback. Comment and reply fields use the same Markdown hint and character limit message. The canvas keeps the **Add artifact** action legible when the picker is open.

<video controls playsinline preload="none" poster="/assets/releases/v0.19.0-desktop.webp" aria-label="Send feedback, share a review, and retry an interrupted request on desktop">
  <source src="/assets/releases/v0.19.0-desktop.webm" type="video/webm">
  <source src="/assets/releases/v0.19.0-desktop.mp4" type="video/mp4">
</video>

[Watch the desktop demo](https://scena.hypolabs.co/assets/releases/v0.19.0-desktop.mp4).

<video controls playsinline preload="none" poster="/assets/releases/v0.19.0-android.webp" style="aspect-ratio: 27 / 40; max-width: 32rem; margin-inline: auto" aria-label="Send feedback, share a review, and retry an interrupted request on Android tablet">
  <source src="/assets/releases/v0.19.0-android.webm" type="video/webm">
  <source src="/assets/releases/v0.19.0-android.mp4" type="video/mp4">
</video>

[Watch the Android tablet demo](https://scena.hypolabs.co/assets/releases/v0.19.0-android.mp4).

<video controls playsinline preload="none" poster="/assets/releases/v0.19.0-ipad.webp" style="aspect-ratio: 3 / 4; max-width: 32rem; margin-inline: auto" aria-label="Send feedback, share a review, and retry an interrupted request on iPad">
  <source src="/assets/releases/v0.19.0-ipad.webm" type="video/webm">
  <source src="/assets/releases/v0.19.0-ipad.mp4" type="video/mp4">
</video>

[Watch the iPad demo](https://scena.hypolabs.co/assets/releases/v0.19.0-ipad.mp4).

<video controls playsinline preload="none" poster="/assets/releases/v0.19.0-iphone.webp" style="aspect-ratio: 9 / 16; max-width: 32rem; margin-inline: auto" aria-label="Send feedback, share a review, and retry an interrupted request on iPhone">
  <source src="/assets/releases/v0.19.0-iphone.webm" type="video/webm">
  <source src="/assets/releases/v0.19.0-iphone.mp4" type="video/mp4">
</video>

[Watch the iPhone demo](https://scena.hypolabs.co/assets/releases/v0.19.0-iphone.mp4).

Run `scena update` to update the CLI. If you installed the agent skill through a skill manager, update it there and restart your agent.

**Self-hosting.** [Back up the database and external artifact files](https://scena.hypolabs.co/docs/operations/#back-up-before-an-upgrade) before upgrading to `ghcr.io/hypo-labs/scena:v0.19.0`. Keep your deployment settings. PostgreSQL upgrades its schema to 11 at startup and stores receipts for canvas creation and HTML imports. Before converting trusted SQLite hosting to authenticated hosting, [check for unfinished transfers](https://scena.hypolabs.co/docs/operations/).

## v0.18.0

On a team server, open **My artifacts** to find the HTML files you published and the canvases you created. **All artifacts** shows everything you can access. Switch between the two tabs without losing your search or filters. Use **Reviews** to return to a conversation.

<video controls playsinline preload="none" poster="/assets/releases/v0.18.0.webp" aria-label="Find your artifacts and comment on a passage">
  <source src="/assets/releases/v0.18.0.webm" type="video/webm">
  <source src="/assets/releases/v0.18.0.mp4" type="video/mp4">
</video>

[Watch the catalog and text selection demo](https://scena.hypolabs.co/assets/releases/v0.18.0.mp4).

Scena now recognizes more text selections around italics, line breaks and accented characters. If a selection starts at the edge of an italic phrase and Scena rejects it, try selecting a few words inside the phrase. The review toolbar stays in place as it opens. On phones, the notification button sits farther from the edge of the screen.

<video controls playsinline preload="none" poster="/assets/releases/v0.18.0-touch.webp" aria-label="Browse artifacts on iPad and read a thread on iPhone">
  <source src="/assets/releases/v0.18.0-touch.webm" type="video/webm">
  <source src="/assets/releases/v0.18.0-touch.mp4" type="video/mp4">
</video>

[Watch the iPad and iPhone demo](https://scena.hypolabs.co/assets/releases/v0.18.0-touch.mp4).

Scena keeps a single loading screen visible while it checks your session and opens the catalog, a review or a canvas.

Run `scena update` to update the local app.

**Self-hosting.** [Back up the database and external artifact files](https://scena.hypolabs.co/docs/operations/) before upgrading to `ghcr.io/hypo-labs/scena:v0.18.0`. Keep your current configuration. Scena adds catalog indexes at startup. Items without a recorded creator stay in **All artifacts**. Existing permissions stay the same.

## v0.17.0

Open a review or canvas and choose **Start tour** to leave your first comment. You can format comments and replies with Markdown. Open **Notifications** to jump back to a reply. For desktop alerts, open local Home and turn on **System notifications** in **Notification settings**.

<video controls playsinline preload="none" poster="/assets/releases/v0.17.0.webp" aria-label="Send feedback, arrange a canvas, transfer a review and manage organization access">
  <source src="/assets/releases/v0.17.0.webm" type="video/webm">
  <source src="/assets/releases/v0.17.0.mp4" type="video/mp4">
</video>

[Watch the v0.17.0 demo](https://scena.hypolabs.co/assets/releases/v0.17.0.mp4).

You can [transfer a local review](https://scena.hypolabs.co/docs/publishing/#transfer-a-local-review-with-its-history) to a server with its comments and saved revisions. The local copy becomes read-only. Keep editing the same source file and use **Publish revision** to update the hosted review.

On phones, you can keep a draft and select another element without losing access to the toolbar. The tour leaves the first conversation visible and you can exit while choosing delivery in landscape.

<video controls playsinline preload="none" poster="/assets/releases/v0.17.0-touch.webp" aria-label="Review a proposal on Android tablet, iPad and iPhone">
  <source src="/assets/releases/v0.17.0-touch.webm" type="video/webm">
  <source src="/assets/releases/v0.17.0-touch.mp4" type="video/mp4">
</video>

[Watch the touchscreen demo](https://scena.hypolabs.co/assets/releases/v0.17.0-touch.mp4).

On a canvas, connected shapes snap into alignment as you drag. Hold Ctrl or Command to move freely. Drag the midpoint of an arrow to bend it.

Run `scena update` and restart your agent to load the updated skill. If you use a skill manager, update Scena there too. The [CLI](https://scena.hypolabs.co/docs/cli/) groups commands by task. Commands that list `--agent` return JSON without prompts or a browser launch.

Use `scena default set --local` or `scena default set --remote URL` to save a destination across profiles. This replaces `SCENA_REMOTE`. [Preferences](https://scena.hypolabs.co/docs/configuration/) live in `config.json`. If you tried an unreleased TOML build, set your destination and notification preferences again.

Filter the catalog by organization. Instance administrators can see each account's organizations and include an organization in a sign-in invitation. Organization owners and administrators can [add existing accounts in bulk](https://scena.hypolabs.co/docs/authenticated-hosting/#manage-organization-membership). Owners can enable automatic membership at the next Google Workspace sign-in.

**Self-hosting.** Before upgrading to `ghcr.io/hypo-labs/scena:v0.17.0`, [back up the database and external artifact bytes](https://scena.hypolabs.co/docs/operations/#upgrade-to-organization-membership). Migration 010 runs at startup and preserves existing access. Keep your Google configuration. Before adding a second membership, pass `--organization ID` in scripts that publish new reviews.

## v0.16.1

Open local Home once with `scena`. You can now close that tab and still create canvases, edit, and comment in other tabs of the same browser profile. Run `scena` again after restarting the local service.

<video controls playsinline preload="none" poster="/assets/releases/v0.16.1.webp" aria-label="Create a canvas in a new tab">
  <source src="/assets/releases/v0.16.1.webm" type="video/webm">
  <source src="/assets/releases/v0.16.1.mp4" type="video/mp4">
</video>

[Watch the demo · Create a canvas in a new tab](https://scena.hypolabs.co/assets/releases/v0.16.1.mp4).

Run `scena update` to install the fix.

**Self-hosting.** This fix only affects local use. If you upgrade to `ghcr.io/hypo-labs/scena:v0.16.1`, follow your usual backup procedure. No configuration changes or migrations are required.

## v0.16.0

Run `scena` to open **Home** in your browser. Find a local review, create a canvas, or run `scena new "Product review"` to start drawing right away. Run `scena shortcut` to add Home to your desktop applications. If you opened a read-only local catalog, run `scena home` to regain author access. [Open Scena](https://scena.hypolabs.co/docs/install/#open-scena)

<video controls playsinline preload="none" poster="/assets/releases/v0.16.0-home.webp" aria-label="Open Home and draw several objects">
  <source src="/assets/releases/v0.16.0-home.webm" type="video/webm">
  <source src="/assets/releases/v0.16.0-home.mp4" type="video/mp4">
</video>

[Watch the demo · Open Home and draw several objects](https://scena.hypolabs.co/assets/releases/v0.16.0-home.mp4).

- **Keep drawing.** Place several shapes or sticky notes without choosing the tool again. Switch to **Select** when you finish. Large catalogs now refresh faster, and snapping and saving take less time on crowded canvases.
- **Send feedback to an agent.** Check **Send to agent** on a comment or reply. Use **Choose agent** to pick a connected session, then **Post and send**. In **Threads**, filter by **Agent** or forward a conversation without sending your unfinished reply. [Canvas guide](https://scena.hypolabs.co/docs/canvas/)

<video controls playsinline preload="none" poster="/assets/releases/v0.16.0-conversations.webp" aria-label="Send and follow canvas feedback">
  <source src="/assets/releases/v0.16.0-conversations.webm" type="video/webm">
  <source src="/assets/releases/v0.16.0-conversations.mp4" type="video/mp4">
</video>

[Watch the demo · Send and follow canvas feedback](https://scena.hypolabs.co/assets/releases/v0.16.0-conversations.mp4).

- **Comment on selected text.** Select a passage in a document or interactive HTML starter, including text in a table cell. Scena keeps the comment attached to the verified selection. If a temporary storage failure interrupts a local preview refresh, Scena retries without asking you to save again. [Review guide](https://scena.hypolabs.co/docs/review/)

<video controls playsinline preload="none" poster="/assets/releases/v0.16.0-review.webp" aria-label="Comment on a passage and see a local edit">
  <source src="/assets/releases/v0.16.0-review.webm" type="video/webm">
  <source src="/assets/releases/v0.16.0-review.mp4" type="video/mp4">
</video>

[Watch the demo · Comment on a passage and see a local edit](https://scena.hypolabs.co/assets/releases/v0.16.0-review.mp4).

- **Keep editing a shared canvas.** When a collaborator removes the preview you’re using, your next click can select a shape. Scena releases stored preview state for removed cards and retries closed event streams as capacity returns.
- **Export large drawings faster.** Choose PNG in **Export drawing**, then **Run in background**. You can keep editing while the export captures the drawing as it was when you started.

<video controls playsinline preload="none" poster="/assets/releases/v0.16.0-export.webp" aria-label="Select a shape and export a large canvas">
  <source src="/assets/releases/v0.16.0-export.webm" type="video/webm">
  <source src="/assets/releases/v0.16.0-export.mp4" type="video/mp4">
</video>

[Watch the demo · Select a shape and export a large canvas](https://scena.hypolabs.co/assets/releases/v0.16.0-export.mp4).

- **Manage hosted sign-in.** On authenticated servers, new accounts need an invitation by default. Existing accounts keep their access. In **Administration**, invite someone by email and provider, disable an account, or change the sign-in policy. A sign-in invitation alone grants no access to private work. [Manage sign-in](https://scena.hypolabs.co/docs/authentication/#manage-who-signs-in)

<video controls playsinline preload="none" poster="/assets/releases/v0.16.0-invites.webp" aria-label="Manage sign-in invitations">
  <source src="/assets/releases/v0.16.0-invites.webm" type="video/webm">
  <source src="/assets/releases/v0.16.0-invites.mp4" type="video/mp4">
</video>

[Watch the demo · Manage sign-in invitations](https://scena.hypolabs.co/assets/releases/v0.16.0-invites.mp4).

Run `scena update` to update the CLI and eligible copies of the Scena skill. Update manager-owned skills through their skill manager. Restart your agent to load the updated skill.

**Self-hosters.** Back up your database and artifact files before upgrading to `ghcr.io/hypo-labs/scena:v0.16.0`. Keep your storage and configuration. Scena updates the schema at startup. On authenticated servers, review **Administration → Sign-in & access** if you want to allow a Google Workspace domain or open sign-in. [Upgrade and recovery guide](https://scena.hypolabs.co/docs/operations/)

## v0.15.0

<video controls playsinline preload="none" poster="/assets/releases/v0.15.0.webp" aria-label="Share hosted canvases">
  <source src="/assets/releases/v0.15.0.webm" type="video/webm">
  <source src="/assets/releases/v0.15.0.mp4" type="video/mp4">
</video>

[Watch the canvas sharing demo](https://scena.hypolabs.co/assets/releases/v0.15.0.mp4).

- Share hosted canvases with people in your organization. People who can access a canvas also gain access to its direct HTML artifacts. Manage access from the canvas and review inherited access when sharing artifacts. Grant access to nested canvases separately. [Canvas guide](https://scena.hypolabs.co/docs/canvas/)

Run `scena update` to update the CLI and eligible copies of the Scena skill. Update manager-owned skills through their skill manager. Restart your agent to load the updated skill.

If you self-host Scena, back up your database and artifact files before upgrading to `ghcr.io/hypo-labs/scena:v0.15.0`. Scena updates the database schema at startup. Keep your existing storage and configuration. [Server maintenance guide](https://scena.hypolabs.co/docs/operations/)

## v0.14.0

<video controls playsinline preload="none" poster="/assets/releases/v0.14.0.webp" aria-label="Scena v0.14.0 feature demos">
  <source src="/assets/releases/v0.14.0.webm" type="video/webm">
  <source src="/assets/releases/v0.14.0.mp4" type="video/mp4">
</video>

[Watch the v0.14.0 feature demos](https://scena.hypolabs.co/assets/releases/v0.14.0.mp4).

- Draw and edit with a centered toolbar that keeps history, zoom and drawing tools together. On phones, open Insert and More tools to reach the remaining commands. Fit the canvas above the toolbar and beside open panels.
- Set stroke, fill, font, opacity and drawing style. Rotate, resize, align, group, lock and reorder objects. Edit polygon vertices, route arrows around obstacles, bind text to shapes and adjust pie slices. Crop images, fill enclosed regions, convert pen strokes to shapes and restore marks during an eraser gesture.
- Find objects by name or text, navigate with the minimap, and use the command palette to search for tools. Customize the grid, snapping, language and keyboard layout. Canvas navigation preserves the view and selection when you return from a nested canvas. Pan and zoom are smoother on large drawings.
- Insert Mermaid diagrams and charts from tabular data as editable drawings. Open Excalidraw files, save reusable drawings in a personal library, and export selections or frames as PNG, SVG or Excalidraw files. Embed editable drawing data in images and keep drawing while a large PNG export runs.
- Insert supported web embeds and explicitly activate the provider before loading external content. Add links to drawings and ask an agent to generate a diagram or turn a wireframe into HTML. Copy the HTML source of an artifact when your access permits it.
- Arrange frames into slides, reveal objects in steps, keep presenter notes, and navigate with a phone remote or a live audience. Use the laser pointer to highlight details. Export PDF and PowerPoint, or publish a read-only presentation link with optional downloads.
- Delete artifacts and canvases from the catalog or canvas. Use the private `browser_url` from the CLI to comment on HTML in a local canvas. The plain board URL supports canvas edits and discussion. Agents now return an accessible link before agreeing on which feedback to monitor.

[Canvas guide](https://scena.hypolabs.co/docs/canvas/) · [Local review guide](https://scena.hypolabs.co/docs/delivery/)

Run `scena update` to update the CLI and eligible copies of the Scena skill. Update manager-owned skills through their skill manager. Restart your agent to load the updated skill.

If you self-host Scena, back up your database and artifact files before upgrading to `ghcr.io/hypo-labs/scena:v0.14.0`. Scena updates its schema at startup and fixes an authenticated SQLite upgrade failure. Keep your existing storage and configuration. [Server maintenance guide](https://scena.hypolabs.co/docs/operations/)

## v0.13.0

<video controls playsinline preload="none" poster="/assets/releases/v0.13.0.webp" aria-label="Scena v0.13.0 feature demos">
  <source src="/assets/releases/v0.13.0.webm" type="video/webm">
  <source src="/assets/releases/v0.13.0.mp4" type="video/mp4">
</video>

[Watch the v0.13.0 feature demos](https://scena.hypolabs.co/assets/releases/v0.13.0.mp4).

- Connect HTML artifacts on a canvas and choose **Present** to walk through a slide deck or clickable prototype. At a fork, choose the next screen. **Back** retraces your steps. [Presentation guide](https://scena.hypolabs.co/docs/canvas/#present-connected-artifacts)
- Put a canvas inside another canvas. Pick an HTML artifact as its cover, open the canvas in the same tab, then use the back arrow to return. [Canvas guide](https://scena.hypolabs.co/docs/canvas/#put-a-canvas-inside-another-canvas)
- Collect form responses from another device with `scena tailnet REVIEW_ID --submit`. On hosted reviews, grant permission to submit and process responses separately. [Form submission guide](https://scena.hypolabs.co/docs/delivery/#receive-form-submissions-from-a-local-review)
- Fetch optional live data from HTTPS APIs in a standalone artifact. Approve exact destinations for the current revision, then enable access in the review shell. [Live data guide](https://scena.hypolabs.co/docs/artifacts/#fetch-live-data-from-an-api)
- Connect shapes, notes, images and text on a canvas with arrows that follow them as you move them. The target highlights before you release the arrow. Drag either end to reconnect it.
- Add labels inside rectangles, ellipses and diamonds. Notes and shapes grow as you type, and text boxes fit their content.
- Read canvas threads and reply on tablets without the discussion being clipped by the drawer.
- Draw with a pen and navigate the canvas with your finger. Move the toolbar to either side of the screen, or keep a shape tool selected to place several objects in a row. [Canvas guide](https://scena.hypolabs.co/docs/canvas/#use-a-tablet)
- Choose **Automatic** to follow your system theme, or select **Light** or **Dark**.

Run `scena update` to update the CLI and eligible copies of the Scena skill. If a skill manager handles your installation, update the skill there. Restart your agent to load the updated skill.

If you self-host Scena, back up your database and artifact files before upgrading to `ghcr.io/hypo-labs/scena:v0.13.0`. Scena updates the database schema at startup. Keep your existing configuration and update the CLI on machines that process responses. [Server maintenance guide](https://scena.hypolabs.co/docs/operations/)

## v0.12.0

- Review a form response alongside your local artifact before sending it to your agent. Return to the form to edit your answers, or resume an unconfirmed response even after reloading the tab.
- Find an open review or canvas by its title in your browser tabs.

Update your local installation with `scena update`.

If you self-host Scena, back up your data and update your deployment to `ghcr.io/hypo-labs/scena:v0.12.0`. You can keep your existing storage and configuration. [Server maintenance guide](https://scena.hypolabs.co/docs/operations/)

## v0.11.0

- Select a passage while browsing an artifact and choose **Comment** to discuss it without leaving Browse mode.
- Ask your agent to build an interactive form that sends structured answers from a local review. Scena shows the values for your approval and confirms when the response is ready for your agent. [Try the rollout form](https://scena.hypolabs.co/docs/delivery/#try-the-rollout-form)
- If the connection drops while sending a form, retry the same response without creating a duplicate. Scena restores the original values if you reload the tab.

Run `scena update` to upgrade the CLI and an eligible copy of the Scena skill. Restart your agent to load the updated skill.

If you self-host Scena, back up your data and update to `ghcr.io/hypo-labs/scena:v0.11.0`.

## v0.10.0

- Collect structured form responses from a local artifact and let your agent process them when it is ready. Run `scena submissions list` to see responses or `scena submissions watch` to wait for one. The queue survives restarts. [Local submission guide](https://scena.hypolabs.co/docs/delivery/#receive-form-submissions-from-a-local-review)
- Update Scena and its agent skill with the same command. Scena reports each result separately and backs up eligible skill installations, including your local edits. Use your skill manager for installations it manages. [Update guide](https://scena.hypolabs.co/docs/update/)

Run `scena update` to upgrade the CLI. Run it again with v0.10.0 to update an eligible copy of the skill, then restart your agent to load it.

If you self-host Scena, back up your data and update to `ghcr.io/hypo-labs/scena:v0.10.0`.

## v0.9.0

- Keep reviews, comments and canvases in PostgreSQL so you can replace the Scena container without copying its local disk. The Kubernetes example uses one Scena replica. [PostgreSQL hosting guide](https://github.com/hypo-labs/scena/blob/v0.9.0/docs/misc/howto-postgres.md)
- Store new HTML revisions, canvas images and context screenshots on a persistent filesystem or in an S3-compatible bucket. You can enable either store with SQLite or PostgreSQL. Scena can still read artifacts already stored in the database. [Artifact storage guide](https://github.com/hypo-labs/scena/blob/v0.9.0/docs/misc/howto-artifact-storage.md)
- Fit a canvas to the window and keep its card controls usable at low zoom. Narrow cards put their actions in a menu. The tool strip brings the active tool into view when you use a shortcut.
- See where a thread points after someone changes its attachment. You can expand the original excerpt and jump to the current target. The composer also makes it clear when a comment will go to an agent.
- Keep browsing the last loaded catalog results if a refresh fails temporarily. Retry an artifact search on the canvas without retyping it.

Run `scena update` for the CLI.

For a hosted instance, back up your data and update the image to `ghcr.io/hypo-labs/scena:v0.9.0`. Keep your existing volume and both origins. SQLite remains the default. Moving an existing SQLite instance to PostgreSQL requires a separate data migration.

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

Run `scena update` to update the CLI.

The server image is now `ghcr.io/hypo-labs/scena:v0.7.1`. To upgrade a hosted instance, back up your data and replace the full image reference in your deployment. Keep the existing volume and access mode.

## v0.7.0

- Open **Artifacts** on your server to browse HTML previews, search by title, or switch to a compact list. Each visible preview runs the artifact in an isolated frame.
- Use **Reviews** to read the latest comment or reply on each artifact. Turn on **Open only** to find discussions that still need a response.
- Open an artifact in the full browser window. Select the chevron at the bottom to comment or read threads. On a server, the grid icon takes you back to **Artifacts**.
- Check which account will become the first administrator before you confirm the setup code. Sign-in, invitations, and access requests now use the same layout.

Run `scena update` to update the CLI.

For a hosted instance, back up your data and update the server image to `ghcr.io/vmarcosp/scena:v0.7.0`. Keep the existing volume and access mode.

## v0.6.1

- Back up a running private server with `scena hosted backup`. Check the snapshot with `scena hosted doctor --backup` and restore it to empty storage. Restoring preserves the access mode and revokes authenticated sessions and credentials.
- Run `scena hosted doctor --private-ip ADDRESS` from a trusted device to check the app and preview ports.
- Check data ownership and permissions before upgrading. Scena rejects group or world writable data directories and database files readable by other users. For a private v0.6.0 server, [copy the volume before upgrading](https://scena.hypolabs.co/docs/hardening/).
- Add `--verify-provenance` to the installer to require a GitHub attestation for the downloaded archive. The default install still checks SHA-256.
- The [automation guide](https://scena.hypolabs.co/docs/authenticated-hosting/) now saves the credential ID for revocation.

## v0.6.0

- Ask the Scena skill to open your first review, or run `scena start` to try the built-in sample. Pass a file or folder to review your own HTML. The terminal wizard and headless commands support local reviews, private links and hosted instances.
- Share one review over a LAN, VPN or Tailscale while your computer stays online. Keep author links on your own devices. For a guest who needs to comment, create a named invite with `scena share`.
- Run `scena hosted setup` to keep reviews on a private server with one IPv4 address and two HTTP ports. Anyone who can connect has full access to every review. Keep both ports off the public internet.
- For sign-in on a private or public network, use two HTTPS hostnames with Google or OIDC. Provider-assigned names work when TLS and callback registration allow them. Compose can deploy directly. Portainer and Fly.io generate files for deployment on the platform.
- Existing instances keep their current storage and authentication. Use **Existing server** to publish to one. Trusted reverse proxies must preserve the original Host header. The CLI no longer follows HTTP redirects when uploading reviews.

[Choose a setup for your first review](https://scena.hypolabs.co/docs/start/)

## v0.5.0

- Run `scena hosted setup` to generate files for Docker Compose, Portainer or Fly.io. Choose Caddy or your own proxy. With Compose, add `--deploy` to start a new local instance.
- Check storage, backups, sign-in and both HTTPS origins with `scena hosted doctor`. Publish a sample with `scena hosted first-review`.
- Use the Linux image for amd64 or arm64. The `scena-hosting-v0.5.0.tar.gz` archive includes deployment files pinned to the image digest.
- Explore [how self-hosting works](https://scena.hypolabs.co/examples/self-hosting/). Download the interactive HTML guide or install the optional `scena-self-host` operator skill from the [deployment guide](https://scena.hypolabs.co/docs/deploy/).

Run `scena update` to update your CLI.

For an existing server, [back up the database](https://scena.hypolabs.co/docs/authenticated-hosting/#upgrade-back-up-or-restore) before changing the image. Keep the same Compose project and volume. Trusted servers still require an explicit migration to enable sign-in.

## v0.4.0

- Run an authenticated Scena instance with Google or another OpenID Connect provider. Create organizations, invite reviewers, and grant access per artifact. Share a specific revision through a public link and withdraw it from **Manage access**. [Authenticated hosting guide](https://github.com/hypo-labs/scena/blob/v0.4.0/docs/misc/howto-authenticated-hosting.md)
- Sign in from the CLI with `scena auth login`. Issue expiring credentials scoped to one review for automation.
- Open a thread to scroll to its target in the preview. Thread titles for text selections use the first eight words, up to 72 characters. Scena can now match unique authored anchors across revisions even when the target has no captured text.
- Run `scena update` to see progress in the terminal while Scena downloads and installs the update.
- Choose Paper, Folio, Index, Signal, or Punch with a named taste such as `--taste folio` in the Scena skill. [Taste examples](https://scena.hypolabs.co/#tastes)
- Browse the new site for interactive artifacts and searchable guides. [Scena documentation](https://scena.hypolabs.co/docs/)

Run `scena update` to upgrade the binary. Reopen active reviews after the service restarts. Update the skill through your original installation method to use named tastes.

If you are moving a trusted-network instance to authenticated hosting, stop the server and follow the migration steps in the hosting guide.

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
