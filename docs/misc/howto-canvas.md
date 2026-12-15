# Review several artifacts on a canvas

Open **Artifacts → New canvas**, name it, and choose **Create canvas**. On a hosted account, choose the organization that owns the canvas. Search for it by title in the gallery or compact list. The **Canvas** label distinguishes it from a standalone HTML review.

The CLI calls a canvas a board. Each placement points to an existing Scena review. You can show the same HTML twice at different sizes. Both previews follow the source file, but each has its own runtime state.

## Try it locally

Run this from the Scena checkout with a current build on your PATH and `jq` installed.

```sh
board=$(scena board create 'Migration paths' | jq -r .id)
first=$(scena board add "$board" tests/fixtures/proposal.html --x 0 --y 0 | jq -r .object_id)
second=$(scena board add "$board" tests/fixtures/proposal.html --x 800 --y 0 --width 375 | jq -r .object_id)
scena board connect "$board" "$first" "$second"
scena board note "$board" 'Compare the cutover step' --x 640 --y 390
scena board open "$board"
```

Use `scena board list` to recover an ID. Run `scena open tests/fixtures/proposal.html` to keep working in the individual review. The local canvas link opens the individual review read-only. Use the link from `scena open` to comment on HTML elements.

- **Explore.** Use the hand tool or hold Space and drag. Zoom with the wheel or pinch. Press 0 to fit the canvas.
- **Interact.** Use the play button to operate an artifact. Focus expands that preview without reloading it. Exit focus to return to the canvas.
- **Arrange.** Shift-click or drag a selection. Drag a corner to resize. Use the toolbar to duplicate, delete, undo or redo. Each tab has its own undo history.
- **Annotate.** Choose a sticky note, text, freehand, rectangle, ellipse or arrow. Start a mark on an artifact to attach it. Start on empty space for a free mark. A mark keeps its original coordinates after an HTML change. Check it against the new layout.
- **Discuss.** Add a pin, reply and resolve in Threads. If the server rejects a comment, copy the text from **Unsaved draft** before closing the tab.
- **Follow.** Choose a participant who shares a camera. Stop following to return to independent navigation.

## Give an agent visual context

A drawing is a vector object. A screenshot shows what it means in the layout. Inspect both.

```sh
scena board read "$board"
scena board inspect "$board" --object "$first" -o annotated.png
scena board capture "$board" --object "$first" --clean -o clean.png
scena board inspect "$board" --region 0 0 640 480 -o detail.png
```

Fresh rendering requires Chromium or Chrome. Set `SCENA_CHROMIUM` to the executable if needed. The browser must trust the server's TLS certificate. Inspect returns the rendered revision, visible element text and bounds, board objects and related review threads. Use `--session ID` to inspect another participant's selection.

A fresh render starts a new document. For a modal, scroll position or form state, select an object and choose **Attach screenshot**. Capture the current tab in a compatible browser or choose a PNG. Check the preview before attaching. Anyone who can view the object and all captured reviews can retrieve the image. A newer attachment replaces the previous one.

```sh
object=$(scena board read "$board" | jq -r '.screenshots[0] // empty')
if [ -n "$object" ]; then
  scena board capture "$board" --context "$object" -o observed.png
fi
```

## Work together

For an agent session, use the same profile and board across commands.

```sh
export SCENA_BOARD_SESSION=$(scena board join "$board" --name Codex | jq -r .session)
scena board focus "$board" "$SCENA_BOARD_SESSION" --x 120 --y 90 --zoom 1 --activity 'Checking cutover'
scena board select "$board" "$SCENA_BOARD_SESSION" "$first"
scena board inspect "$board" --object "$first" -o cutover.png
scena board leave "$board" "$SCENA_BOARD_SESSION"
unset SCENA_BOARD_SESSION
```

An idle presence expires after 15 seconds. Use `scena board join "$board" --session "$SCENA_BOARD_SESSION" --follow` in a second terminal to keep it alive. Use `scena board watch "$board" --follow` for saved board changes. The file watcher handles HTML revisions separately.

For a local board on Tailscale, run `scena board share "$board" --tailnet --role commenter`. Choose `viewer`, `commenter` or `editor`. Send the full link privately. The fragment grants access. A peer can set `SCENA_BOARD_LINK` to the link and use the same board commands. Keep it out of shell history. Unset it before switching servers. A peer can reuse reviews already attached to the board. The owner's local catalog stays private. Run `scena stop` to stop all links in that profile.

To publish a separate copy, run `scena --remote "$server" board publish "$board"`. Add `--organization ID` when needed. This copies the accepted HTML, board objects, canvas threads and attached screenshots. Review the destination and images first. A failed upload can leave published artifacts. Check the IDs in the error before retrying. The two boards evolve independently.

On a trusted server, everyone with network access can edit. On an authenticated server, grant access through **Canvas access** or `scena --remote "$server" board grant "$remote_board" "$user_id" commenter`. Share each HTML review separately. Revoking a review hides the corresponding previews, dependent marks and screenshots. See [authenticated hosting](howto-authenticated-hosting.md) for login and review permissions.
