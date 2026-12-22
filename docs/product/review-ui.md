# Scena review interface

A reviewer should be able to point to what they mean. A comment keeps the target or quote with its conversation. Opening the thread takes the reviewer back to the same context when Scena can still find it.

## Find a canvas or artifact

The label beside the Scena symbol shows where new work goes. A monitor
means **This computer**, a server shows the private host, and the people
icon marks an organization. If you belong to several organizations, select
one before creating a canvas or importing a file. Changing the destination
leaves the list of accessible items intact.

**Artifacts** lists canvases alongside HTML reviews. Choose **New canvas** or open an entry labeled **Canvas**. Its [canvas tools](../misc/howto-canvas.md) let reviewers mark several previews and discuss them together. **Reviews** still lists individual HTML discussions.

**Artifacts** shows everything you can open. Filter by type, search by title, change the sort order, or switch to the compact list. Each visible gallery preview runs the artifact’s HTML in a sandbox on the preview origin. Scena removes the frame when it scrolls out of view. On authenticated servers, each new frame gets a single-use ticket.

Choose **Import HTML** to save a separate copy. Open the **…** menu and
choose **Rename** to change a title without changing the original file.
On an authenticated server, renaming requires management access.

Select a preview or title to open the artifact. Select the thread count to open its Inbox. **Reviews** lists artifacts with comments and shows the latest message for each one. **Open only** hides artifacts whose threads are all resolved. To return to the catalog, expand the toolbar and select the grid icon (**All artifacts**).

During a temporary outage, the catalog keeps the last list it loaded. Select **Try again** to refresh it without clearing your search. Scena removes the affected list when the server denies access.

## Open the review controls

The artifact fills the viewport. Select the small chevron at the bottom to show **Pick element**, **Threads**, and **Preview options**. Select it again to hide the controls and pins. Links to discussions open the Inbox directly. [Design system](../../DESIGN.md) · [Decision](../architecture/adr/0009-margin-review-interface.md)

Local and private network reviews ask for an optional display name on first use. Select **Skip** to continue without one. **Preview options** lets you change the name, check the revision, and reload the preview. Scena remembers your name in this browser for the current origin. Authenticated reviews use your account.

Choose **Color theme** in the catalog or canvas header. In a review, open **Preview options**. **Automatic** follows the system as it changes. Choose **Light** or **Dark** to keep the controls in one mode. Scena saves this choice in your browser for the current origin. The artifact keeps its own appearance.

If you close the preview, select **Open preview** beside the status message. If the preview stops responding, select **Retry preview**. Both actions reload the artifact in the current review.

## Allow external connections

When the author approves API destinations for the current revision,
**Connections Off** appears beside the chevron, even when the toolbar is
collapsed. Open it to inspect the destinations and select **Allow**. The
artifact can send data from your browser to those origins. Choose **Keep off**
to continue offline. Changing access reloads the preview, so unsaved artifact
state may be lost.

In a local, private-network, or signed-in review, check **Remember for this
version in this browser** to reuse your choice on another visit. A new revision
or a revoked and reissued grant requires new consent. Select **Connections On**
and then **Turn off** to reload offline and clear the remembered choice.
Invite readers choose for each visit. Canvas previews always use the offline
policy.

## Use the artifact and select a target

Select text while browsing the artifact. A selection can start inside a word and span links, inline formatting, or paragraphs. Drag in either direction, use the native touch handles, or use your browser's caret browsing. You can still copy the selection.

Choose **Comment** beside the selection. After a touch selection or when the contextual action has no room, find **Comment** in the review toolbar, including when it is collapsed. Tab to the same action and press Enter, or use Ctrl+Alt+M or Cmd+Option+M with the review controls focused. The draft shows the quote and outlines its visible lines.

To comment on a whole button, image, or diagram shape, choose **Pick element**. Scena outlines the target under the pointer. Click, tap, or press Enter on a focusable target to select it without activating its controls. On touch, choose **Pick text** from the toolbar to select a passage while artifact controls are paused. Press Escape to return to browsing.

Choose **Change** in the draft to select a new passage or pick another element. Scena keeps the comment you typed. Press Escape or choose **Cancel change** to return to the draft.

In the comment field, press **Enter** or select **Post comment** to post. Press **Shift+Enter** to add a line break. When **Send to agent** is available, selecting it changes the submit button to **Post and send**. Posting closes the draft. On mobile, it also collapses the toolbar.

## Follow a conversation

The toolbar’s **Threads** control shows the number of open threads. When the Inbox opens, show search, Open and Resolved filters, and an excerpt from each comment. Show numbered pins for visible open threads. Skip pins covered by review chrome. The list still reaches threads below the fold or with missing targets.

Open a thread from the Inbox or a pin to scroll to its attachment. Scena outlines the target while the conversation is open and the target is visible. The thread title uses the first eight words of the selected text, up to 72 characters, with `...` when shortened. When the target has no captured text, Scena uses a short label such as Image.

If the title cuts off part of the selection, expand **Original attachment** to read the saved text. After a replacement, the title stays the same. Expand **Current attachment** to check the new destination and compare the two excerpts when they differ.

