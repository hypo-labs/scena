# Review several artifacts on a canvas

Use Canvas to compare HTML artifacts side by side. You can also open one prototype at two widths. Both previews follow the same file, but clicking a button in one leaves the other unchanged.

## Compare two previews

1. Open Scena. If you belong to multiple organizations, choose the destination beside the logo. Select **New canvas** to start drawing immediately.
2. Choose **Add artifact** and select an existing review. If the list is empty, open or publish an HTML file in Scena first.
3. Add the same review again. Drag the cards side by side and resize one by dragging a corner. Press **0** to fit both on screen.
4. Choose **Interact with preview** on one card and try a control. Choose **Exit preview** to return to the canvas.

When you zoom out, narrow cards group their commands in the **…** menu on each preview card. When the controls would cover an active preview, look for that menu in the canvas header. If a card is too small for the menu, select the card first. Open a tool family to choose a different drawing tool. On phones, use **Insert** and **More tools** to reach the rest of the commands.

If **Add artifact** fails to load, choose **Try again**. The picker keeps your search and returns focus to the search field.

Use **Comment on artifact** for feedback on a specific element. That thread also appears in the standalone review. To discuss the difference between the previews, choose **Comment area** and drag across both cards. The thread stays on the canvas.

To name the canvas, return to **Home** using the Scena symbol. Open
the **…** menu on the new canvas, choose **Rename**, enter a title and save.
Changing the title preserves existing links. To reopen it, search by title
and look for the **Canvas** label.

You can also start from a terminal.

```sh
scena canvas new "Checkout flow" --local
```

Omit the name to let Scena pick an available **Untitled canvas** title.
Use `scena canvas open CANVAS_ID` to return to a specific canvas. Pass `--local`
for a local canvas, or `--remote URL` for a hosted canvas. If you have saved
a server, canvas commands use it unless you select another destination.

## Delete artifacts and canvases

In **Home**, open the **…** menu on an HTML artifact or canvas. You can also
delete HTML artifacts in **With comments**. On a canvas, use the menu on an HTML or
nested canvas card. Use **Canvas options** in the header to delete the canvas
you have open. Confirm
the deletion in the dialog. Scena returns to the previous canvas or Home
when you delete the current canvas.

Deleting an HTML artifact removes its review, comments, revisions, submission
queue and placements from every canvas. Scena keeps the source HTML file. If
you open that file again, Scena creates a new review.

Deleting a canvas removes its layout, marks, discussions and links from parent
canvases. Its HTML artifacts and nested canvases stay available in Home.
Scena also removes marks and connections attached to deleted placements.

To remove a card from one canvas, select it and use **Delete selection**. You can
undo that edit. Deleting an artifact or canvas through its menu is permanent.
On an authenticated server, you need management access to the item itself.
For local work, open Home with `scena --local` to manage all items.
The private launcher for one canvas lets you rename or delete that canvas.
Local peer links and guest review links cannot delete artifacts or canvases.

## Present connected artifacts

Use the same canvas for a slide deck or a clickable prototype. Connect artifacts in the order you want to show them, then choose **Present** in the canvas header. Select a single artifact first to start from that screen. With no selection, Scena chooses a starting screen from the connections and canvas layout.

- **Next** follows the outgoing connection. At a fork, choose one of the available destinations. **Back** retraces the screens you visited.
- Choose the current screen's title in the bottom toolbar to jump to another artifact, including one in a separate flow. In **Presentation options**, choose **Restart presentation** to return to your starting screen and reset the presentation session.
- Use Left and Right Arrow or Page Up and Page Down when the presentation controls have focus. The HTML keeps its own keyboard interactions. At a fork, Next opens a menu of connected destinations.
- Choose **Fullscreen** to use the full display, or **Hide controls** in Presentation options to hide the toolbar in the current tab. Press H when the presentation controls have focus to toggle the toolbar. Choose the small chevron at the bottom of the screen to show the toolbar again.
- The player scales each card to fit while keeping its original width and height as the HTML viewport. A mobile screen keeps its mobile layout, including on a desktop display.
- Exit with **Exit** or Esc to return to the canvas. Your canvas layout, zoom, selection, and separate preview sessions stay available.

Use the Connector tool or a fully docked arrow between two artifacts. The arrow's direction determines the transition. At a terminal screen, choose Back, Restart, another screen, or Exit.

