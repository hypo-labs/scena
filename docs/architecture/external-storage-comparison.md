# External storage for hosted Scena

This comparison informed the original PostgreSQL deployment. See
[ADR 0014](adr/0014-hosted-postgresql.md) for database ownership and
[ADR 0015](adr/0015-hosted-artifact-storage.md) for independent artifact storage.

A reviewer opens a canvas on Monday, marks up an HTML revision, and leaves
a comment for an agent. EKS replaces the Scena pod that night. On Tuesday,
the same URL should open the same canvas, the same preview bytes, and the
same discussion. A separate recovery drill should prove that an operator
can recover those records after a database loss.

Hosted Scena can start with one replaceable application pod and an external
PostgreSQL database. Keep SQLite for local reviews and single-host installs
that use a durable local volume. Store published HTML and canvas image bytes
in PostgreSQL with their metadata for the first deployment. This gives
operators one data store to restore while we learn how large it gets.

## Comparable deployments

| Project | Persistence and recovery | Availability and installation |
| --- | --- | --- |
| Penpot, design review with interactive prototypes and comments | PostgreSQL stores application data. Compose defaults to separate database and asset volumes. The Kubernetes chart also supports S3 for assets. Its file export covers designs and assets. [Prototype review](https://help.penpot.app/user-guide/prototyping-testing/testing-view-mode/) · [Docker backup](https://help.penpot.app/technical-guide/getting-started/docker/#backup-penpot) · [File export](https://help.penpot.app/user-guide/export-import/export-import-files/) | The Helm chart expects operator-provided PostgreSQL and Valkey or Redis. It documents replica scaling and the need for S3 or a ReadWriteMany volume when frontend and backend replicas span nodes. It lists RDS as a PostgreSQL option. [Helm chart prerequisites and scaling](https://github.com/penpot/penpot-helm/tree/develop/charts/penpot) |
| AFFiNE, collaborative documents and whiteboards | PostgreSQL stores users, documents and permissions. Uploads use a mounted directory or object storage. Recovery covers the database, matching files, and configuration. The guide restores into a fresh target and checks documents, uploads and admin access before retiring the source. [Self-host guide](https://docs.affine.pro/self-host-affine/) · [Backup and restore](https://docs.affine.pro/self-host-affine/administer/backup-and-restore) | The recommended Compose stack includes Redis for sync and tasks. It runs a separate migration container and waits for it to finish before starting the application. The documented template runs one application container. [Compose reference](https://docs.affine.pro/self-host-affine/references/docker-compose-yml) |
| HedgeDoc, collaborative Markdown editing | Supports a PostgreSQL or SQLite database and filesystem or S3-compatible image storage. A configured session secret lets sessions survive restarts. [Configuration](https://docs.hedgedoc.org/configuration/) | Its FAQ directs operators to run one instance and let the orchestrator replace it. Multiple servers sharing the same database can produce missing or broken content. [HedgeDoc FAQ](https://docs.hedgedoc.org/faq/#can-i-run-multiple-instances-on-the-same-database) |
| tldraw sync, collaborative canvas SDK | The recommended Cloudflare template stores room state in Durable Objects' SQLite storage and large assets in R2. Long-term document history and application authorization are the integrator's responsibility. [tldraw sync deployment guide](https://tldraw.dev/docs/sync) | Each document needs one authoritative room process. Durable Objects provide that routing in the template. A custom WebSocket backend must enforce the same rule. [tldraw sync room ownership](https://tldraw.dev/docs/sync#websocket-server) |

## EKS and local storage

The current SQLite schema already stores accepted HTML revisions and canvas
images as database bytes. Scena also uses in-process broadcasts for review
and board updates. Canvas presence is transient. A PostgreSQL backend needs to preserve the existing board version checks
and the retry IDs that prevent duplicate writes.
[SQLite review schema](../../src/store.rs) ·
[SQLite board schema](../../src/store/boards.sql) ·
[Board event handling](../../src/service/boards.rs) ·
[Canvas ADR](adr/0013-collaborative-canvas.md)

- Run the first EKS release with one active app replica and a replacement
  rollout. A replica count of one still allows overlap during a default
  rolling update. Use the Deployment's `Recreate` strategy for upgrades.
  It stops old pods before starting the new revision. This means a brief
  service interruption. If strict single-writer ownership must hold under
  forced deletion or node partition, enforce it outside the pod.
  [Kubernetes Deployment strategies](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy)
- Put the PostgreSQL connection, OIDC configuration and secrets outside the
  pod's writable filesystem. Keep the review and preview hosts stable.
  Require a valid database connection and compatible schema before marking
  the app ready. If a deployment requests PostgreSQL and cannot connect,
  fail startup. An empty SQLite database would look like a successful
  deployment with missing reviews.
- Run schema changes once before starting the new version. Document how operators run the migration, check the schema, and recover
  from a failed upgrade.
  Retain the current SQLite startup path for local users. Use a
  database-consistent snapshot for local recovery. SQLite WAL needs
  processes on the same host. A shared network mount is unsuitable for
  that mode.
  [SQLite online backup](https://www.sqlite.org/backup.html) ·
  [SQLite WAL limitations](https://www.sqlite.org/wal.html)
- Treat database failover, pod replacement, and multi-replica collaboration
  as separate acceptance tests. RDS Multi-AZ can provide database failover.
  Before adding app replicas, verify cross-pod update delivery, reconnects,
  presence semantics, and concurrent writes. Start from versioned reads
  and existing reconnect behavior when evaluating how to deliver events.
  [RDS Multi-AZ DB instances](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZSingleStandby.html) ·
  [Scena reconnect behavior](readme.md#preview-and-revision)

## What we need to recover

Restore into a separate database and start Scena with the matching release
and the appropriate host and identity configuration. PostgreSQL logical
dumps offer a portable backup for a database. RDS point-in-time recovery
creates a new instance. Keep the deployment configuration and secret
references in the recovery plan. Preserve Scena's existing authenticated
restore behavior by invalidating old sessions, automation credentials,
and preview tickets before the restored database accepts traffic.
[PostgreSQL logical backups](https://www.postgresql.org/docs/current/app-pgdump.html) ·
[RDS point-in-time restore](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html) ·
[Authenticated restore contract](../misc/howto-authenticated-hosting.md#upgrade-back-up-or-restore)

Use one fixture for the pod replacement and restore drills. Publish two HTML
revisions, leave a thread on the earlier revision, and pin feedback to a
canvas card. Add a drawing, an image, a reply, and an agent request. After
replacement, use the same URLs to check revision digests, the original
anchor and reply order, the canvas layout and images, and the request's
delivery state. On the restored instance, sign in again, check access
grants, and confirm the old credentials fail. Record the recovery time
and the last recovered write from each drill.

Keep the instance backup distinct from any future review export. A
portable review or canvas needs its referenced HTML bytes, anchor context,
thread history, and canvas dependencies. An export can preserve those
relationships without carrying live credentials or applying the source
instance's access grants to the destination. The existing roadmap proposes
transferring a local review with its threads.
[Scena review transfer roadmap](../product/roadmap.md)

Revisit object storage when measured database growth or restore time
justifies it. If we split bytes from metadata, we also need a recovery rule.
An accepted revision must reference immutable bytes. A restore must recover
every object version the database references, including revisions held by
threads or agent requests. Test missing objects and partial uploads before
claiming the split deployment can recover.

## Measured Scena workload

We ran the same Linux release binary with both backends on December 16, 2026.
One loopback HTTP client ran five warmups and 200 measured iterations per
backend. Each iteration published a small HTML document, commented, replied,
republished, created and edited a canvas, then read both snapshots. The
script checked the responses and exported bytes outside the timed sections.

| Operation | SQLite median / p95 (ms) | PostgreSQL 17.12 median / p95 (ms) |
| --- | ---: | ---: |
| Publish | 0.416 / 0.782 | 0.865 / 1.555 |
| Comment | 0.451 / 0.811 | 1.210 / 2.027 |
| Reply | 0.415 / 0.700 | 0.858 / 1.488 |
| Republish | 0.403 / 0.652 | 0.917 / 1.669 |
| Create canvas | 0.336 / 0.514 | 0.683 / 1.391 |
| Edit canvas | 0.578 / 1.229 | 1.924 / 3.267 |
| Read review | 0.355 / 0.650 | 0.773 / 1.518 |
| Read canvas | 0.269 / 0.435 | 0.737 / 1.281 |

The largest median difference was 1.346 ms for a canvas edit. PostgreSQL
added a Docker network hop. Both databases used memory-backed storage.
The measured workload allocated 638,976 additional bytes of SQLite pages
and 983,040 additional bytes in the PostgreSQL database including catalogs.
Those counts exclude journals, cluster-wide WAL and filesystem overhead.

These results describe one sequential client with small artifacts. They
cannot predict RDS latency, sustained disk I/O, or contention on the single
serving connection. Run the [benchmark](../../scripts/benchmark-storage)
on Linux with Docker and a release build to repeat the comparison.

```sh
npm --prefix web ci
npm --prefix web run build
cargo build --release --locked
scripts/benchmark-storage --binary target/release/scena --repeats 200
```
