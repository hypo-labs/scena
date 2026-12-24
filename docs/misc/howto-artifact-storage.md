# Store hosted artifact bytes

Choose a database for review state first, then choose where Scena stores
published HTML revisions, canvas image uploads, and context screenshots.
Both private and authenticated hosted instances can use any artifact backend.
Local reviews and peer links use their existing storage.

| Host | Database | Artifact storage |
| --- | --- | --- |
| Docker host with a disk | SQLite on a persistent volume | Database, a persistent filesystem, or S3 |
| Replaceable container or Kubernetes pod | [Dedicated PostgreSQL](howto-postgres.md) | Database or S3 for a deployment without application disk, or filesystem with a persistent volume |

The database holds comments, permissions, and references to artifact bytes. External storage applies to new writes. Existing inline HTML
and PNGs remain readable. Scena pins the location on the first committed
external write and checks it at startup. Preserve it when replacing the server. Health checks cover the application and database.
To verify object access, publish a revision and read it from the review.

## Configure the server

Set these environment variables on the hosted process. For Compose,
put them under the Scena service's `environment` section.

| Variable | Value |
| --- | --- |
| `SCENA_ARTIFACT_STORAGE` | `database` (default), `filesystem`, or `s3`. |
| `SCENA_ARTIFACT_DIR` | Absolute path to a writable directory on a persistent mount. Use a path without symlink components. |
| `SCENA_S3_BUCKET` | Private bucket for `s3`. |
| `SCENA_S3_ENDPOINT` | Custom S3-compatible origin URL. Omit for AWS S3. Use only the scheme, hostname, and optional port. |
| `SCENA_S3_REGION` | Signing region. Defaults to `auto` for Cloudflare R2 endpoints. Elsewhere it uses `AWS_REGION`, then `AWS_DEFAULT_REGION`, then `us-east-1`. |
| `SCENA_S3_PREFIX` | Optional object prefix dedicated to this instance. |
| `SCENA_S3_ALLOW_HTTP` | Set to `true` for an HTTP endpoint on an isolated test network. Use HTTPS in production. |

Choose a service that supports conditional `PutObject` with `If-None-Match: *`.
Scena checks the size and SHA-256 digest when reading an existing key.
For S3, grant `GetObject` and `PutObject` to the configured key namespace.
Use an instance or workload role on AWS where available. Scena supports
EC2, ECS task roles, EKS Pod Identity, and a web identity token file with
`AWS_ROLE_ARN`. For static credentials, set `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY`, with `AWS_SESSION_TOKEN` for temporary credentials.
Each of these three settings accepts a `_FILE` variant. Mount secret files
read-only. Keep credentials out of Compose files and Kubernetes manifests.

Objects live under `sha256/` in the filesystem directory or under the S3
prefix. Use mode `0700` for the filesystem's `sha256` subdirectory. Each
key ends in a SHA-256 digest. The pin records the absolute filesystem path
or the S3 endpoint, bucket, and prefix. Keep the bucket or directory
private. Scena applies access checks when serving the bytes. Exclude these
objects from expiration rules while current or backed-up database rows
can reference them. Git can hold the editable source. Keep the artifact
store in your hosting and backup system.

## Mount a filesystem store in Docker

Add this fragment to the service in the Compose project. For a bind mount,
create `./artifacts` on durable storage and make it writable by UID and
GID 568 before starting the container.

```yaml
services:
  scena:
    environment:
      SCENA_ARTIFACT_STORAGE: filesystem
      SCENA_ARTIFACT_DIR: /artifacts
    volumes:
      - ./artifacts:/artifacts
```

Merge these entries with the existing service settings and mounts. Publish
a new review revision and upload a canvas image. Recreate the service and
check that both still open. Keep the original database configuration.

## Use S3 from a Kubernetes pod

Start with the [PostgreSQL Deployment template](../../deploy/kubernetes/postgres.yaml).
In the Scena container's `env` list, add the following entries and replace the
example bucket and region. Set up the service account or inject credentials
from a Secret before applying the manifest.

```yaml
- name: SCENA_ARTIFACT_STORAGE
  value: s3
- name: SCENA_S3_BUCKET
  value: example-private-scena
- name: SCENA_S3_REGION
  value: us-east-1
- name: SCENA_S3_PREFIX
  value: reviews-production
```

For R2, change the region to `auto` and set `SCENA_S3_ENDPOINT` to
`https://ACCOUNT_ID.r2.cloudflarestorage.com` for your account. Use credentials
with access to the target bucket. Keep the bucket outside the disposable
namespace. Use one replica and `Recreate`. With filesystem storage on
Kubernetes, mount a PersistentVolumeClaim at `SCENA_ARTIFACT_DIR` and check
that the security context lets UID 568 write there. Preserve mode `0700` on
`sha256/` when remounting. With a driver that honors `fsGroupChangePolicy`,
prepare the volume root with GID 568, group write access and the setgid
bit, then use `fsGroupChangePolicy: OnRootMismatch` in the pod security
context. Check permissions again after replacing the pod.

Publish a revision, save a canvas image and attach a screenshot. Replace the
pod. Open the same review and canvas. Check the new revision, both PNGs, and
the existing discussion. Run this check in your cluster before production.

## Upload limits

An HTML file can be up to 5 MiB. A canvas PNG can be up to 4 MiB and have
up to 4096 pixels on each side. The server allows up to 4096 uploaded images
and 128 MiB of uploaded image bytes per canvas. Drawing import and transfer
have separate limits. Context screenshots have a separate 64 MiB budget per canvas. The same limits apply to every backend.

## Back up and restore

For `database` storage, back up the database. For `filesystem` or `s3`,
back up the database and every object under its configured storage location.
Stop writes while you take the paired backups. Record the artifact backend
and location with the backup, and keep secrets in separate protected storage.

1. Take the [SQLite volume backup](howto-harden.md#back-up-before-an-upgrade)
   or [PostgreSQL backup](howto-postgres.md#back-up-and-restore).
2. Copy the artifact directory or use your bucket backup tools. Preserve
   object keys and contents. Keep a copy off the host and separate from the
   disposable deployment.
3. Restore the database to isolated storage. Follow its restore procedure
   to invalidate restored credentials and public links. Restore the paired
   objects at the configured location. For a filesystem rehearsal, mount
   an isolated copy at the original container path to keep the existing pin.
4. With the server stopped, verify every referenced external object. Run
   this under the service account with the restored database and artifact
   settings. Use the first command for SQLite and the second for PostgreSQL.

   ```sh
   scena hosted verify-artifacts --data-dir "$RESTORED_DATA_DIR"
   scena hosted verify-artifacts
   ```

   Before the first external write, the command reports zero objects and
   leaves the location unpinned. Snapshots from versions without artifact
   storage support contain only inline data. Skip this step for those
   snapshots. Scena upgrades the schema on first start.

   When the destination has a different storage location, configure it and
   add `--adopt-location` to the appropriate command. Scena updates the pin
   only after it verifies every referenced external object at the destination.
   Copy the artifacts before this step.
5. Start the recovered server on isolated URLs. Verify a known review and its
   discussion, an older inline revision if present, a newer external
   revision, a canvas image, and a screenshot before routing traffic.

The Compose fragment was checked against the authenticated Compose
template. The Kubernetes fragment was checked against the single-replica
template. Rehearse recovery against your own volume or bucket.