### Link screens from HTML

For a prototype, add a `data-scena-navigate` attribute to a native button or link. The button can advance along the sole outgoing connection:

```html
<button type="button" data-scena-navigate="next">Continue</button>
```

For a branch, use the destination artifact's canvas object ID. Get the ID from `scena canvas add` or `scena canvas show`:

```html
<button type="button" data-scena-navigate="DESTINATION_OBJECT_ID">Open settings</button>
```

Connect the source artifact to that destination on the canvas. The attribute works during presentation. Scena checks that the destination is a current outgoing connection. When several connections leave a screen, use explicit IDs or the player's destination picker. Update explicit IDs if you duplicate a placement or reconstruct a canvas with new IDs.

The explicit form `data-scena-navigate="id:DESTINATION_OBJECT_ID"` also works. Use it when the placement ID is `next`.

You can still use regular JavaScript and controls inside each artifact. The presentation session keeps visited screens available for Back, while the editor previews have their own interaction state. Document-level `<audio>` and `<video>` elements pause when you leave a screen. Start playback again from the artifact when you return.

## Try it locally

Run `scena canvas --help` to check that your build supports Canvas. This example uses `jq` and a local `index.html`. From the Scena checkout, you can use `tests/fixtures/proposal.html` as the file instead.

```sh
unset SCENA_BOARD_LINK
file=./index.html
canvas=$(scena canvas new 'Compare layouts' --local --agent | jq -r .id)
first=$(scena canvas add "$canvas" "$file" --x 0 --y 0 --local | jq -r .object_id)
second=$(scena canvas add "$canvas" "$file" --x 800 --y 0 --width 375 --local | jq -r .object_id)
scena canvas connect "$canvas" "$first" "$second" --local
scena canvas note "$canvas" 'Check the narrow layout' --x 800 --y 520 --local
scena canvas open "$canvas" --local
```

You should see the file at 640 and 375 pixels wide, with a note below the narrow preview. Save a change to the file and check both previews. Run `scena open "$file" --local` to work in the individual review.

