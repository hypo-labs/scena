# Review controls

A reviewer should be able to point to what they mean. A comment keeps the target or quote with its conversation. Opening the thread takes the reviewer back to the same context when Scena can still find it.

## Find a canvas or artifact

The label beside the Scena symbol shows where new work goes. A monitor
means **This computer**, a server shows the private host, and the people
icon marks an organization. If you belong to several organizations, select
one before creating a canvas or importing a file. Changing the destination
leaves the list of accessible items intact.

**Home** lists HTML artifacts and canvases. Open **All items** to see both. On servers that require sign-in, **My items** shows the items you created. Choose **New canvas** or open an entry labeled **Canvas**. Its [canvas tools](/docs/canvas/) let reviewers mark several previews and discuss them together.

If an HTML artifact belongs to just one canvas you can access, open it from that canvas. Scena omits it from **All items** and **My items**, including search and filtered results. Artifacts on several canvases or none keep their own entries.

Use **Sort by** to change the order in the gallery or list. Each visible gallery preview runs the artifact’s HTML in a sandbox on the preview origin. Scena removes the frame when it scrolls out of view. On authenticated servers, each new frame gets a single-use ticket.

On an authenticated server, use **All organizations** to filter all three tabs by organization. The filter includes shared resources you can access from other organizations. Choose **All organizations** again to clear the filter. Use **Create in** in the header to select the destination for imports and new canvases.

Choose **Import HTML**. Select one HTML file or drop it in the dashed area. Check the filename and select **Import** to save a copy. Open the **…** menu and
choose **Rename** to change a title without changing the original file.
On an authenticated server, renaming requires management access.

Select a preview or title to open the artifact. Select the thread count to open its Inbox. **With comments** lists HTML artifacts and canvases with threads, including artifacts you open from a canvas. The count includes each item once, even if it has several threads. HTML entries show the latest message. Select a canvas title to open its Inbox. If all its threads are resolved, the Inbox opens on **Resolved**. **Open only** hides entries with no open threads. To return to **Home** from a hosted review, expand the toolbar and select the grid icon.

During a temporary outage, Home keeps the last list it loaded. Select **Try again** to refresh it without clearing your search. Scena removes the affected list when the server denies access.

## Follow notifications

Open the bell in Home or a review. **Unread** shows conversations that still
need your attention. Select a notification to open its thread, or choose
**Mark all as read** to clear the count. Reading a notification leaves the
thread open. Only resolving the thread changes its status.

The bell lists up to 100 recent messages with a short preview of each. Scena groups replies
that arrive close together in the same thread and skips your own messages.
Signed-in users see activity across reviews they can access. The browser
stores read status and preferences separately for each account.

