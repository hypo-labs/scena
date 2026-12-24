# ADR 0013 — Collaborative canvas

**Status** Accepted.

A canvas owns its placements, annotations, connections, and discussions. HTML placements reference existing reviews and revisions. Each preview has its own isolated document and uses the same review access policy. HTML comments remain attached to the source review. Canvas comments refer to canvas coordinates or objects.

One server owns each canvas. Store versioned operations with atomic upserts and removals. Validate the resulting graph, revision preconditions, and grants in the write transaction. Resolve conflicts by retrying independent changes and rebasing replies by message identity. Undo only applies while affected objects still match the participant's edit. This keeps authorized operations under one transaction and avoids a separate synchronization authority. Revisit CRDTs if offline concurrent writers or character-level collaboration become necessary.

Presence, selection, camera, and presentation position have transient lifetimes. Persist drawing and presentation metadata with canvas content. The browser and capture renderer use consistent geometry. Capture requests retain their revision and dependency evidence. An explicit agent request persists with its context in one transaction, with authorization checked again on retrieval.

A canvas grant can raise access to approved direct HTML placements. Viewer inherits Viewer. Commenter and Editor inherit Commenter. The first approved placement requires review management access. Removing the last placement removes its inherited contribution. Publishing revisions, managing review access, and form submission or processing require independent artifact permissions. Nested canvases keep their own access policy and the graph rejects cycles. Older unapproved placements retain independent preview checks.

A published canvas is an independent copy. Report partial publication and preserve its dependency relationships. Resource deletion removes placements and dependent data in a transaction. Deleting a source review revokes dependent slide publications and removes requests or screenshots that reference it. Capture and request reads recheck current dependency access. Local editable HTML files remain under the author's control.