Use `scena canvas list --local` to recover an ID. For local HTML comments and agent requests,
use `scena canvas open "$canvas" --local`. With `--no-browser`, open the private `browser_url`
on the same machine. Reuse the `browser_url` from `canvas new` while the service is running. The plain `board_url` lets you arrange objects and discuss the
canvas. It carries no HTML author credential. `board_url_access` describes the
plain link, and `browser_access` describes the link to open. See the
[browser link fields](howto-local-review.md#browser-link-fields).

## Put a canvas inside another canvas

For a design review, keep the overview on one canvas and the layouts for each screen on separate canvases.

1. Open the overview and choose **Add artifact** → **Canvases**. Select a canvas from the same server.
2. Drag the card or resize it from the corner. Choose **Comment on selection** to pin feedback to the card. The discussion stays on the overview.
3. Choose **Open canvas** on the card to edit the layouts in the same tab. You can also double-tap the card or select it and press Enter.
4. Select an HTML artifact and choose **Set as canvas cover**. Use the back arrow beside the title to return to the overview. The new cover appears on the card.

For a longer path, open **Canvas levels** and choose any earlier canvas. Scena restores your zoom, position and selection. Browser Back and Forward follow your visits. A direct link starts a new path because the same canvas can appear on several canvases.

If you close a comment before posting it, select the same card and choose **Comment on selection** to continue writing. Scena keeps the draft in this tab when you visit another canvas.

**Reset canvas cover** restores the first HTML artifact you can view, in insertion order. Scena also uses that fallback if someone removes the cover or you lose access to it. A canvas without a visible HTML artifact shows a placeholder. Scena skips nested canvases when looking for a cover. Zoom in on a small card to load its cover. To replace or reset a restricted cover, you need access to the current artifact.

You can place the same canvas on several canvases. Removing a card leaves the original canvas intact. Scena rejects links back to the current canvas or any of its ancestors.

To try this with the two previews from the CLI example above, run the following commands in the same shell.

```sh
overview=$(scena canvas new 'Screen overview' --local --agent | jq -r .id)
scena canvas cover "$canvas" "$second" --local
scena canvas nest "$overview" "$canvas" --x 0 --y 0 --local
scena canvas open "$overview" --local
scena canvas cover "$canvas" --reset --local
```

Grant access to each nested canvas separately. On authenticated servers, canvas access extends to approved HTML placements. Older placements without approval require separate review access. A scoped Tailnet link and a CLI capture show a placeholder for a nested canvas. To move the canvases to another server, publish them separately before linking them there. The CLI stops before uploading a canvas that contains links to other canvases.

## Navigate the canvas

- **Explore.** Use the hand tool or hold Space and drag. Zoom with the wheel or pinch. Press 0 to fit the canvas.
- Choose the pointer icon in the card header to interact with the HTML. Choose **Focus artifact** to expand the preview. Press Esc or choose the inward arrows in the canvas header to return to your previous position and zoom.
- **Arrange.** Shift-click or drag a selection. Drag a corner to resize. Use the toolbar to duplicate, delete, undo or redo. Undo history lasts until you leave the canvas.
- **Annotate.** Choose a sticky note, text, freehand, rectangle, ellipse, diamond, line or arrow. Start a mark on an artifact to attach it. Start on empty space for a free mark. A mark keeps its original coordinates after an HTML change. Check it against the new layout.
- **Connect.** Start or end an arrow on a shape, note, text or image to dock it there. The target highlights before you release, and a docked arrow follows the object when it moves. An artifact docks only near its border, so an arrow drawn inside a preview still points at a detail. Select an arrow and drag the dot at either end to move or reconnect it. Drag the dot in the middle to bend an arrow or connector, and bring it back near the line to straighten it. The curve keeps its shape when a docked object moves. Hold Alt while dragging the middle dot to insert a vertex instead.
- **Align connected objects.** Drag an object joined to another by an arrow or connector. When their centers line up, the object snaps into place and a line marks the centers. Hold Ctrl or Command to move freely. To turn this off, clear **Align connected objects** in **Canvas preferences**.
- **Write.** Double-click a rectangle, ellipse or diamond, or select it and press Enter, to type a label inside. Notes and shapes grow as you type, and text boxes fit their content. Scena fits existing labels inside their shapes when possible. Select a shape and choose **Read label** to read the full text. Press Esc or click away to save. Press Shift+Esc to discard the edit. Click with a shape tool to place a shape of the default size. The selected tool stays active after you place an object until you choose another tool or Select.
- **Discuss.** Add a pin, reply and resolve in Threads. Switching conversations or reloading the same tab keeps each reply with its thread. If a collaborator deletes the thread, look for the reply in **Unsaved draft**. If you move a new comment to another target, copy the original text from **Unsaved draft**. After a network failure, reopen the canvas in the same tab with the same account or link. Scena checks which posts reached the server and offers the remaining text for manual recovery. It never resubmits those posts on reload.
- **Follow.** Choose a participant or agent by name. Follow tracks the shared camera, selection or cursor. Stop following to return to independent navigation.

## Find drawing commands

The toolbar groups drawing tools, shapes, connectors and text. The arrow beside a tool opens its family. The toolbar remembers your last choice in each family. Open **Insert** for images, artifacts, diagrams, web embeds, libraries and drawing files.

Select one or more objects to open their editing controls. Use **Style** for stroke, fill, font and opacity. Use **Arrange** for position, size, rotation, layers and groups. To set the style of the next mark, open **Next drawing style** in the active tool family or **More tools**. Open **More tools** and choose **Canvas preferences** for the grid, snapping, language and keyboard layout.

Select a text object and an unlabeled shape or arrow, then choose **Bind text to shape**. Choose **Unbind text from shape** to separate the label and keep the drawing. For ellipses, open Arrange, convert to a pie slice and set the start and sweep angles in percent or degrees. Use **Lock all objects** or **Unlock all objects** from command search to change the canvas's drawing locks together.

Press Ctrl+/ (Cmd+/ on macOS) to search commands. Choose **Keyboard shortcuts** to see the active keymap. Open **Canvas objects** to find and select an object by name. Use **Search canvas** to find text in notes, shapes and frames. Open the minimap to recover content outside the viewport.

The centered toolbar keeps Undo, Redo, zoom and Fit canvas available as the drawing tools change. When space is limited, the toolbar moves some zoom controls into the percentage menu or uses two rows. On phones, the lower row shows Select, Draw, Shapes, Insert, Comment and More tools. Open More tools to find Threads and the command palette. Tool sheets open from the bottom. Expand a sheet to see all its actions. Press Esc or close the sheet to return to drawing. Tablet layouts support the side and bottom toolbar positions.

## Move drawings between files

- Choose **Import drawing** to open an Excalidraw drawing. Insert its objects into the current canvas or create a separate canvas. To create a separate local canvas, open the current canvas from Home first. Confirm before replacing drawings on a canvas. The import preserves unrelated artifact placements and discussions.
- Choose **Export drawing** to save an Excalidraw file or export PNG or SVG. Select the whole canvas, a frame or the current selection. Set the scale, padding and background. Enable embedded drawing data to reopen the drawing from its image. Large PNG exports show progress. Choose Run in background to continue drawing, or cancel the export. PNG export supports up to 300 megapixels and 100,000 pixels per side. Clipboard PNGs use at most 40 megapixels.
- Open **Drawing library** to save reusable drawings. Select items to insert or export, or drag an item onto the canvas. Import a library file to use it again. Your personal library belongs to this browser.
- Choose **Mermaid diagram** to preview source and insert a supported diagram. Source-only diagrams retain the Mermaid text. Choose **Data chart** to turn tabular data into editable bar, line or radar charts.
- Use **Web embed** to add a supported HTTPS provider. Activate the card and choose its provider link to load it. An unsupported address stays a link. Use **Edit object link** to put a web or canvas object link on a drawing.

## Create drawings and prototypes with an agent

Choose **Generate diagram with agent** to ask an agent to draw a diagram from text. Select objects first to include them as context. Enter the requirements and choose **Post and send**. To direct the request to a specific session, use **Choose agent**. An agent can read the request and add native shapes and connections.

Select a wireframe and choose **Turn wireframe into HTML** to request an interactive artifact. The agent can publish its result and add the artifact to the canvas. Open the returned card with **Interact with preview**. Select the card and choose **Copy HTML source** to copy its document when your access permits it. Follow the request in **Threads**. See [Work together](#work-together) to connect an agent.

## Present a drawing

Create frames and choose **Add slide** to make a frame sequence. Open the slide list to arrange, rename, duplicate or skip slides. Select a frame before starting to begin there. Use reveal steps to introduce objects in sequence. Presenter notes stay in the current browser.

Start a frame presentation to navigate slides and reveals. Pair a phone remote using the displayed QR code, or sync authorized participants during a live session. Use the laser pointer to highlight an area temporarily. The slide list also supports PDF and PowerPoint exports. Live HTML requires a tab capture before it can appear in an exported slide. Web embeds export as provider cards.

Publish a presentation to create a separate read-only link. The published copy contains the pixels of the ordered slides and reveal steps. It excludes skipped slides, templates, private notes, conversations and nested canvases. Choose whether to offer PDF or PowerPoint downloads. Publishing live HTML requires management access to each included artifact and an explicit capture of the current tab. The local author needs to open the canvas through its private launcher to publish or revoke a link. The link expires after 30 days. A published deck supports up to 128 slides and reveal steps in total, with a 32 MB limit. For a remote viewer of a local canvas, first run `scena canvas share "$canvas" --local --tailnet --role viewer`, then publish the presentation. Reopen the listener and publish again after a service restart. A hosted server uses its reachable listener. An authenticated server enforces canvas permissions separately from the slide link. Trusted hosting grants its network the usual canvas access. Publishing again replaces the previous link. Revoke the published presentation from the presentation controls or Canvas options.

Connected HTML presentations remain available through the prototype player.

## Use a tablet

With **Select** active, drag empty space with one finger to move the canvas. Drag an object to move it. Double-tap empty space to type. Pinch to zoom.

To annotate with a pen, turn on **Pan with finger** in **More tools** or **Draw tools**. Choose **Freehand**, draw with the pen and drag with your finger to see another part of the canvas. Turn the option off to edit with your finger again.

Choose **Rectangle** to place several rectangles in a row. The selected tool stays active after each placement until you choose another tool or **Select**. This also works for ellipses, diamonds, lines, arrows, connectors, frames, sticky notes, text, freehand and bucket fills.

Open **More tools** and use **Toolbar position** to choose **Left**, **Right** or **Bottom**. History, zoom and discussions stay at the bottom. The browser remembers the position. In a narrow or short window the toolbar returns to the bottom until there is room again.

<a id="edit-the-board"></a>

## Edit the canvas

- Double-click empty space to type. Paste plain text, or copy and paste objects within the same tab. A Tailnet editor must keep one placement of each shared review and linked canvas.
- Press F to draw a frame or choose **Frame selection**. Double-click its title to rename it. Drag the frame to move its contents. Resize it to crop the visible area. Use **Group** to move objects together without cropping them.
- Press Shift+2 to zoom to a selection. Use the arrow keys to nudge objects. The toolbar follows your selection and offers alignment, color, stroke width, dashes, fill and font size where applicable. Use E for the eraser.
- Drop, paste or choose images, including PNG, JPEG, WebP and SVG. Scena converts supported image files to PNG, up to 4,096 pixels on either side and 4 MiB of stored PNG data. Select an image and choose **Crop image** to change its visible area. The source image stays available for resetting the crop.

## Follow a discussion

Select a sticky note or drawing and choose **Comment on selection**. The pin moves with the object. Editors can drag the pin with the selection tool. An attached pin stays within its object. A pin on empty space moves freely. Open **Threads** to search canvas and HTML conversations together. Choose **Agent** to see threads with an agent reply or a request you can access. Returning from a conversation keeps your search and filters.

Choose the trash icon beside your comment or reply and confirm **Delete message**. The other replies stay in place. To remove the conversation, choose **Delete thread** below the messages and confirm. You can delete a canvas thread if you wrote every message. Owners and managers with comment or edit access can also remove mixed threads. A viewer has read-only access. Resolving a thread keeps it searchable.

Scena checks your signed-in account or private local launcher. An anonymous browser uses a key tied to its profile, protocol, hostname and port. Changing any of these or clearing site data can remove proof of authorship. Older messages without proof require an owner or manager to remove the thread. Deleting a conversation leaves previously sent requests in the request history.

## Review an HTML artifact

Choose **Comment on artifact**, then pick an element or select a passage in the preview. The canvas and the standalone review use the same comment and reply fields. Posting a reply leaves the conversation open.

Open a numbered pin on the card to read its conversation. You can also find the conversation in **Threads** in the canvas toolbar. Opening it brings the card into view and scrolls the preview to the target. Use **Show on artifact** in the conversation header to find it again. If an edit removes the target, the conversation stays available with a **Target removed** notice.

A pin on empty space belongs to the canvas. To send an HTML comment to an agent, select **Send to agent** before posting. Scena posts the comment first, then sends the agent a reference to that thread. If delivery fails, open the saved thread and retry the send.

## Give an agent visual context

A drawing is a vector object. A screenshot shows what it means in the layout. Inspect both. Use `--local` for a local canvas or `--remote URL` for its server
on the commands below and on subsequent canvas and thread commands. A scoped
Tailnet canvas uses `SCENA_BOARD_LINK`.

```sh
scena canvas show "$canvas"
scena canvas inspect "$canvas" --object "$first" -o annotated.png
scena canvas capture "$canvas" --object "$first" --clean -o clean.png
scena canvas inspect "$canvas" --region 0 0 640 480 -o detail.png
```

Fresh rendering requires Chromium or Chrome. Set `SCENA_CHROMIUM` to the executable if needed. The browser must trust the server's TLS certificate. Inspect returns the rendered revision, visible element text and bounds, canvas objects and related review threads. Use `--session ID` to inspect another participant's selection.

A fresh render starts a new document. If an object already has an attached screenshot, use `--context` to retrieve it. You need access to the object and every review visible in the screenshot.

```sh
object=$(scena canvas show "$canvas" | jq -r '.screenshots[0] // empty')
if [ -n "$object" ]; then
  scena canvas capture "$canvas" --context "$object" -o observed.png
fi
```

Read the saved context and check the current target before replying. A combined comment and send
request identifies its canvas discussion in `canvas_thread`. A plain request can also identify a
canvas discussion if a thread is the sole selected object. Use
`scena canvas reply "$canvas/$thread" --body "$answer" --attempt "$request"`.

For HTML, check the structured `review_thread` against the placement and use
`scena threads reply "$review/$thread" --body "$answer" --attempt "$request"`. Reuse the request ID
for retries.

## Work together

For an agent session, use the same profile and canvas across commands.

```sh
export SCENA_BOARD_SESSION=$(scena canvas join "$canvas" --name Codex | jq -r .session)
scena canvas join "$canvas" --session "$SCENA_BOARD_SESSION" --follow &
heartbeat=$!
scena canvas focus "$canvas" "$SCENA_BOARD_SESSION" --x 120 --y 90 --zoom 1 --activity 'Checking layout'
scena canvas select "$canvas" "$SCENA_BOARD_SESSION" "$first"
scena canvas inspect "$canvas" --object "$first" -o layout.png
kill "$heartbeat"
wait "$heartbeat" || true
scena canvas leave "$canvas" "$SCENA_BOARD_SESSION"
unset SCENA_BOARD_SESSION
```

A spinning ring marks active work. The label comes from the agent's last reported step. Use `--activity ''` with the current coordinates to clear it. After 45 seconds without an update the activity expires, even if a worker keeps the agent connected.

Presence expires after 15 seconds without a heartbeat. `canvas join --follow`
sends a heartbeat every five seconds. Use the same session UUID and profile on
every tool call, even if the agent runs each command in a fresh shell. A queue
dispatcher publishes its own `agent_session` and maintains its heartbeat. Use
that session while responding to dispatched work. `scena canvas watch "$canvas"
--follow` tracks saved canvas changes. The file watcher handles HTML revisions
separately.

For an author who wants to draw or arrange objects on another Tailnet device,
run `scena canvas share "$canvas" --local --tailnet --role editor`. Use `commenter` for
guest feedback and `viewer` for reading (the CLI default). The command returns
`browser_url` (also `url`), `ip_url` and `browser_access` with the role and
capabilities. Open the full link with its fragment. If DNS fails, open `ip_url`.
The address bar loses the fragment after the browser stores the credential.

A peer can set `SCENA_BOARD_LINK` to the full link and use the scoped canvas
commands. `canvas open --no-browser` returns a full `browser_url` and `board_url`
with the peer credential and the role reported by the scoped API. Keep these
links out of shell history. Unset `SCENA_BOARD_LINK` before switching servers.
A peer can reuse reviews already attached to the canvas. The owner's local
catalog stays private. Run `scena stop` to stop all links in that profile.
Reopen the canvas and share it again after an owner restart.

To publish a separate copy, run `scena --remote "$server" canvas publish "$canvas"`. Add `--organization ID` when needed. This copies the accepted HTML, canvas objects, canvas threads, placed images and attached screenshots. Review the destination and images first. A failed upload can leave published artifacts. Check the IDs in the error before retrying. The two canvases evolve independently.

On a trusted server, everyone with network access can edit. On an authenticated server, open **Share** to add people, invite someone, approve requests, or grant a role to the organization. Set `remote_canvas` to the published canvas ID and run `scena --remote "$server" canvas grant "$remote_canvas" "$user_id" commenter`.

A canvas Viewer can open approved HTML placements. Commenters and Editors can also comment on those artifacts. Grant an artifact Editor role separately to let someone publish revisions. Manage access to an artifact before placing it on a canvas for the first time.

Removing someone from a canvas or removing the last placement of an artifact removes that source of access. Other grants, including access through a second canvas, still apply. The artifact access panel lists these sources.

For canvases created before inherited access, existing grants keep their original behavior. To enable sharing of older artifact placements, choose **Enable artifact sharing** while signed in as a manager of each included artifact. A new canvas grant also enables those placements when the manager has the necessary rights. See [authenticated hosting](howto-authenticated-hosting.md) for login and review permissions.

<a id="send-board-feedback-to-an-agent"></a>

## Send canvas feedback to an agent

Select an object and choose **Comment on selection**. For a region, choose **Comment area** in the header and drag across the canvas. Write the comment where you want the discussion to happen.

- To start a discussion, choose **Post comment**. The agent queue stays empty for that comment.
- To ask an agent to work on the comment or reply, check **Send to agent** and choose **Post and send**. Scena saves the canvas message and the request together.
- To reply, open the thread and choose **Add a reply…**. The editor expands when you start writing. Your draft stays available when you leave the field or reopen the thread.
- To forward a discussion, choose **Send conversation to agent** in the header and confirm with **Send request**. The request includes the posted discussion. Any reply you are still writing stays in the editor.

Anyone who can see the thread can read your message. A comment on an area or multiple objects creates a pin visible to everyone on the canvas. Check the audience before quoting a restricted artifact.

Use **Resolve** to mark a conversation as resolved and **Reopen** to open it again. Scena only shows the delete controls you have permission to use. Sent agent requests remain in the history.

When you open the composer, Scena checks the selected objects, region and HTML revisions against the previews. Changes elsewhere on the canvas can continue. If a selected item changes, check it before choosing **Use current canvas**. Scena saves the selected objects, region bounds and referenced artifact revisions when you send. The request keeps that context if someone moves or removes an object. A queued request still needs an agent to pick it up.

The canvas keeps requests pending until acknowledgment. At capacity, a hosted canvas can reclaim a slot from a recipient who lost access.
A local canvas has a default queue for the profile owner. An authenticated
hosted canvas defaults to a queue for your account. A scoped Tailnet commenter
or editor can submit a request to the local owner's queue. Only the owner can
read and acknowledge that queue. Requests can wait in these queues even when
no agents are connected.

When an agent is connected, **Choose agent** opens the list of eligible
sessions. Select one to restrict pickup to that session. If the selected
session ends before submission, Scena keeps the draft and blocks the send.
Choose another agent or select **Any available agent** to return to the default.

List and handle requests with the same profile or hosted CLI account.

```sh
scena canvas requests list "$canvas"
scena canvas requests watch "$canvas"
scena canvas requests show "$canvas/$request"
scena canvas requests start "$canvas/$request"
# After the work succeeds
scena canvas requests complete "$canvas/$request"
```

Use `scena canvas requests image "$canvas/$request" "$digest" -o saved.png` to retrieve a saved image. Check the current canvas before changing anything.

Open **Threads** and select **Agent** to find requests and agent replies.
Open a conversation to see the latest request status below the messages. Expand
that row to see the request history, including each destination and the copyable
reference. The filter also lists older requests without a conversation. On Tailscale, receipts
belong to the browser profile and address that sent the request. Changing
the hostname or port, or clearing site data, can hide those receipts.
Use **Copy reference** to look up the saved context. A new request shows
**Waiting for agent**. It changes to **Agent working** when the agent runs
`start` and **Request completed** after `complete`. If the work fails, run
`scena canvas requests fail "$canvas/$request"`. Both `complete` and `fail`
acknowledge the request and release the next item. Older consumers can still
use `ack` to acknowledge a request without reporting an outcome. Scena shows
**Agent received request** for that acknowledgment.

The list returns immediately. Watch waits for a pending request and prints its
reference. Use `--agent-session "$session"` to receive a named queue, or
`--board-queue` to receive the default queue when `SCENA_BOARD_SESSION` is set.
Add `--follow` for a native host monitor that can deliver stdout to the
conversation. It emits one JSON line per request and waits for acknowledgment
before returning the next. Use one consumer per queue. Restarting a watch before
acknowledgment can deliver the same reference again.

Run the dispatcher on the machine where Codex runs. Pass the exact Codex
thread UUID to deliver requests from a local canvas.

```sh
scena canvas requests dispatch "$canvas" --session "$CODEX_THREAD_ID" --background --local
```

For a hosted canvas, sign in to the instance from that same machine. Use the
same Scena profile for sign-in, dispatch, and the request commands. Set
`APP_URL` to the server app URL.

```sh
scena auth login --remote "$APP_URL"
scena canvas requests dispatch "$canvas" --session "$CODEX_THREAD_ID" --background --remote "$APP_URL"
```

Use the returned `agent_session` for presence updates. Keep the Codex thread UUID
private. The dispatcher uses the [local Codex queue](https://learn.chatgpt.com/docs/developer-commands?surface=app#codex-queue)
to send a request reference. It waits for acknowledgment before sending the next
one. Only one Scena dispatcher can use that Codex thread at a time.

Scena reconnects after a stream interruption and reads the saved queue again.
If a proxy blocks event streams, the dispatcher uses the same bounded wait as
`scena canvas requests watch`. Use `watch --follow` to route references through
another agent host.

The background command prints the worker PID and private log path. Run
`kill -TERM "$pid"` to stop the worker. If the worker cannot confirm a delivery,
it pauses on that request. Check the Codex session and use `complete`, `fail`,
or `ack` to close the request. If the worker exits after 15 minutes without
acknowledgment, restart it to process the rest of the queue. Restarting keeps an
unconfirmed request pending for you to resolve.

A canvas accepts up to 64 pending requests. It keeps the most recent 32
acknowledged requests. A retry with the same attempt ID returns the existing
receipt while that request remains in the queue or history.
