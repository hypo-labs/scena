# ADR 0008 — Durable agent delivery

**Status** Accepted.

When a reviewer posts and sends a standalone review comment or a canvas discussion, Scena saves the feedback and the delivery request in one transaction. A retry returns the original request. Keep the feedback content under its existing review or canvas identity.

Watchers deliver pending references in order. A reference remains pending until the authorized consumer acknowledges it or records an outcome. A terminated watch can deliver the same reference again. Acknowledgment and thread resolution have independent lifecycles.

Scena provides delivery and lookup independently of agent hosts. The owner can connect a native session monitor or run a local dispatcher. A dispatcher locks the target locally and leaves uncertain or failed deliveries recoverable. For fresh review turns, saving a reply and acknowledging its delivery is atomic. Canvas receivers claim requests and record their outcome. A delivery acknowledgment or heartbeat does not establish that the work succeeded.

Each standalone review has one queue at its current authority. A hosted review accepts explicit requests from people with comment access. On authenticated hosts, consuming a request requires an active CLI credential and Editor access to the review. Check both on each poll and in the transaction that acknowledges the request. Browser sessions and scoped automation credentials cannot consume requests. Trusted hosts use the same network boundary as the review. Upgrading a trusted instance to authenticated hosting closes pending anonymous requests and retains their comments.

For HTML embedded in a canvas, Scena posts the comment to the review first. The browser then checks the canvas context and sends the thread to the canvas queue. If the tab reloads between those steps, the reviewer can resume the request on the same card. Reopening the thread never sends it. The tab scopes the pending request to the canvas, user, card, review and thread IDs.

A canvas records the attempt ID for a discussion or an embedded HTML thread in the same transaction as the request. The marker survives receipt pruning. A retry after pruning reports an expired receipt and leaves the queue unchanged. A deliberate new request uses a new attempt ID.

Only an explicit, authorized agent request enters the agent queue. Form submissions have a separate queue. The preview and browser shell cannot start an agent process. Recheck access to the saved context when a consumer retrieves it.
