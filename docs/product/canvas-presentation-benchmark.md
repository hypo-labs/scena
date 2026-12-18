# Canvas presentation research

We compared eight authoring and playback workflows on December 17, 2026, using product documentation and help centers. Performance and usability in paid accounts remain unmeasured.

## The problem

A board can hold a product brief, several standalone HTML slides, mobile mockups, and the notes from a review. Connecting two artifacts currently explains a relationship visually. The connection also contains enough information to take a viewer from one artifact to another. We can use that relationship when presenting while keeping the board available for arranging and reviewing the work.

Consider two boards:

```text
Presentation                       Prototype

Introduction                       Home
     |                            /    \
     v                           v      v
Research                       Browse  Account
     |                           |      |
     v                           v      |
Proposal                       Detail   |
                                 |      |
                                 +----> Home
```

A presenter needs a predictable sequence on the first board. A prototype tester needs to choose a destination on the second board and return along the route they actually took. Both need the HTML to remain interactive and the viewer to occupy the screen without the usual canvas tools.

## Product comparison

| Product | Authoring and entry | Playback and navigation | Implication for Scena |
| --- | --- | --- | --- |
| Figma Design | Connect triggers to destinations, define multiple journey starts, play inline or open a separate presentation. | Hotspots, arrow navigation, restart, viewport sizing, interaction hints, optional hidden chrome. | A graph captures multiple journeys. Starting at a selected artifact avoids a separate setup step. |
| Figma Slides | Arrange a deck in a focused editor or overview grid. Present the selected slide, with an optional speaker window. | Embedded clickable prototypes, presentation transitions and optional preloading. | Slide decks benefit from retaining live interactions. Speaker features require additional presenter state. |
| Google Slides | Launch from the active slide or the beginning. Speaker view is an alternate entry. | Arrow navigation, numbered jumps, first/last shortcuts, fullscreen, slide list and audience tools. | A visible Present control and simple keyboard commands cover the frequent path. Direct jumps recover from mistakes during a talk. |
| Claude Design and Claude Slides | A chat generates an editable, interactive artifact. Designs and decks have separate creation templates. | In-place presentation, keyboard navigation for decks and export to downstream tools. | Authors can make presentations from working HTML with little setup. Keep keyboard and focus behavior part of the player contract. |
| Miro | Arrange board frames and launch presentation from the board toolbar. | Arrow navigation, grid of frames, temporary return to canvas, speaker notes, coordinated audience participation. | Closest match to our free-form canvas. Playback should be reversible and should leave the board arrangement intact. |
| Penpot | Connect boards, optionally define starts, open View from the design workspace. | Arrow navigation, authored interactions, board list, full screen and zoom, reset. | One player supports both a sequence and an interactive flow. |
| PowerPoint | Define deck order, custom subsets, and links on content. | Sequential playback, direct jumps, action buttons, private notes and display controls. | Explicit links enable alternate routes and sections. Separate ordering can wait until someone needs it. |
| Gamma | Present a deck in the current tab or fullscreen. | Progress indicator, private speaker view, content-level highlighting and navigation. | Show progress when the ordering is known. Keep optional presentation tools away from the active content. |

### Figma Design and Slides

Figma's prototype player offers both a local preview for iteration and a dedicated presentation. Its model includes a trigger, destination, action and transition. A flow represents a connected user journey and has a starting screen. Connected frames participate in the flow, and unconnected frames can be browsed when the page lacks prototype connections. The player also provides a flow selector and restart. [Prototype concepts](https://help.figma.com/hc/en-us/articles/360040314193-Guide-to-prototyping-in-Figma) · [Playing prototypes](https://help.figma.com/hc/en-us/articles/360040318013-Play-your-prototypes)