Choose **Show on artifact** in the conversation header to set the conversation aside and see more of the artifact. Choose **Back to thread** to return. Scena shows **Target removed** when the anchor is gone. Closing the drawer clears the outline. Pins stay visible while the toolbar is open.

Scena locates a unique authored anchor even when text capture is incomplete. Conflicting verified quotes or duplicate anchors leave the location unconfirmed. For an unmarked element with incomplete evidence, a dashed pin can mark the exact element picked in the current preview. The conversation explains when Scena can only estimate the location. The thread stays available in the Inbox.

When an embedded font prevents verification, Scena can keep an explicitly selected quote from visible text. The thread shows **Location unconfirmed**.

Keep the reply field below the messages and the submit button on its own row. The button stays in place while disabled. Use **Resolve** or **Reopen** in the conversation header. Anyone who can read the local review can change its thread status, and Scena offers Undo. **Copy reference** remains in the thread menu. The copied reference gives the agent access to the stored location evidence. Keep draft text when a reviewer leaves a thread and returns.

Replies stay with the conversation across reloads and artifact revisions. Posting on a resolved thread keeps it resolved. The conversation labels author messages **Author** and messages written through the owner CLI **Agent**. Older messages show **Reviewer** when their source is unknown. The CLI includes attribution and replies in the same lookup as the original comment.

On desktop, the Inbox and comment draft open over the lower-right corner of the artifact. The artifact keeps its size, and the rest of the page stays interactive. At 850 px wide or less, the drawer opens at 80% height over a dim, blurred backdrop. The backdrop keeps the target sharp when a conversation is open. Tap the backdrop to close the drawer. Use the grip or the expand button to open the full-height drawer. The drawer adapts to the visible viewport when the keyboard opens. Opening a conversation keeps focus on the thread so the reviewer can read it before typing. On a phone, the draft keeps focus on its heading until the reviewer taps the comment field.

## Delete a message or thread

Open the menu beside your comment or reply and choose **Delete message**.
Scena replaces its text with **Message deleted** and keeps the replies in place.
The same controls are available when you open the review inside a canvas.

Choose **Delete thread** in the thread menu to remove the conversation.
The confirmation shows how many messages the action removes. On a phone, it
opens in a compact drawer. The person who started the thread can delete it
until someone else replies. A review manager can delete it at any time.
On an authenticated server, this requires **Manage access**. Use **Resolve**
to close a thread and keep its conversation in the Inbox.

A display name can change without changing who owns a message. Scena uses the
account, named invite, or write credential for ownership. Private hosted reviews
and shared canvas links recognize anonymous authors in the browser that posted.

## Selection coverage

| Target | Behavior |
| --- | --- |
| Visible HTML elements | Pick using a pointer, touch, or keyboard. Optional authored anchors improve reattachment. |
| Text in the preview | Keep the native range, including text across multiple nodes in the same document. |
| Inline SVG | Pick visible diagram shapes and text exposed in the preview DOM. |
| Canvas, image, video, or nested frame | Pick the containing element. |
| Hidden or unmounted content | Show the current state. Let the reviewer navigate to the target when the artifact can reveal it. |

Keep a thread attached when the revised artifact still provides enough evidence for its target. If several targets match, preserve the original label or quote and show **Needs review**. If the target disappears, show **Target removed**. Keep the draft text through revisions and ask the reviewer to pick a target in the current revision when necessary. [Selector evidence and resolution](../architecture/readme.md#comment-anchors)

## Review checks

- Pick a nested control, unmarked element, multiline passage, and SVG node without activating the artifact.
- Verify tap, scroll, native selection handles, keyboard focus, and Escape in Chromium and on iOS Safari.
- Open Inbox, pin, and target links after moving, duplicating, or removing the target. Test both palette extremes and a visually dense artifact.
- Keep drafts and their context through live reload. Check the drawer with the phone keyboard open and the desktop panel over a scrolled artifact.
- Confirm the artifact still works outside Scena.

## Canvas interactions

Use the same comment composer, conversation rows and inbox controls on the canvas and in HTML reviews. Keep the pin's location explicit. A board pin tracks coordinates. A review pin follows an HTML target across placements. Keep the request next to the selection or discussion. Show the target and destination before sending. Return focus to the canvas or conversation after submission.

| Interaction | Design reference | Scena behavior |
| --- | --- | --- |
| Draw and organize | [Excalidraw tools](https://github.com/excalidraw/excalidraw) and [frames](https://plus.excalidraw.com/docs/sdk/codebase/frames) | Keep marks editable. Frame a selection, name it and move its contents together. |
| Crop or group | [tldraw frames](https://tldraw.dev/sdk-features/frame-shape) and [groups](https://tldraw.dev/sdk-features/groups) | Frame edges clip content and inspection results. Groups preserve the existing coordinate system. |
| Start writing | [tldraw text](https://tldraw.dev/sdk-features/text-shape) | Double-click empty space to type. Double-click a frame title to rename it. |
| Follow a collaborator | [Figma spotlight](https://help.figma.com/hc/en-us/articles/360040322673-Present-to-collaborators-using-spotlight) | Choose a named participant. Agent cursors glide between positions. With reduced motion enabled, they jump directly to the target. |

These interactions use Scena's DOM and SVG editor. Scena does not import Excalidraw libraries or scene files.