See [local notifications](/docs/local/#notifications) to change the defaults
on your computer or enable desktop notifications.

## Open the review controls

On a phone, tap **Review** at the bottom of the artifact. On desktop, click the up arrow. The toolbar includes **Comment**, **Threads**, and **Preview options** (…). If you manage access, you’ll also see **Share**. Open the toolbar to check the bell for notifications. The down arrow collapses the toolbar and hides the pins.

On a phone, choose **Preview options → Hide controls** to hide the Review button too. Press and hold the page for one second to bring it back. If your browser supports motion access, you can shake your phone to hide or show the controls. Allow motion access when prompted. To stop using the gesture, choose **Preview options → Turn off shake controls**.

On your first local review, enter a display name or choose **Skip** to comment as **Reviewer**. When you open another review in the same browser on the same host, Scena remembers your choice and whether you’ve seen the tour. This works across port changes with cookies enabled. Local and Tailscale links keep separate preferences. Open **Preview options** to change your name or replay the tour. Signed-in reviews use your account.

Choose **Color theme** in the Home or canvas header. In a review, open **Preview options**. **Automatic** follows the system as it changes. Choose **Light** or **Dark** to keep the controls in one mode. Scena saves this choice in your browser for the current origin. The artifact keeps its own appearance.

If you close the preview, select **Open preview** beside the status message. If the preview stops responding, select **Retry preview**. Both actions reload the artifact in the current review.

## Allow external connections

When the author approves API destinations for the current revision,
**Connections Off** appears beside the chevron, even when the toolbar is
collapsed. Open it to inspect the destinations and select **Allow**. The
artifact can send data from your browser to those origins. Choose **Keep off**
to continue offline. Trust the artifact before allowing requests. Changing
access reloads the preview, so unsaved artifact
state may be lost.

In a local, private-network, or signed-in review, check **Remember my choice for this revision** to reuse your choice on another visit. A new revision
or a revoked and reissued grant requires new consent. The choice applies to
the current review and approval, and to your account when signed in.
Select **Connections On**
and then **Turn off** to reload offline and clear the remembered choice.
Invite readers choose for each visit. Canvas previews, thumbnails, and
anonymous public publications stay offline. See [live data from an API](/docs/artifacts/#fetch-live-data-from-an-api) for author approval.

<!-- toolbar -->

## Use the artifact and select a target

Select text while browsing the artifact. A selection can start inside a word and span links, inline formatting, or paragraphs. Drag in either direction, use the native touch handles, or use your browser's caret browsing. You can still copy the selection.

Choose **Comment** beside the selection. After a touch selection or when the contextual action has no room, find **Comment** in the review toolbar, including when it is collapsed. Tab to the same action and press Enter, or use Ctrl+Alt+M or Cmd+Option+M with the review controls focused. The draft shows the quote and outlines its visible lines.

To comment on a whole button, image, or diagram shape, choose **Comment** (the speech bubble with a plus sign). Scena outlines the target under the pointer. Click, tap, or press Enter on a focusable target to select it without activating its controls. On touch, choose **Pick text** from the toolbar to select a passage while artifact controls are paused. Press Escape to return to browsing.

Choose **Change** in the draft to select a new passage or pick another element. Scena keeps the comment you typed. Press Escape or choose **Cancel change** to return to the draft.

In the comment field, press **Enter** or select **Post comment** to post. Press **Shift+Enter** to add a line break. When **Send to agent** is available, selecting it changes the submit button to **Post and send**. Posting closes the draft. On mobile, it also collapses the toolbar.

<a id="follow-a-conversation"></a>

## Follow a thread

Choose **Threads** to open the Inbox. On a phone, drag the handle down to close it. A short, slow drag reduces a full-screen Inbox to its regular height. The Inbox has search, Open and Resolved filters, and an excerpt from each comment. Numbered pins mark visible open threads. Use the Inbox to find threads below the fold or with missing targets.

Open a thread from the Inbox or a pin to scroll to its attachment. Scena outlines the target while the thread is open and the target is visible. The thread title uses the first eight words of the selected text, up to 72 characters, with `...` when shortened. When the target has no captured text, Scena uses a short label such as Image.

If the title cuts off part of the selection, expand **Original attachment** to read the saved text. After a replacement, the title stays the same. Expand **Current attachment** to check the new destination and compare the two excerpts when they differ.

Choose **Show on artifact** in the thread header to set the conversation aside and see more of the artifact. Choose **Back to thread** to return. Scena shows **Target removed** when the anchor is gone. Closing the drawer clears the outline. Pins stay visible while the toolbar is open.

Scena can find a unique authored anchor even when a stylesheet or embedded font prevents text capture. For an unmarked element, Scena can restore the pin after a reload if its structure or visible label identifies it at the original location. A dashed pin marks an approximate location in the current preview.

For selected text, Scena checks the quote at its original location. After a source edit, Scena also checks the surrounding text. If two locations match, the thread stays in the Inbox without a pin. Reviewers with permission can choose **Replace attachment** above the messages to select a new location. The thread keeps the original reference.

Use **Resolve** or **Reopen** in the thread header. The plain local review URL also permits these actions, and Scena offers Undo. Scena preserves draft text when you leave a thread and return.

Replies stay with the thread across reloads and artifact revisions. Posting on a resolved thread keeps it resolved. The thread labels author messages **Author** and messages written through the local owner CLI **Agent**. Authenticated reviews display the account name for agents. Older messages show **Reviewer** when their source is unknown. The CLI includes attribution and replies in the same lookup as the original comment.

On desktop, the Inbox and comment draft open over the lower-right corner of the artifact. The artifact keeps its size, and the rest of the page stays interactive. At 850 px wide or less, the drawer opens at 80% height over a dim, blurred backdrop. The backdrop keeps the target sharp when a conversation is open. Tap the backdrop to close the drawer. Use the grip or the expand button to open the full-height drawer. The drawer adapts to the visible viewport when the keyboard opens. Opening a conversation keeps focus on the thread so the reviewer can read it before typing. On a phone, the draft keeps focus on its heading until the reviewer taps the comment field.

## Delete a message or thread

Choose the trash icon beside your comment or reply and confirm **Delete message**.
Scena replaces its text with **Message deleted** and keeps the replies in place.
The same controls are available when you open the review inside a canvas.

Choose **Delete thread** below the messages to remove the conversation.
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

Scena keeps a thread attached when the revised HTML still provides enough evidence for its target. If several targets match, the original label or quote stays visible with **Needs review**. If the target disappears, the thread shows **Target removed**. Scena preserves draft text and asks you to pick a target in the current revision when necessary.

## Review checks

After an edit, open the thread and compare the new attachment with the original
one if the target changed. Try the affected interaction and resolve the thread
when the change addresses the feedback.

## Canvas interactions

Use [Canvas](/docs/canvas/) to arrange previews, import Excalidraw drawings,
draw annotations, and discuss a selection. Open **Threads** on the canvas to
find both canvas and HTML conversations.
