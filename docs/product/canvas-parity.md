# Canvas editing and Excalidraw parity

An author puts two checkout previews on a board. On a tablet, a reviewer draws a path between them, labels a decision and pins a question to the second preview. The author turns that path into slides. The agent reads the same objects and sees the question against the revision the reviewer saw.

In [Scena 796266e](https://github.com/hypo-labs/scena/blob/796266e/web/src/canvas/tools.ts), the dock has 14 tools, image insertion and four edit commands. On a phone, choosing a tool can require scrolling past disabled actions. Selecting several shapes opens another row with six alignment buttons. Adding every drawing command to those rows would make the review harder.

This proposal covers the canvas editor, including the canvas interactions that Excalidraw ships in its hosted app. The tables give acceptance criteria. Each row starts with what Scena already does at that revision. A row stays open until we can reproduce the outcome in Scena.

## Evidence and scope

We compared Scena's [canvas guide](../misc/howto-canvas.md), [tablet decisions](../misc/canvas-tablet-benchmark.md), [presentation research](canvas-presentation-benchmark.md) and [board contract](../architecture/adr/0013-collaborative-canvas.md) with these sources on December 19, 2026.

- The [upstream tree at 9743fa54](https://github.com/excalidraw/excalidraw/tree/9743fa54f920249a594305c9306e8204b6dbeaf7) separates the editor from the hosted app. We used the [tool definitions](https://github.com/excalidraw/excalidraw/blob/9743fa54/packages/excalidraw/components/Tools.tsx), [mobile toolbar](https://github.com/excalidraw/excalidraw/blob/9743fa54/packages/excalidraw/components/MobileToolbar.tsx), [actions](https://github.com/excalidraw/excalidraw/tree/9743fa54/packages/excalidraw/actions), [tests](https://github.com/excalidraw/excalidraw/tree/9743fa54/packages/excalidraw/tests) and [editor changelog](https://github.com/excalidraw/excalidraw/blob/9743fa54/packages/excalidraw/CHANGELOG.md). This includes unreleased changes. A package version alone cannot identify those behaviors.
- The [file and clipboard schemas](https://plus.excalidraw.com/docs/sdk/codebase/json-schema), [frame rules](https://plus.excalidraw.com/docs/sdk/codebase/frames) and [Mermaid conversion guide](https://plus.excalidraw.com/docs/mermaid-to-excalidraw) define what survives a transfer.
- The [product changelog](https://plus.excalidraw.com/changelog), [presentation guide](https://plus.excalidraw.com/use-cases/presentations), [slide sharing settings](https://plus.excalidraw.com/docs/api/scenes/sceneId-shared-slides-put), [AI workflows](https://plus.excalidraw.com/ai) and [plan comparison](https://plus.excalidraw.com/pricing) cover hosted features. We used published behavior for those workflows. We did not test a paid account.

Keep comments, live collaboration, frame presentations, slide exports and diagram generation in scope. Use Scena's own grants and the author's agent. Count a connected workflow only after testing it with its provider.

Account plans, billing, SSO, cloud folders, team administration, meeting audio, screen sharing, hosted AI quotas, OAuth integrations and the Excalidraw sync service fall outside the editor. Scena's server reads authorized board data to validate edits and prepare agent requests. Its current collaboration model offers no end-to-end encryption guarantee. Offline editor recovery and installable app distribution are separate capabilities.

## Where each action goes

Keep Scena Margin's warm panel, paper, focus and active colors in both themes. The document keeps its own colors. Use the [existing control vocabulary](../../DESIGN.md), 18 px Lucide icons, 14 px Instrument Sans labels, 16 px fields, 9 px controls and 13 px panels. Show selection with a pressed background and a checked state. A lock badge distinguishes repetition from selection.

```text
Desktop
  Canvas levels / Checkout             Participants   Present   + Artifact   …
  ┌─────────────────────────────────────────────────────────────────────────┐
  │                          Board                                          │
  │              [Style  Arrange  Comment  …]               [Inspector]     │
  │                    ◇ Payment accepted?                                  │
  │                                                                         │
  │ [Undo Redo] [Select Pan | Draw Shapes Connectors Text | Insert Comment] │
  │                                                      [Zoom Fit Threads] │
  └─────────────────────────────────────────────────────────────────────────┘

Phone
  ‹ Checkout                      Threads  +  …
  ┌───────────────────────────────────────────┐
  │                                           │
  │            ◇ Payment accepted?            │
  │                                           │
  │ [Undo Redo]                 [Zoom   Fit]  │
  │ [Select Draw Shapes Insert Comment More]  │
  └───────────────────────────────────────────┘
```

| Available space | Placement and behavior |
| --- | --- |
| Wide, starting at 1024 px | Center eight tool families 20 px above the safe area. Use 36 px fine-pointer targets and 44 px touch targets. Keep history left and view controls right. Move the side controls one row up if their measured bounds meet the dock. Open a 288 px inspector on the free side, 22 px from the edge and 84 px above the bottom. Preserve the camera. |
| Tablet or split view, at least 600 × 480 px | Keep eight families if they fit. Reuse the saved Bottom, Left or Right position on touch screens. Open choosers toward the board. Put the inspector opposite the dock if at least 320 px of board remains visible. Otherwise use a sheet. Keep Pan with finger and tool lock accessible without a keyboard. |
| Narrower than 600 px, shorter than 480 px or insufficient room | Use the six phone targets above. Six 44 px buttons, five 4 px gaps and two 8 px insets use 300 px. Put connectors, text and notes in Insert, Pan and preferences in More. Collapse optional history or view buttons into More before shrinking touch targets. Restore the previous dock position when space returns. |
| Selection | Show Style, Arrange, Comment and a menu next to the selection. Keep Read label and Send to agent reachable there. Put duplicate, delete, grouping, frame actions, link, lock, library and cover commands in context. Never place a second long strip over the work. On a phone, anchor the short row above the dock if all candidate positions cover the selection. |

Measure the available editor, including safe areas, zoom and open panels. Reuse the obstruction checks in `selection-toolbar.tsx`. A menu can scroll vertically inside the visible viewport. The dock never scrolls. Opening Threads, a picker or a composer replaces an overlapping inspector. Preserve unsent input. Return focus to the initiating control, or the stage if the control disappeared.

On desktop, the family icon selects the last tool and its chevron opens a labeled chooser. On touch, tap a family to see the choices with the current tool checked. Keep the active tool's icon visible after choosing it. A second tap on a repeatable tool toggles its lock. Offer a visible lock as well. A tool change clears that lock. Drawing and erasing continue until the user switches tools. Text and comments open their editors immediately.

| Entry | Contents |
| --- | --- |
| Select, Pan | Pointer, marquee, lasso, contain or overlap, hand and input preferences. |
| Draw | Freehand, eraser, draw to shape, bucket and laser. Keep pen and eraser next to each other. |
| Shapes, Connectors | Rectangle, diamond, ellipse, frame, line, arrow and Connect objects. Show line and arrow route previews. Keep the presentation connection visually distinct from an annotation arrow. |
| Text, Insert | Text, sticky note, HTML artifact, nested canvas, image, web embed, library, Mermaid, data chart and agent actions. Keep Add artifact in the header for authors. |
| Comment, Threads | Pin, area and selection feedback, existing HTML Inspect, discussion search, filters, drafts and delivery status. |
| Zoom, canvas menu | Zoom presets, minimap, grid, snapping, appearance, file operations, preferences, commands, shortcuts, view mode and presentation. Separate permanent resource deletion from clearing a drawing. |

Style applies to the next mark when a drawing tool is active. With Select active, it edits only compatible selected objects. Show mixed values until a field changes. Display actual stroke, pattern, corner and tip samples on the controls. Preview a swatch or dragged value locally. Commit one change on release. Escape discards the preview without restoring stale data over a collaborator's edit. Arrange contains geometry, order, transforms and alignment. Hide fields that don't apply.

Use one labeled sheet on a phone with a fixed heading, Close and a scrollable body. Start at up to 60% of the visible height for tools. Allow expansion and account for the keyboard. Keep the existing review drawer behavior. A visible action must always substitute for hover, right-click, drag, a hardware key or a long press.

## Interaction and acceptance matrix

### Drawing and selection

| ID | Starting point | Acceptance |
| --- | --- | --- |
| D1 | Pointer and Shift selection | Add or remove with Shift, select all, cycle overlapping shapes with Alt-click and enter a group to edit one member. Marquee and lasso honor contain or overlap. Deep selection can start above an object. Exclude hidden, clipped and locked content. |
| D2 | Shape click or drag | Create default or dragged rectangles, ellipses and diamonds. Shift constrains proportions and Alt draws from center. Switch shape type without losing text, style or bindings. Drag from the toolbar with a translucent preview and cancel without saving. |
| D3 | Whole ellipse | Convert to a 35% pie slice. Drag start and sweep independently, edit percent or degrees, restore a full ellipse and duplicate into the next slice. Hit-test the wedge and align with its full ellipse. |
| D4 | Freehand and eraser | Use real pen samples, simulated pressure or constant width. Handle coalesced input and single dots. Preview erasures, allow restoring marked items before release and undo the stroke once. Never erase a discussion or delete its source resource through an ink gesture. |
| D5 | Manual shape tools | Recognize a sketched rectangle, circle, diamond, line or arrow. Bind recognized arrows. Retain ambiguous ink for correction. Fill the smallest enclosed region even across multiple strokes. Preserve holes, restyle existing paint and explain open or complex regions without creating debris. |
| D6 | Basic move and corner resize | Move, resize with edge and corner handles, rotate, snap angles, flip both axes and duplicate by Alt-drag. Support multi-selection transforms, center resize and 1 or 10 unit nudges. Edit position, dimensions, aspect ratio and angle numerically. Recalculate handles at every zoom. |
| D7 | Flat groups and alignment | Nest groups, isolate members, group or ungroup, align on six axes and distribute spacing in two directions. Raise or lower one level or to either end. Preserve relative order. Lock and unlock individual objects or all. Locked items stay discoverable for unlocking. |
| D8 | Clipping frames | Name frames, wrap a selection, select all children, remove all children while preserving their world positions, or remove the frame. Update membership after drag and resize. Clip both paint and selection. Cross-frame arrows and their labels stay visible. |
| D9 | Color, width, fill and dashes | Separate stroke, background and text colors. Offer transparent, hex with alpha, shades, favorites, colors on the board and eyedropper. Support solid, hachure, cross-hatch and zigzag fills, solid, dashed and dotted strokes, three line weights, three roughness levels, sharp or rounded corners and opacity. Copy and paste compatible styles. |
| D10 | Text and shape labels | Double-click or press Enter to edit at the caret. Support multiline paste as a block or lines, automatic and fixed wrapping, draggable wrap width, font size, horizontal and vertical alignment. Bind, unbind, wrap and unwrap text. Increment numbered or lettered lists on duplicate. Edit an Alt-dragged copy immediately. |
| D11 | System text and notes | Offer handwriting, sans, serif and code faces, font search, preview, favorites and custom font resolution. Keep a local fallback. Test CJK, RTL and IME input. Click for a square sticky or drag to size. Start typing, fit down to the minimum font, then grow. Preserve the chosen height and font ceiling. Show the creation date when known. |
| D12 | PNG, JPEG and WebP | Insert by picker, paste or drop. Add safe SVG, GIF, BMP, ICO, AVIF and JFIF inputs. Preserve aspect by default. Crop, reposition, rotate, flip, reset and export without changing the original bytes. Loading one large image leaves other objects interactive. |

### Paths, links and navigation

| ID | Starting point | Acceptance |
| --- | --- | --- |
| P1 | Two-point line or arrow | Drag a segment or click to build a path. End at the last point, Enter or double-click. Add midpoint handles, select several vertices, duplicate, move or delete them and break or close a polygon. Show Finish and Cancel on touch. |
| P2 | Straight arrows and connections | Switch between sharp, curved and orthogonal paths. Drag an elbow segment and preserve it while rerouting. Bind to the outline or a fixed interior point. Show midpoint hints, allow temporary bypass and global binding preferences. Reconnect either endpoint without losing the rest of the path. |
| P3 | One arrow tip | Choose both ends independently. Support none, arrow, bar, solid or outlined circle, triangle and diamond, plus the six cardinalities. Read older dot and crow's-foot variants. Double-click a tip to toggle it. Repeat A to cycle routes. Drag the label along the path. Short arrows retain visible tips. |
| P4 | Manual connection creation | With a node selected, Ctrl/Cmd and a direction create the next node and bound arrow. Alt and a direction move to the nearest node in that direction, including unlinked nodes. Preserve bound arrows through navigation. A drawing arrow never changes a prototype route. |
| P5 | HTML and nested board navigation | Create, edit, remove and follow HTTPS or in-board object links. Copy an object link, jump to the target, and report missing targets. Activate supported video, social and document embeds on demand, including in view and presentation modes. Provide an external link when embedding fails. |
| P6 | Pan, pinch, fit and 5% to 400% zoom | Support hand, Space, middle drag and right drag. Distinguish a context click from a pan. Add mouse and trackpad wheel mappings, pointer-centered pinch, horizontal and vertical scroll, 100%, fit, enlarge, selection and zoom to 3000%. Recover offscreen content in one action. |
| P7 | Dotted board | Toggle grid, spacing, snap step, object alignment, equal gaps, midpoint and binding separately. Show guides while dragging or resizing and offer temporary bypass. Set board background independently. Drag the minimap viewport, click to recenter and wheel to zoom. |
| P8 | Thread search and artifact focus | Search text, labels and frame names with result counts, next, previous, no matches and a visible match. Offer command search, hints, shortcuts, language and theme preferences, object count, scene dimensions and precision fields. View mode blocks writes. Zen hides controls and retains a way out. |
| P9 | Tablet docks and Pan with finger | A finger pans empty space in Select. Pen mode lets a finger pan over objects. A second contact cancels a provisional finger edit and starts navigation. Ignore incidental touch during a pen stroke. Handle capture loss, rotation and switching tabs without leaving a mark. |
| P10 | Existing buttons, keyboard and labels | Give each action a name, state, shortcut and visible focus. Support arrow navigation within tool groups, Home, End, Enter and Escape. Provide a keyboard-accessible object list, selection announcements and non-drag controls. Test translated labels, RTL layout, reduced motion and 200% browser zoom. |

### Clipboard, files and reusable content

| ID | Starting point | Acceptance |
| --- | --- | --- |
| I1 | Same-tab copy and plain text | Keep the private marker for Scena objects. Add explicit copy as Excalidraw, PNG, SVG, source and text. Recognize Excalidraw clipboard data, files, links, spreadsheet data and Mermaid before plain text. Offer Paste as plain text. Preserve the system clipboard in an editor or preview. |
| I2 | Board snapshots | Open, drop and save `.excalidraw` JSON. Support Save as, rename, active-file changes and a download fallback. Offer insert or new board before replacing content. Warn before clearing a drawing. Keep unrelated HTML, nested boards and discussions safe. Undo an import once. |
| I3 | CLI PNG capture | Preview whole board, selection or frame, select PNG or SVG, filename, background, padding, dark mode, scale and optional drawing data. Copy or download either format. Restore drawings from both images. Show pixel dimensions and a watermark option. Tile large jobs with progress, background execution and cancel. Offer smaller clipboard copies above 40 megapixels. |
| I4 | Duplicate on one board | Add a selection to a personal library. Search, multi-select, insert by click or drag, remove, reset, pin open and restore after reload. Import and export `.excalidrawlib` files. Browse public libraries on request, preview and confirm additions. Offer the publication workflow only after the user chooses what to share. |
| I5 | Pasted text | Preview and insert labeled, editable bar, line and radar charts from tab, comma or semicolon data. Handle headers, quoted cells, currencies, percentages, negatives, multiple series and transposed data. Malformed data retains its text. |
| I6 | Manual diagrams | Paste Mermaid or open a source editor. Show preview and line errors without changing the board. Insert editable flowcharts, swimlanes, sequence, class, entity-relationship and state diagrams. For supported image-only diagrams, show that distinction and retain the source. |
| I7 | Server saves and draft recovery | Show pending, saved, disconnected, denied and conflict states. Recover unsent drawing edits after reload. Recheck grants and compare object versions before retry. Never replay a comment or agent request by inference. Keep interface settings per device. |

### Collaboration, generation and presentation

| ID | Starting point | Acceptance |
| --- | --- | --- |
| C1 | Presence, follow, board links and roles | Invite an editor, commenter and viewer. Show smooth cursors, names, selected objects and live selection outlines. Follow or spotlight a participant, then leave follow by panning. Revocation ends the stream and access. Local undo leaves another person's intervening edit intact. |
| C2 | Persistent freehand | Draw a fading laser trail locally and to other participants. Allow viewers to point without saving content. Click links or activate embeds while pointing. Verify a stationary pointer expires. No laser enters undo, exports, screenshots or agent context. |
| C3 | Scena pins, Inbox and review threads | Navigate conversations by keyboard. Keep replies, edits, resolve, reopen, deletion rights and recoverable drafts tied to the right board or review. Test guest comments with a scoped link. Preserve the original target through revision changes and geometry transforms. |
| C4 | Selection or area sent to agent | Request a diagram from text and refine editable results. Select a wireframe, add instructions, produce a working HTML preview and copy its source. Require explicit submission, show the recipient, capture scope, progress and failure. Generated HTML runs through the existing artifact sandbox. |
| C5 | Connected HTML player | Support a separate frame sequence with thumbnail list, drag or keyboard reorder, range selection, add, duplicate, skip, jump and restart. Include tagged templates, recents and personal or shared layouts. Start from a selected frame. Preserve the prototype player's branching, visited state and Back history. |
| C6 | Next and Back | Assign ordered reveals to objects or groups within a frame. Preview and reorder steps. Use Alt+A to add a slide in the editor. Advance through steps before changing slides. Reverse and restart restore the right visibility. Offer arrows, swipe, fullscreen, autoplay, a hidden-control affordance, interactive embeds and reduced motion. |
| C7 | Local presentation | Add private presenter notes with links and text sizing. Synchronize authorized viewers to slide and step. Support reactions, raised hands, admission, spotlight and a QR-paired phone remote. End or revoke a session and verify that old controllers lose access. |
| C8 | Share a board | Share a revocable, read-only slide link or embed. Respect download preferences. Export an ordered deck to PDF and PPTX. Check slide count, cropping, fonts and images. Keep private notes, credentials, comments, excluded frames and other boards out of the files. |

The [published animation description](https://plus.excalidraw.com/changelog) specifies sequenced reveals within frames. The presentation controls, gesture assignments and thresholds here are Scena design choices. Verify them in Scena before updating the user guide.

## Implementation sequence

### 1. Make every command reachable

Use one typed registry in `web/src/canvas/tools.ts` for labels, icon, permission, availability, shortcut, selection state and execution. Drive `canvas-dock.tsx`, keyboard handling, context actions, command search and help from it. A shortcut must never bypass the disabled state. Ignore composition, editable fields, active previews, modal dialogs and gestures owned by the player. Escape closes the innermost surface first.

Retain the existing letter shortcuts and `0` for Fit. Add the [upstream aliases](https://github.com/excalidraw/excalidraw/blob/9743fa54/packages/excalidraw/actions/shortcuts.ts) where they don't collide. Expose a keymap preference for users who expect `0` to erase. Resolve exact modifier combinations before plain letters. For example, Shift+X recognizes a sketch and X draws freehand.

| Task | Shortcuts to expose, with Ctrl or Cmd as Mod |
| --- | --- |
| Create or point | V, H, R, D, O, A, L, P, X, T, N, E, F, K, B, Shift+X, I, Q and 1 through 9. Keep C for Connect and M for Comment. |
| Find and inspect | Mod+/, Mod+Shift+P, Mod+F, ?, Alt+/, Alt+M, Alt+S, Mod+', Alt+R and Alt+Z. |
| Edit | Mod+Enter for vertices or finish typing, W to wrap or unwrap, Alt+W for automatic sizing, Mod+K for a link, Mod+Shift+L for lock, Mod+Alt+C or V for styles. Preserve Scena's Shift+Escape to discard text. |
| Arrange | Mod+G and Mod+Shift+G, Mod+Alt+F, Shift+H or V, Mod+[ or ], platform modifiers for front or back, Mod+Shift+arrows for alignment, Alt+H or V for distribution. |
| View and files | Shift+1 through 3, Mod+0, plus and minus, Mod+O, Mod+S, Mod+Shift+E and Shift+Alt+C for PNG. Require confirmation on clear. |

Exercise every family and selection action by role and keyboard. Replace tests for scroll arrows with tests that useful controls actually fit. Reuse existing end-to-end assertions for the resulting board edits.

### 2. Persist drawings and resolve geometry once

Keep [Scena's DOM and SVG composition](../architecture/adr/0013-collaborative-canvas.md). Mounting a second editor over the board introduces a second camera, selection model and undo history. It also puts a pointer surface between authors and the live previews.

Extend `src/store/boards.rs` and `web/src/canvas/model.ts` together. Add optional, typed fields with omitted defaults. Keep legacy `color`, `filled`, `dashed`, `stroke`, `font_size` and relative `points` readable. Validate all nested data in Rust and TypeScript. Compare nested values independently of property order on rebase.

| Proposed data | Invariant |
| --- | --- |
| Object style | Use explicit background, fill pattern, stroke style, opacity from 0 to 100, roughness from 0 to 2, deterministic seed, corners, font, alignment, automatic sizing, route, arrowheads and label position. An absent style preserves existing rendering. |
| Geometry | Keep local x, y, width and height. Store rotation in radians, flips, layer order, lock, optional group ancestry, normalized crop within image bounds, and ellipse start and sweep. Freehand pressure samples match the number of points and fall between 0 and 1. |
| Paths | Resolve first and last vertices against existing endpoint IDs. Retain intermediate points, closed state, fixed segments, binding modes and normalized ports. Keep labels at a fraction of path length. A presentation connection requires two different targets. |
| Board and session | Save board background, frame order and reveal groups through versioned writes. Keep camera, selection, laser, open panels, last tool and input preferences out of shared objects. Keep presenter notes out of ordinary viewer responses. |

In `geometry.ts`, convert local to world coordinates once. Compute transformed bounds, inverse-transform pointer hits and intersect ports with actual outlines. Use the same resolved paths for rendering, hit areas, labels, handles, clipboard, fit, minimap and export. Mirror visible bounds in `src/store/boards/requests.rs` for agent context. A bent arrow can enter a requested region even if both endpoints lie outside it.

Keep the cached freehand outlines and memoized marks. Key shape paths by geometry and style. Panning must leave unrelated SVG paths and iframe instances intact. Sort DOM and SVG content consistently for paint, hit testing and export. Preserve original insertion order for automatic cover selection. Keep review overlays above editable content.

In `use-canvas-gestures.ts`, collect provisional samples locally. Commit a gesture as one versioned change through `use-board.ts`. Cancel on pointer loss or a transition to pinch. Extend `structure.ts`, clipboard cloning, undo and deletion together. Remap copied references and detach missing endpoints at their visible positions.

### 3. Reuse geometry and interchange code where it fits

Use upstream [recognition](https://github.com/excalidraw/excalidraw/blob/9743fa54/packages/element/src/convertToShape.ts), [bucket fill](https://github.com/excalidraw/excalidraw/blob/9743fa54/packages/element/src/bucketFill.ts) and [elbow routing](https://github.com/excalidraw/excalidraw/blob/9743fa54/packages/element/src/elbowArrow.ts) as behavioral references. Compare a pinned module behind a small adapter with a local port on the same fixtures. Prefer a module when it takes geometry alone. Port the isolated calculations when it requires the editor's mutable scene, app or history. Preserve [MIT notices](https://github.com/excalidraw/excalidraw/blob/9743fa54/LICENSE) and applicable dependencies' notices for reused code.

For bucket fill, flatten nearby visible outlines, split intersections, find the smallest enclosing face and preserve inner holes. Limit the number of segments per operation and report complexity limits. For elbow routing, build orthogonal candidates from padded endpoint bounds and headings. Penalize bends and respect fixed spans. Recompute only affected paths.

Share one conversion layer across scenes, libraries, clipboard, charts and Mermaid. Lazy-load the [upstream Mermaid converter](https://github.com/excalidraw/excalidraw/blob/9743fa54/packages/excalidraw/package.json) pinned there at 3.6.0. Adapt the [chart parser and generators](https://github.com/excalidraw/excalidraw/tree/9743fa54/packages/excalidraw/charts) to return ordinary editable marks. Test with remote font and asset requests disabled.

Read `elements`, safe `appState` fields and `files`. Validate first. Allocate IDs, then remap bindings, label containers, frames, groups, links and files. Convert absolute positions to frame-local positions. Reverse this mapping on export. Normalize images through the authorized board image store. Import no review credentials, permissions, sessions or discussions.

The starting limits are 512 objects, 2 MiB of object data and 2,048 points per object. Check the complete converted result before committing. Report unsupported elements and limits with counts. Never silently truncate, flatten editable geometry or replace current work on failure. Track larger scenes and the hosted 4,000 px image option explicitly when evaluating parity. Scena's current image path starts at a 2,048 px maximum dimension.

### 4. Add view, transfer and collaboration commands

Keep local rendering independent of network services. Embed safe images as data and embed editable drawing data only by explicit choice. Explain which objects an export includes. For HTML, offer an authorized static capture when available or identify omitted cards before saving. A cross-origin iframe cannot supply pixels to an ordinary canvas export. Never include private preview URLs, capabilities, form data, draft text or agent metadata in transferable data.

Consolidate paste and drop handling in `use-canvas-clipboard.ts` and `images.tsx` so a pasted file has one consumer. Keep untrusted SVG and imported HTML out of the app DOM. Validate embed providers, request network access only after activation and keep external frames isolated from the review bridge.

Extend the presence channel in `src/service/boards.rs` with bounded, expiring pointer samples and presentation events. Keep authoritative board changes independent of frame rate. A viewer can point but cannot mutate a drawing. Recover local pending edits only under the original identity and board. Recheck authorizations on reconnect, export and retrieval.

### 5. Present frames and verify the whole workflow

Build on `presentation.tsx`. Offer Frames or Connected artifacts when both are available. Entering the player preserves the board camera, runtime previews and selection. Use stable frame and object IDs for reveals. Keep current slide, step and audience reactions in the session. Issue short-lived remote control grants that cannot edit the board or read other reviews. Test the actual deck in a PDF viewer and a presentation reader.

Run the [development checks](../misc/howto-develop-and-test.md) and record the tested revision, environment and results against the matrix.

1. Open an existing board, update one style, reload and compare the saved objects. Exercise undo after independent and conflicting edits. Check viewer, commenter, editor, scoped link and revoked access paths.
2. At 1440 × 900, 1024 × 768, 768 × 1024, 600 × 480, 390 × 844, 320 × 568 and 844 × 390, open the longest chooser, select several shapes and type a reply. Check both themes, side docks, orientation changes and keyboard insets. Verify pen latency and palm handling on hardware before claiming device coverage.
3. Exercise D1 through P10 on a populated board. Drag a framed, rotated decision node attached to a labeled elbow. Verify bounds, clipping, outline, duplicate, undo, reload and agent capture. Pan a board near its object limit and check for iframe reloads or path regeneration.
4. Exchange a labeled, grouped scene with the upstream editor in both directions. Open exported PNG and SVG as drawings. Reinsert a library item twice, edit one copy and confirm independence. Check a malformed scene, denied clipboard permission and an oversized image.
5. In two sessions, point at a live HTML review, add feedback, send an explicit request, reveal frame contents in order and disconnect a controller. Reopen the original review. Check that preview state and thread identity survive.
6. Record a real browser run from the tested build. Show tool discovery, pen or pointer input, a live edit, reload, another viewport, export and reopening. Identify simulated inputs and any unverified rows separately. Keep private launcher URLs and credentials out of the video.

## Implementation evidence

The implementation uses Scena's board model and command registry. The desktop dock splits remembered tool families and the touch dock opens compact choosers. Style and Arrange expose the properties for the selection. The canvas guide describes the resulting commands and workflows.

These checks exercise the corresponding acceptance criteria through the browser, geometry helpers, persistence and the CLI. The list identifies test sources so the checks can be repeated on a later revision.

| Criteria | Verification in Scena |
| --- | --- |
| D1, D2, D6, D7 | [Drawing and transformations](../../web/e2e/canvas-parity-foundations.spec.ts), [shape actions](../../web/e2e/canvas-shape-actions.spec.ts), [selection controls](../../web/e2e/canvas-selection-toolbar.spec.ts) and [collaboration](../../web/e2e/canvas-collaboration.spec.ts). Geometry, constrained shapes, locks, group paths, transforms, layers and alignment survive edits. |
| D3–D5, D8 | [Editing gaps](../../web/e2e/canvas-editing-gaps.spec.ts) and [frame membership](../../web/e2e/canvas-structure.spec.ts). Covers percent and degree wedge edits, next-wedge duplication, Alt restoration on an eraser stroke, transparent bucket holes, recognition and frame resize with atomic undo. |
| D9–D12 | [Advanced controls](../../web/e2e/canvas-advanced-controls.spec.ts), [docking and text](../../web/e2e/canvas-docking.spec.ts), [transfer](../../web/e2e/canvas-transfer-browser.spec.ts) and [capacity](../../web/e2e/canvas-capacity.spec.ts). Independent fill and stroke, saved note size and time, text fitting, binding and unbinding existing text, original image bytes and 4K storage. |
| P1–P4 | [Path and binding edits](../../web/e2e/canvas-parity-foundations.spec.ts), [shape actions](../../web/e2e/canvas-shape-actions.spec.ts), [editing gaps](../../web/e2e/canvas-editing-gaps.spec.ts) and [view controls](../../web/e2e/canvas-view.spec.ts). Includes fixed elbow spans across endpoint edits, polygon vertices, label movement, custom ports and linked-node navigation. |
| P5–P8 | [Advanced controls](../../web/e2e/canvas-advanced-controls.spec.ts), [view controls](../../web/e2e/canvas-view.spec.ts), [interchange](../../web/e2e/canvas-interchange.spec.ts) and [provider activation](../../web/e2e/canvas-embed-provider.spec.ts). Tests activation consent, credential stripping, object search, minimap, zoom, snapping, grid and view modes. |
| P9–P10 | [Input](../../web/e2e/canvas-input.spec.ts), [tablet](../../web/e2e/canvas-tablet.spec.ts), [responsive controls](../../web/e2e/canvas-controls.spec.ts) and [language](../../web/e2e/canvas-advanced-controls.spec.ts). Chromium simulates touch, pen and palm contacts. Physical pen latency requires hardware. |
| I1–I3 | [Clipboard](../../web/e2e/canvas-clipboard.spec.ts), [interchange](../../web/e2e/canvas-interchange.spec.ts) and [transfer](../../web/e2e/canvas-transfer-browser.spec.ts). Checks file round trips, active-file permission fallback, atomic background import, embedded PNG/SVG scene data and tiled export above 40 megapixels. |
| I4–I6 | [Interchange](../../web/e2e/canvas-interchange.spec.ts) and [transfer](../../web/e2e/canvas-transfer-browser.spec.ts). Includes preview and selection for legacy public libraries, editable chart data and image-only Mermaid source retention. |
| I7 | [Drawing recovery](../../web/e2e/canvas-drawing-recovery.spec.ts) and [concurrent edits](../../web/e2e/canvas-sync.spec.ts). Tests offline replay, intervening edits, expired authentication and role revocation. |
| C1–C3 | [Collaboration](../../web/e2e/canvas-collaboration.spec.ts), [cursor](../../web/e2e/canvas-cursor.spec.ts), [discussion requests](../../web/e2e/canvas-discussion-requests.spec.ts), [comments](../../web/e2e/canvas-comments.spec.ts) and [presentation](../../web/e2e/canvas-frame-presentation.spec.ts). Presence, coediting, laser expiration, thread anchors and scoped writes. |
| C4 | [Generation workflow](../../web/e2e/canvas-advanced-controls.spec.ts) tests explicit diagram and wireframe requests, board updates from a test agent, the returned interactive HTML and source copy. Local author access and scoped peer denials are covered in [runtime tests](../../tests/runtime.rs). Connect an agent to receive and implement real requests. |
| C5–C8 | [Frame presentations](../../web/e2e/canvas-frame-presentation.spec.ts), [connected prototypes](../../web/e2e/canvas-presentation.spec.ts). Reveal order, remote pairing, presence, admissions, hands, private notes, PowerPoint, live HTML viewport behavior, published links, cross-origin embedding and revocation. The hosted and local runtime tests cover management grants and isolated listener access. |

The capacity check uses a 4,096-object board near the 16 MiB object-data limit. The responsive QA used Chromium desktop, tablet and phone viewports in light and dark themes, including narrow split-screen and landscape phone layouts. The recording uses synthetic drawings and HTML artifacts.

The manual editor pass also committed Japanese IME composition, Japanese, Chinese, Korean, Arabic and Hebrew strings, then verified persistence after reload. It exercised the keyboard object list, RTL command chooser and reduced-motion settings. A 720 × 450 CSS viewport at device pixel ratio 2 approximated the reflow of 200% browser zoom. The Mermaid editor produced 53 editable objects across flowchart, subgraph, sequence, class, entity-relationship and state examples with external requests blocked.

The public upstream editor at excalidraw.com loaded an exported Scena drawing with nine elements. Its downloaded file reopened in a separate Scena board. Five native objects persisted on reload with the group, both frame memberships, arrow bindings, label, elbow routing, arrowhead and sticky note intact.

Actual Chromium tab capture exported a two-page PDF and published two slides containing different live HTML colors and labels. Independent pixel checks matched both slides. A stale capture frame and an incorrect tab handle were refused and their tracks stopped. The public reader returned 404 after revocation.

Provider checks activated actual YouTube, Vimeo, GitHub Gist, StackBlitz, Excalidraw, SimplePDF, GIPHY and Microsoft Forms content. The broker sends an origin-only referrer to YouTube. Reddit and Val Town returned HTTP 403 in the QA browser. Their canonical destinations and the activation gate passed automated checks. Provider access still follows the service’s own policies.

Scena retains its board and export limits. PNG export supports up to 300 megapixels and 100,000 pixels per side. Clipboard PNGs reduce to at most 40 megapixels. Published decks support 128 slides and reveal steps in total, within 32 MB. Command and preference translations cover English, Brazilian Portuguese, Spanish and Arabic. Some inspector and review strings use English.
