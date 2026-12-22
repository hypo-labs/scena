# ADR 0008 — Durable agent delivery

**Status** Accepted.

Saving feedback explicitly sent to an agent also saves its pending delivery in the same transaction. A retry returns the original request. Keep the feedback content under its existing review or canvas identity.

Watchers deliver pending references in order. A reference remains pending until the authorized consumer acknowledges it or records an outcome. A terminated watch can deliver the same reference again. Acknowledgment and thread resolution have independent lifecycles.

Scena provides delivery and lookup independently of agent hosts. The owner can connect a native session monitor or run a local dispatcher. A dispatcher locks the target locally and leaves uncertain or failed deliveries recoverable. For fresh review turns, saving a reply and acknowledging its delivery is atomic. Canvas receivers claim requests and record their outcome. A delivery acknowledgment or heartbeat does not establish that the work succeeded.

Only an authorized, explicit submission enters the queue. The preview and browser shell cannot start an agent process. Recheck access to the saved context when a consumer retrieves it.
