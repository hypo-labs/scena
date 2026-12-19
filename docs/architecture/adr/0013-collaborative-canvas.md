# ADR 0013 — Collaborative canvases and visual inspection

**Status** Proposed with the canvas implementation.

## Context

An author can compare two HTML files while a reviewer circles a control and an agent inspects the result. All three need the same saved layout. The reviewer may have a modal open that the agent cannot reconstruct from the file.

## Decision

Keep the existing artifact, review and revision identities. A canvas owns placements, connections, annotations and its own discussions. Each HTML placement references one review. It runs in Scena's existing isolated preview. The Artifacts catalog opens a canvas at `/boards/{id}` and a single review at `/reviews/{id}`.

Use the same Rust operations and SQLite tables in local, private and authenticated modes. Each write carries an expected version and an atomic set of upserts and removals. After a conflict, clients retry independent edits and rebase replies by message ID. The server checks the complete graph, revision preconditions and grants. Undo applies only when the affected objects still match the participant's edit.

Keep cursor, selection, activity and camera in memory. Browser clients refresh authorized presence separately from board content. Moving a cursor never requires a new content snapshot. Cards for the same review share reads while each iframe keeps its own runtime state. Authenticated previews still issue a separate ticket per placement. Polling covers reconnects and scoped Tailnet links. Tailnet links bind a role to a single local board. The private listener never serves the catalog. Hosted access to the board and to each review remains separate.

Use positioned DOM nodes for HTML, SVG for vector marks and Perfect Freehand for stroke outlines. Keep the camera in world coordinates. This preserves iframe state as the author moves and zooms. Annotations can use placement-relative coordinates. The original revision provides context when content moves.

The CLI returns structured JSON and PNG. Chromium renders the requested area in a temporary profile. Live context requires an explicit image attachment. The server compares the board version and visible review set at upload and checks dependencies on every read. A fresh render can differ from a live browser even on the same revision.

## Nested canvases

A canvas card stores the target board ID and its placement on the parent. Its pins belong to the parent. The target opens in the same tab. The write transaction checks access to each new target and rejects cycles across boards.

The path follows the cards the user opened. A shared child can have several parents, so a direct link starts at the linked board. The browser keeps the path and view state for navigation. Only the active editor runs. Leaving a board closes its event stream, releases its previews and ends its presence. Returning loads a fresh authorized snapshot and restores the view. Drafts and local credentials stay scoped to the board.

A board can mark one direct HTML placement as its cover. Visible cards share a metadata read for that board. The server checks board access and returns the selected review and revision, falling back to the first visible HTML placement in insertion order. The browser requests an isolated thumbnail for each card large enough to show one. Moving the card off screen releases the preview. Loading the parent never starts a child editor or follows links to grandchildren.

Scoped links and captures show a placeholder because their permissions cover only the parent. Publishing a board with nested links stops before the first upload. Board IDs belong to one server.

## Editing and feedback

A frame owns a coordinate system and clips its children. A group changes selection and movement without introducing a clipping boundary. An image placement carries a digest. The board stores the bytes once, outside its object snapshot. Removing or replacing a placement leaves an undo window. Requests retain their captured image dependencies.

The card mounts the same review surface as an individual review. Element anchors, quotes, replies and lifecycle events belong to the original review. Canvas pins use the same conversation components with board coordinates and board permissions. The local launcher proves the owner's identity and places a board capability in the URL fragment. The browser clears the fragment and keeps the capability in tab storage. Embedded writes check both authorization and current placement. Scoped Tailnet links retain their role. Authenticated review permissions remain independent. CLI board creation and
opening return a private launcher as the local author browser link. The plain
local board URL permits canvas edits and discussions. Embedded HTML review
writes require the local author capability. Scoped peer opening returns the
full link with the peer credential and role. The browser checks write access
from the server's snapshot before enabling HTML comment controls.

The browser checks a digest of the selected context before submission. The server recomputes the digest in the write transaction, including the HTML revisions. This lets unrelated edits proceed without silently replacing the requested content. CLI clients can still require an exact board version.

Only an explicit submission enters the agent queue. Store the selection or area, visible dependencies, review revisions and optional message in a single transaction. Check recipient access again on retrieval. At capacity, a hosted submission can reclaim an inaccessible pending request. A credential expiring alone does not invalidate the recipient.

The optional dispatcher runs beside Codex. It subscribes to queue notifications over SSE and reads the durable queue on startup and reconnect. A timed watch covers proxies that block streams. The worker locks the board and Codex thread locally. It claims each delivery on the server before passing a reference to the chosen thread. If delivery is uncertain, the worker pauses until someone checks the session and reports the outcome.

A canvas message belongs to its authenticated account or a browser identified by a board-specific digest of a private key. Shared links and display names cannot establish individual authorship. Removing a message leaves a placeholder so later replies retain their positions. The author can delete a conversation containing only their own messages. Once someone else replies, deleting the whole conversation requires management rights. Saved requests keep their original context.

Presence reports listening, current selection and recent activity separately. The recipient reports when work starts and how it ends. Completion and failure release the queue. A plain acknowledgment records no outcome. A heartbeat cannot prove that an agent is doing work.

## Resource deletion

The catalog and canvas expose deletion to resource managers. The local private
listener and trusted hosted listener accept writes from their exact app origin.
On an authenticated server, deletion requires management access to the target
review or board. Scoped links carry permissions for their own review or board.

A deletion removes the resource, its placements and dependent graph objects in
one write transaction. Each affected canvas advances its version. Captured agent
requests that reference the deleted resource and screenshots that depend on a
deleted review are removed. Review links, preview tickets and submission grants
expire with the registration. Deletion also retires the resource’s local peer or
guest listener. Local source files stay in the workspace. Only an explicit open
can register a deleted source again.

## Alternatives and limits

We considered Yjs and Yrs. A server already owns each board and validates individual changes against review permissions. Versioned operations keep that decision in one transaction. Revisit a CRDT for offline writers or character-level collaboration. A separate sync host would also require a second authority for local files.

A published board is an independent copy. Artifact uploads, graph creation and screenshot uploads can fail separately. The CLI reports partial publication. V1 excludes bidirectional workspace replication, live source coediting and MCP. A board holds up to 4,096 objects and 16 MiB of serialized object data. Image placements share their PNG bytes. The board can store up to 128 MiB of image data, with a 4 MiB limit per image and dimensions up to 4,096 × 4,096 pixels. Screenshots have a separate 64 MiB quota and a 4 MiB limit per image. Agent requests accept up to 64 selected object IDs and 512 KiB of saved object context.

## Verification

The runtime tests cover stale writes, restart and scoped links. Authenticated tests exercise grants and stream revocation. The browser suite covers independent previews, concurrent replies, annotation visibility, capture and undo. See [the canvas guide](../../misc/howto-canvas.md) for the local, Tailscale and hosted paths.
