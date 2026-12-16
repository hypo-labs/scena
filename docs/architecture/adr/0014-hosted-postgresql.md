# ADR 0014 — Hosted PostgreSQL storage

**Status** Proposed for the first deployment on replaceable hosts.

## Context

A team publishes two revisions of a review and pins it to a canvas. After a pod replacement, the same URLs need to show the same revisions, comments, attachments and canvas. The author’s working copy can be offline.

The SQLite design already stores accepted HTML and PNG bytes in the same database as their references. The host needs exclusive access to that database file. The [deployment comparison](../external-storage-comparison.md) also found that collaborative editors often keep live coordination in one process, even when they use external storage.

## Decision

Keep local profiles and peer links on SQLite. Keep the existing hosted volume path as the default. Allow private and authenticated servers to select a dedicated PostgreSQL database. Each instance uses one backend. Switching the connection URL to an empty database starts a different instance. This change provides no data transfer between backends.

Use SQLx drivers behind the [store adapters](../../../src/store/backend.rs). The same Rust operations check grants, validate writes and apply retries on both backends. PostgreSQL has its own versioned schema, identity columns for stable insertion order, and triggers for access changes and image retention. By default, publish revision bytes and metadata in one transaction and
keep PNGs in the database. [ADR 0015](0015-hosted-artifact-storage.md)
describes the optional external byte store.

Run one active server. The serving connection holds a PostgreSQL session advisory lock and acquires it again on reconnect. Administration commands can connect separately. A transaction advisory lock serializes access changes and credential revocation. A third lock serializes schema initialization. Use a direct connection or a session pool.

## Consequences

A replacement server needs the database URL, origin settings and any identity configuration. With database or S3 artifact storage, it needs no application disk. Clients reconnect after an interruption. Live presence, private preview keys and event streams have process lifetimes. Multiple active replicas would need shared coordination for those features and for agent delivery.

The single connection limits throughput. Database latency affects every query in a request. Measure this against the intended deployment before moving busy instances. An external artifact store adds a dependency and changes how operators back up and restore the instance.

A restored snapshot can revive revoked credentials. The [recovery procedure](../../misc/howto-postgres.md#back-up-and-restore) invalidates credentials and links before the restored server accepts traffic. Routine pod replacement retains the original database and needs no restore.
