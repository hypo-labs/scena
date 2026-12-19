# ADR 0015: Hosted artifact storage

**Status** Accepted.

## Context

A team can replace a Scena container and keep all review state in PostgreSQL.
Published HTML revisions and canvas PNGs also grow with use. An operator can
store those bytes outside the database while keeping review state and access
control in SQLite or PostgreSQL.

## Decision

Select byte storage separately from the database. Hosted instances default
to inline database bytes. Filesystem and S3-compatible storage move new
HTML and PNG writes, including canvas screenshots, to a dedicated location.
Scena reads existing inline bytes alongside external objects.

External objects use SHA-256 content keys. Scena writes the object before
committing its database reference. The database remains the authority for
revision identity, metadata, and access. Scena serves the bytes through
the same application routes. The server pins the external location on
the first committed external write.

## Consequences

A failed database write or resource deletion can leave an unreferenced object.
Deletion removes database references and access. Content keys may be shared by
other resources or backups, so Scena retains the external bytes. Keep the external
store private and retain its objects for as long as any database backup
can reference them. A recovery needs both stores at the same point.
A restore from a database-only backup can recover metadata while leaving
previews or canvas images unavailable. The operator procedure is in
[hosted artifact storage](../../misc/howto-artifact-storage.md#back-up-and-restore).
