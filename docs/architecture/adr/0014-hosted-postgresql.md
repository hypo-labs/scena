# ADR 0014 — Persistence and hosted storage

**Status** Accepted.

Local profiles and peer links use SQLite. Hosted instances use either a dedicated SQLite volume or a dedicated PostgreSQL database. Each instance selects one backend. The same service operations enforce authorization, validation, and idempotent writes on either backend. Selecting a different database does not migrate its data.

Run one active server per hosted database. SQLite requires an exclusive local volume. PostgreSQL holds a session advisory lock for serving ownership and reacquires it on reconnect. Use a direct or session-pooled connection. Serialize schema initialization and access mutations. A replacement server reconnects to the same state. Moving to multiple active replicas requires shared coordination for events, presence, preview keys, and agent delivery.

Configure artifact bytes independently of the database. Store inline bytes by default. Hosted filesystem or S3 storage applies to new HTML and PNG writes while existing inline bytes stay readable. External objects use content-addressed SHA-256 keys. Write bytes before committing the reference and pin the storage location on the first committed external write. The database remains the authority for metadata and access. Retain externally stored objects while present or backed-up references may need them.

A recovery must restore matching database and artifact bytes and invalidate restored credentials and links before accepting traffic. Verify the restored artifact store before startup. Routine replacement keeps the existing state without restoring a snapshot.

[PostgreSQL operations](../../misc/howto-postgres.md) · [Artifact storage operations](../../misc/howto-artifact-storage.md)
