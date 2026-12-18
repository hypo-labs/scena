# Host Scena with PostgreSQL

Run Scena on an ephemeral host and keep its data in a separate PostgreSQL database.
The database holds review and canvas state, comments, and hosted access
records. By default it also holds published HTML and PNGs. To store new
artifact bytes elsewhere, see [artifact storage](howto-artifact-storage.md).
Local reviews, peer links, and the default hosted setup continue to use SQLite.

## Set up the database

Provision a dedicated PostgreSQL database for each Scena instance. Give Scena a login role that owns the database and can create objects in its `public` schema. Use a direct database endpoint. Scena holds a session advisory lock on its single application connection. If you use PgBouncer, use session pooling. [PgBouncer pooling modes](https://www.pgbouncer.org/features)

The hosted process accepts one of these settings.

| Variable | Value |
| --- | --- |
| `SCENA_DATABASE_URL` | A `postgres://` or `postgresql://` connection URL. |
| `SCENA_DATABASE_URL_FILE` | Path to a secret file that contains the connection URL. |

Use a secret manager for the URL. Percent-encode special characters in the username or password. Use `sslmode=verify-full` for a remote database and provide its CA through `sslrootcert` when needed. Mount that CA at the path visible to Scena. On RDS, use the RDS CA bundle for your region. [PostgreSQL connection URIs](https://www.postgresql.org/docs/18/libpq-connect.html#LIBPQ-CONNSTRING-URIS) · [RDS PostgreSQL TLS](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html)

Use an empty database for a new instance. Start with `--authenticated --init-if-empty` for the first OIDC deployment, or run `scena hosted init` before starting it. On a trusted private network, omit both flags and keep both origins on the private network. Scena records the hosting mode at initialization and checks it on later starts. The PostgreSQL URL takes precedence over `SCENA_DATA_DIR`. An explicit `--data-dir` selects SQLite and conflicts with the PostgreSQL variables.

For authenticated hosts, `scena hosted init`, `scena hosted bootstrap`, and `scena hosted revoke --credential ID` use the same PostgreSQL configuration. Use PostgreSQL tooling for database maintenance and backups. This setup starts a fresh PostgreSQL instance. SQLite data needs a separate migration.

## Try a private server with Docker

For an isolated development machine, put the URL of a dedicated PostgreSQL 17 database in a file readable by container UID 568. The database must be reachable from the container. Use a build of this checkout.

```sh
docker build -t scena:postgres .
docker run --rm --read-only --name scena \
  -p 127.0.0.1:8787:8787 \
  -e SCENA_PUBLIC_URL=http://127.0.0.1:8787 \
  -e SCENA_PREVIEW_ORIGIN=http://localhost:8787 \
  -e SCENA_DATABASE_URL_FILE=/run/secrets/database-url \
  --mount "type=bind,src=$HOME/.config/scena/database-url,dst=/run/secrets/database-url,readonly" \
  scena:postgres
```

Open `http://127.0.0.1:8787`. This private mode grants full access to anyone who can connect. Keep the published port on loopback. The secret file is the only mount. For a disposable database and automated recovery checks, run `scripts/qa-postgres --image scena:postgres`.

## Run on Kubernetes or EKS

Use the [PostgreSQL Deployment and Service template](../../deploy/kubernetes/postgres.yaml) with an image that includes PostgreSQL support. The template runs authenticated Scena as UID 568. It uses a ClusterIP Service and mounts only the OIDC configuration and secret. Set the image reference, app origin, preview origin, and readiness probe `Host` header before applying it.

The template assumes an existing cluster, database, OIDC provider, and HTTPS ingress. Route both names to the `scena` Service on port 8787. Preserve the request `Host` header and let server-sent events stream without buffering. Use `/healthz` for a load balancer probe that sends the target address as its `Host`. The pod readiness probe uses `/readyz` with the app hostname and checks the database.
If you choose [S3 artifact storage](howto-artifact-storage.md#use-s3-from-a-kubernetes-pod),
verify object access by publishing and opening a review. [Kubernetes HTTP probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/) · [Amazon EKS network security](https://docs.aws.amazon.com/eks/latest/best-practices/network-security.html)

Use one replica with the `Recreate` strategy. Expect a short outage during a rollout. Keep the PostgreSQL database outside the pod and on a separate lifecycle from any disposable namespace. Keep the app and preview hostnames stable when you replace a pod. [Kubernetes Deployment strategies](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy)

### Create the secrets and deploy

Select the target namespace in your `kubectl` context. Configure the OIDC client with the app callback. For the `local` provider in the [OIDC example](../../deploy/authenticated/auth.oidc.example.json), the callback is `https://reviews.example.org/auth/callback/local`. Replace the example issuer and client ID. Set `client_secret_file` in `auth.json` to `/etc/scena/oidc/oidc-client-secret`.

Create the two Secrets from private files outside the checkout. In this example, `database-url` contains the PostgreSQL URL and `oidc-client-secret` contains the OIDC client secret. The manifest reads the database URL through `secretKeyRef`. For file-based injection, replace that environment entry with `SCENA_DATABASE_URL_FILE` and project the URL as a read-only file. [Kubernetes Secrets](https://kubernetes.io/docs/concepts/configuration/secret/)

```sh
kubectl create secret generic scena-database \
  --from-file=database-url="$HOME/.config/scena/database-url"
kubectl create secret generic scena-oidc \
  --from-file=auth.json="$HOME/.config/scena/auth.json" \
  --from-file=oidc-client-secret="$HOME/.config/scena/oidc-client-secret"
kubectl apply -f deploy/kubernetes/postgres.yaml
kubectl rollout status deployment/scena
```

Sign in through the app as the first administrator. Get the bootstrap code and enter it at `/auth/bootstrap` on the app host. Keep the code private.

```sh
kubectl exec deployment/scena -- scena hosted bootstrap
scena hosted doctor --public-url https://reviews.example.org \
  --preview-origin https://previews.example.org --json
```

After the first start, remove `--init-if-empty` from the manifest. Publish a review, post a comment, and add the review to a canvas. Apply the updated manifest and run `kubectl rollout status deployment/scena`. Open the same review and canvas. Check that the preview, comment, and canvas changes are still present.

Live EKS and managed database failover still need verification. Run the pod replacement and recovery checks on your cluster before depending on the deployment.

## Back up and restore

Use the PostgreSQL provider's backup and point-in-time recovery for routine recovery.
For filesystem or S3 artifact storage, [back up both stores](howto-artifact-storage.md#back-up-and-restore)
and restore the corresponding artifact bytes before starting Scena. A custom-format `pg_dump` gives you a portable backup of one Scena database. Store it in protected storage because it contains artifact content, comments, and credential records. Use PostgreSQL client tools that match the source server's major version. [PostgreSQL backup and restore](https://www.postgresql.org/docs/18/backup.html) · [`pg_dump`](https://www.postgresql.org/docs/18/app-pgdump.html)

Create `scena-source` and `scena-restore` entries in `~/.pg_service.conf` with `host`, `port`, `dbname`, `user`, and the TLS settings. Store any passwords in `~/.pgpass` with mode 0600. The restore entry must point to a fresh database owned by the target Scena role. Keep Scena pointed away from that database until cleanup succeeds. [PostgreSQL service file](https://www.postgresql.org/docs/18/libpq-pgservice.html) · [PostgreSQL password file](https://www.postgresql.org/docs/18/libpq-pgpass.html)

```sh
umask 077
pg_dump --dbname='service=scena-source' --format=custom --file=scena.dump
pg_restore --dbname='service=scena-restore' --single-transaction \
  --no-owner --no-acl scena.dump
```

`pg_restore` runs with the target Scena role so it owns the restored objects. Use a trusted dump and confirm the target before restoring. [`pg_restore`](https://www.postgresql.org/docs/18/app-pgrestore.html)

### Invalidate restored credentials and links

A backup can contain credentials or links that you revoked after it was taken. Run the [cleanup script](../../deploy/postgres/after-restore.sql) on the restored database before starting either hosting mode. It checks the schema version and takes the same advisory lock as the server for the duration of the transaction. [PostgreSQL advisory locks](https://www.postgresql.org/docs/18/explicit-locking.html#ADVISORY-LOCKS)

The transaction revokes review invites, hosted sign-ins, automation credentials, form submission grants, and pending access invitations. It clears in-flight login and preview state, removes external API approvals, and withdraws existing public links. Review data, queued form responses, accounts, and organization grants stay available.

```sh
psql -X --set=ON_ERROR_STOP=1 --dbname='service=scena-restore' \
  --file=deploy/postgres/after-restore.sql
```

Start the restored instance with the original hosting mode and a fresh OIDC sign-in where applicable. Compare a known artifact revision, comment, and canvas with the source. Verify old credentials and public links fail. Issue new invitations, links, and submission grants as needed. Approve external API origins again for reviews that need live data.

We verified the dump, restore, and cleanup procedure against PostgreSQL 17 fixtures for both hosting modes.