Frame sizing matters for prototypes. The viewer can keep a frame at its defined size, fit it to the available space, or let a responsive layout adapt. Device framing and interaction hints support usability sessions. Figma exposes keyboard navigation as a preference because interactive content may need those keys. Its presentation interface can also conceal controls for a cleaner test. [Playback options](https://help.figma.com/hc/en-us/articles/360040318013-Play-your-prototypes)

Figma Slides makes the slide order visible through a slide list and grid. Its slide player can open an audience window plus a private speaker window. It can also play a prototype inside a slide, subject to the prototype's own access rules. Decks can be prepared for offline playback, with limits on interactive embeds. [Slides editor](https://help.figma.com/hc/en-us/articles/24170630629911-Explore-Figma-Slides) · [Presenting a deck](https://help.figma.com/hc/en-us/articles/24338209202327-Present-a-slide-deck) · [Prototypes in slides](https://help.figma.com/hc/en-us/articles/24290046072727-Add-interactive-prototypes-to-slides)

Scena already has live, isolated HTML previews. Most prototype interaction behavior can live in that HTML. Our missing capability is navigation across placements, including a clear boundary between authored interactions and the host's presentation controls.

### Google Slides

The common workflow needs one toolbar action. Playback begins at the current slide, and the presenter can use keys or on-screen arrows. A slide list and numbered jumps support non-sequential access. The presentation has explicit start/end boundaries and an exit action. [Present slides](https://support.google.com/docs/answer/1696787)

The longer meeting workflow adds presenter notes, monitor selection, automatic advancement, captions, pointer and pen, and audience questions. The separation between speaker controls and audience content helps with public talks, but it also introduces another window and its own synchronization requirements. [Keyboard shortcuts](https://support.google.com/docs/answer/1696717) · [Presentation display options and tools](https://support.google.com/docs/answer/1696787)

For a connected chain, Scena can provide the familiar slide workflow with no additional deck entity. A screen picker and a restart action cover most recovery and rehearsal needs.

### Claude Design and Claude Slides

Claude Design launched with an AI-driven canvas for prototypes, decks and other visual work. Anthropic describes an iterative workflow using direct edits, comments and conversation, with export including standalone HTML. The current product also has a dedicated Slides template. The standalone Design product closed on December 14, 2026, so the relevant current workflow lives in Claude's artifacts interface. [Design launch](https://www.anthropic.com/news/claude-design-anthropic-labs) · [Current Design guide](https://support.claude.com/en/articles/14604416-get-started-with-claude-design) · [Standalone migration](https://support.claude.com/en/articles/17440474-move-from-standalone-claude-design-to-claude)

Claude Slides documents a focused keyboard workflow. The player announces the current slide to assistive technology and returns focus to the launch control on exit. Within editing, navigation keys depend on the focused region. Slides can be edited, shown in the same app, and exported. [Artifacts and keyboard access](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them)

For Scena, the parallel is the author's coding agent creating real HTML. That HTML can express rich local interactions already. A portable attribute for cross-artifact navigation gives agents a small authoring contract and preserves the board as the source of destinations.

### Miro and Penpot

Miro's presentation uses frames organized in a sequence and includes a grid for direct jumps. A presenter can briefly switch to the canvas and resume the deck. Participant synchronization, handoffs, comments and facilitation tools extend the meeting workflow. [Miro presentation mode](https://help.miro.com/hc/en-us/articles/34307373858450-Presentation-mode) · [Frames](https://help.miro.com/hc/en-us/articles/360018261813-Frames)

Penpot's view mode plays the interactions between boards, provides regular navigation buttons and a screen list, and can resize the content for the display. Multiple flows have individual starting points. [Prototyping](https://help.penpot.app/user-guide/prototyping-testing/prototyping/) · [View mode](https://help.penpot.app/user-guide/prototyping-testing/testing-view-mode/)

Together they suggest a single workspace-to-player action with a small set of playback controls. Scena can use the existing directed edges and the placement geometry in place of a new frame configuration.

### PowerPoint and Gamma

PowerPoint supports alternate sequences through custom shows and links from content. The presenter can follow a section and return to the primary presentation. The familiar slide show also has a private presenter view, ink and a slide navigator. [Custom shows](https://support.microsoft.com/en-us/powerpoint/create-and-present-a-custom-show) · [Action buttons](https://support.microsoft.com/en-us/powerpoint/add-commands-to-your-presentation-with-action-buttons) · [Presenter view](https://support.microsoft.com/en-gb/powerpoint/training/start-the-presentation-and-see-your-notes-in-presenter-view)

Gamma offers a lightweight viewer for web content, a progress bar, private notes and the ability to highlight parts of a card during delivery. [Gamma presentation mode](https://help.gamma.app/en/articles/8032935-what-s-the-best-way-to-present-my-gamma)

These tools show where separate presentation metadata becomes useful. A later version could support curated routes, speaker notes or a presenter window if the meeting workflow requires it.

## Feature priorities

| Capability | Priority | Reason |
| --- | --- | --- |
| Direct launch and return to the same canvas | Now | Presenting is a temporary activity during a review. |
| Follow directed artifact connections | Now | Both requested workflows depend on the existing graph. |
| Explicit fork choices, history and restart | Now | A graph may branch or revisit a screen. The presenter must choose and recover. |
| Direct screen picker | Now | Separate journeys and one-off artifacts should be reachable without editing connections. |
| Preserve the authored viewport and allow fullscreen | Now | A mobile prototype should still render at its intended width on a desktop screen. |
| Interactive HTML and explicit authored navigation | Now | A real button can take the tester to a connected destination. |
| Keyboard, touch, focus management and progress | Now | Playback needs to work on a laptop, tablet, or keyboard-controlled display. |
| Independent ordered paths and named start points | Later | Covers curated narratives that differ from the graph. |
| Private speaker notes, next slide preview, timer and display selection | Later | Depends on dedicated presenter and audience views. |
| Participant follow, handoff and comments in playback | Later | Canvas already has collaboration tools. A synchronized presentation needs a shared playback protocol. |
| Transition effects, device skins, pointer, black screen, autoplay | Later | Add when a presenter needs more control over delivery. |
| Offline preloading, exports and recordings | Later | Require decisions about artifact revisions, resource loading and snapshot formats. |

## Decision with Astra

We reviewed three approaches with an independent GPT-6.2 Astra high consultation.

1. One graph player where a chain advances in order and branches offer choices.
2. Separate Slides and Prototype modes, each with its own navigation semantics.
3. An ordered slide-only player with independent HTML links for prototypes.

Astra ranked the first approach above the third and second. Both current scenarios already share a directed graph. Figma's prototype and Penpot's view mode provide comparable navigation primitives. Separate modes become useful when the slide order must differ from the prototype graph. We chose the first option, keeping the decision reversible because the relationships already reside in the board objects.

### Interaction contract

- A single Present action opens a focused viewer. A selected artifact is an explicit start. With no selection, choose a deterministic start from the graph, preferring a connected entry point.
- Only complete directed edges between artifact placements define navigation. Arrows attached to notes and shapes, incomplete arrows and freehand annotations retain their visual role.
- Follow a single outgoing edge directly. For several destinations, ask the presenter to choose. Keep a visited path so Back returns through the actual route, even if a cycle exists. A terminal screen stays available until the presenter chooses where to go.
- A screen picker provides access to other artifacts. The progress indicator must correspond to the current path or an unambiguous sequence.
- Preserve the artifact's authored viewport. Fit it proportionally within the available space. Keep the HTML live and isolate the presentation controls from the artifact.
- Author-provided navigation identifies an explicit connected destination. Resolve it in the shell using the active placement, current graph, and existing access rules.
- Exit returns to the canvas at its previous view and restores interaction with board tools. Presentation actions do not edit the graph. Keep normal browser controls available if fullscreen is unavailable.

### Acceptance scenarios

| Scenario | Expected behavior |
| --- | --- |
| A → B → C | Start at A, advance through B and C, go back to B, and exit. Canvas returns to its prior view. |
| A → B, A → C | Next offers B and C. An authored HTML control can select its explicitly connected destination. Back from C returns to A. |
| A → B → A | The cycle is traversable and Back follows the actual visits. |
| Two placements of one HTML file | Each placement keeps its own size, document and interaction state. |
| Several independent chains and isolated artifacts | Launch at a selected item or use the screen picker. No implicit transition between unrelated chains. |
| Native HTML controls | Text, focus, scrolling and form controls work while presenting. Canvas editing shortcuts are inactive. |
| Viewer/commenter, shared and hosted boards | Present the artifacts allowed by the existing board and review access checks. Handle unavailable or deleted destinations. |
| Narrow viewport | Controls remain reachable and the content retains its proportions. Exit restores focus to a visible canvas control. |

