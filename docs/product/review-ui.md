# Scena review interface

A reviewer should be able to point to what they mean. A comment keeps the target or quote with its conversation. Opening the thread takes the reviewer back to the same context when Scena can still find it.

## Find a canvas or artifact

**Artifacts** lists canvases alongside HTML reviews. Choose **New canvas** or open an entry labeled **Canvas**. Its [canvas tools](../misc/howto-canvas.md) let reviewers mark several previews and discuss them together. **Reviews** still lists individual HTML discussions.

**Artifacts** shows everything you can open. Search by title, change the sort order, or switch to the compact list. Each visible gallery preview runs the artifact’s HTML in a sandbox on the preview origin. Scena removes the frame when it scrolls out of view. On authenticated servers, each new frame gets a single-use ticket.

Select a preview or title to open the artifact. Select the thread count to open its Inbox. **Reviews** lists artifacts with comments and shows the latest message for each one. **Open only** hides artifacts whose threads are all resolved. To return to the catalog, expand the toolbar and select the grid icon (**All artifacts**).

During a temporary outage, the catalog keeps the last list it loaded. Select **Try again** to refresh it without clearing your search. Scena removes the affected list when the server denies access.

## Open the review controls

The artifact fills the viewport. Select the small chevron at the bottom to open **Comment**, **Threads**, and **Preview options**. Select it again to hide the controls and pins. Links to discussions open the Inbox directly. [Design system](../../DESIGN.md) · [Decision](../architecture/adr/0009-margin-review-interface.md)

Local and private network reviews ask for an optional display name on first use. Select **Skip** to continue without one. **Preview options** lets you change the name, check the revision, and reload the preview. Scena remembers the name and controls theme for this browser and review origin. Authenticated reviews use your account and follow the system theme. The artifact keeps its own appearance.

If you close the preview, select **Open preview** beside the status message. If the preview stops responding, select **Retry preview**. Both actions reload the artifact in the current review.

## Use the artifact and select a target

With Comment mode off, the artifact behaves like an ordinary web page. The reviewer can use its controls, step through a diagram, scroll, or copy text.

1. Click or tap **Comment** to turn it on. With a keyboard, use Tab to reach the button and Enter or Space to activate it. Scena draws a translucent blue highlight and a label on the best visible target under the pointer. The highlight moves between targets, or snaps to each one when reduced motion is on. A heading, paragraph, or diagram shape can be selected inside a larger section. A button's icon selects the button itself.
2. Click, tap, or press Enter on a focusable target to open the comment draft. The click selects the target while Comment mode is active. Scroll gestures continue to work.
3. To comment on a passage, drag across the text or use the native touch selection handles, then choose **Comment**. On touch, use **Pick text** if the handles are hard to reach. Scena keeps the quote and outlines each line it can measure.
4. Select **Comment** again or press Escape to leave Comment mode. Focus returns to **Comment**, and the artifact’s controls work normally.

In the comment field, press **Enter** or select **Post comment** to post. Press **Shift+Enter** to add a line break. When **Send to agent** is available, selecting it changes the submit button to **Post and send**. Posting closes the draft. On mobile, it also collapses the toolbar.

## Follow a conversation

The toolbar’s **Threads** control shows the number of open threads. When the Inbox opens, show search, Open and Resolved filters, and an excerpt from each comment. Show numbered pins for visible open threads. Skip pins covered by review chrome. The list still reaches threads below the fold or with missing targets.

Open a thread from the Inbox or a pin to scroll to its attachment. Scena outlines the target while the conversation is open and the target is visible. The thread title uses the first eight words of the selected text, up to 72 characters, with `...` when shortened. When the target has no captured text, Scena uses a short label such as Image.

If the title cuts off part of the selection, expand **Original attachment** to read the saved text. After a replacement, the title stays the same. Expand **Current attachment** to check the new destination and compare the two excerpts when they differ.

Choose **Show on artifact** in the conversation header to set the conversation aside and see more of the artifact. Choose **Back to thread** to return. Scena shows **Target removed** when the anchor is gone. Closing the drawer clears the outline. Pins stay visible while the toolbar is open.

Scena locates a unique authored anchor even when text capture is incomplete. Conflicting verified quotes or duplicate anchors leave the location unconfirmed. For an unmarked element with incomplete evidence, a dashed pin can mark the exact element picked in the current preview. The conversation explains when Scena can only estimate the location. The thread stays available in the Inbox.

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
