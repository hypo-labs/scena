# Touch and pen input on Canvas

The iPad mini reports show two ways a discussion can lose its content. The inbox shows its heading and the top of the search field. An open thread shows the reply box but clips the message above it. Both panels share a flexible content area inside a drawer whose height depends on its children. Giving that area an initial height of zero reproduces the clipping. Sizing it from its content lets the list and the conversation claim space before the drawer reaches its height limit.

The other problem shows up when a reviewer alternates between marking an artifact and reading another part of it. With Select active, dragging blank space used to draw a selection box. With Freehand active, the same drag left a stroke. To move the board with one finger, the reviewer had to switch to Pan and then find the previous tool again.

## What other tools do

This comparison uses published behavior. The interaction counts below come from tracing the steps, without timing participants or testing native apps.

| Product | Documented behavior | Decision for Scena |
| --- | --- | --- |
| [Miro for tablets](https://help.miro.com/hc/en-us/articles/360017731633-Tablet-app) | One or two fingers move the board. A tap selects an object. Stylus-only drawing is configurable. | Pan from empty space in Select. Keep direct object dragging. Offer finger navigation over the entire board for pen users. |
| [Freeform](https://support.apple.com/en-ie/guide/ipad/ipad0b4f22b0/27/ipados/27) | Pencil draws by default and can switch to selecting and moving items. A second finger can constrain a move. | Let the selected tool determine the pen action. Reserve two fingers for navigation because switching to a pinch during a move must be safe. |
| [Concepts](https://concepts.app/en/tutorials/nudge-tool/) | The finger action can differ from the stylus action. | Expose one independent finger action. A complete mapping editor would add configuration for every tool. |
| [Apple Markup](https://support.apple.com/en-ge/guide/ipad/-ipad6350b8dc/ipados) | The palette moves to a screen edge. [Apple’s Pencil guidance](https://developer.apple.com/design/human-interface-guidelines/apple-pencil-and-scribble) covers both hands. | Offer both sides and the bottom. A position picker also works without dragging. Keep the top edge for the board title and review actions. |
| [tldraw](https://tldraw.dev/sdk-features/tools) | A lock keeps the active tool after placement. | Expose the lock and let a second tap on the selected tool toggle it. Clear the lock on tool changes. |
| [Goodnotes](https://support.goodnotes.com/hc/en-us/articles/13682253498767-Improved-User-Interface) | Drawing tools stay selected. Inserting text starts typing. | Keep Freehand and Eraser active and adjacent. Leave text, notes and comments with their editors. |
| [Adobe Fresco](https://helpx.adobe.com/ee/fresco/how-to/intro-to-fresco.html) | Two fingers move or zoom the canvas. A quick pinch fits the image. | Keep continuous pan and zoom. Use the visible Fit button so pinch speed never triggers a camera reset. |
| [Procreate](https://help.procreate.com/articles/tvicQm-undo-and-redo) | Two fingers undo, three redo. Sidebar buttons provide the same actions. | Keep the buttons. A short pinch or a palm landing next to the pen should never undo a shared edit. |

## Priorities and trade-offs

1. **Protect edits.** A second touch can arrive after the first one lands on a connector or an object. Keep changes provisional until release. Ignore incidental touch during a pen stroke. This only covers contacts the browser identifies separately.
2. **Reduce switching.** Moving between two pen strokes used to take two extra tool taps with one-finger navigation. With Pan with finger enabled, the same sequence takes a stroke, a drag and a stroke. Finger-only reviewers can leave it off. Mouse and pen retain drag selection on empty space.
3. **Repeat a command.** Placing five rectangles takes five tool choices with automatic return to Select. Choosing Rectangle and tapping it again takes two choices for the batch. For one shape, the original single tap still works. The shortcut targets the on-screen tool. It requires no hardware gesture.
4. **Keep controls reachable.** A vertical strip trades horizontal room for height. Landscape often needs scrolling, so the arrows follow the strip direction. Preserve the bottom layout below 600 CSS pixels wide or 480 high. Those boundaries leave room for the side strip, the view controls and a usable board. They are layout choices, independent of the tablet model.
5. **Enlarge touch targets.** Use 44 CSS pixels for the main touch controls and expand the invisible hit area of small handles. [Apple recommends 44 points](https://developer.apple.com/videos/play/wwdc2024/10085/?time=845) for native iPad controls. The web sizing choice is separate from the [WCAG 2.2 minimum and exceptions](https://www.w3.org/TR/wcag/#target-size-minimum).

## Device checks

On a mini and an 11-inch tablet, open the inbox and a long thread in both orientations. Focus the reply field, rotate with the keyboard open and check that the message is still scrollable. Move the toolbar to the side opposite the writing hand. Reach the last command, enter Split View and return. Draw with the pen, rest the writing hand, pan over an artifact and draw again. Check the saved marks after reload.

Browser tests cover layout and pointer sequences. A physical tablet is still needed to assess hand occlusion, palm filtering, keyboard insets and pen latency. If the side strip frequently covers the artifact, measure how often reviewers move it before changing the default.
