use super::{hosted_access as access, hosted_auth::Principal, *};

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS local_review_transfers (
    review TEXT PRIMARY KEY REFERENCES registrations(review),
    id TEXT NOT NULL UNIQUE,
    origin TEXT NOT NULL,
    organization TEXT,
    publisher TEXT NOT NULL,
    trusted BIGINT NOT NULL,
    uploaded BIGINT NOT NULL DEFAULT 0,
    revision_count BIGINT NOT NULL,
    hosted_review TEXT,
    published_revision TEXT
);
CREATE TABLE IF NOT EXISTS local_transfer_manifest (
    id TEXT NOT NULL REFERENCES local_review_transfers(id) ON DELETE CASCADE,
    position BIGINT NOT NULL,
    digest TEXT NOT NULL,
    chunk TEXT NOT NULL,
    PRIMARY KEY(id,position)
);
CREATE TABLE IF NOT EXISTS incoming_review_transfers (
    id TEXT PRIMARY KEY,
    publisher TEXT NOT NULL,
    organization TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','committed','canceled')),
    review TEXT
);
CREATE TABLE IF NOT EXISTS incoming_transfer_revisions (
    id TEXT NOT NULL REFERENCES incoming_review_transfers(id),
    digest TEXT NOT NULL,
    html BYTEA NOT NULL,
    bridge_offset BIGINT NOT NULL,
    external_size BIGINT,
    PRIMARY KEY(id,digest)
);
CREATE TABLE IF NOT EXISTS incoming_transfer_manifest (
    id TEXT NOT NULL REFERENCES incoming_review_transfers(id),
    position BIGINT NOT NULL,
    digest TEXT NOT NULL,
    chunk TEXT NOT NULL,
    PRIMARY KEY(id,position)
);
CREATE TABLE IF NOT EXISTS transferred_revision_order (
    review TEXT NOT NULL REFERENCES registrations(review) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    position BIGINT NOT NULL,
    PRIMARY KEY(review,digest)
);";

pub(super) async fn initialize_local(tx: &mut AnyConnection) -> Result<()> {
    // Earlier versions froze even the local delivery receipt. Replace that
    // trigger atomically so the owner can acknowledge existing requests.
    sqlx::query("DROP TRIGGER IF EXISTS freeze_transfer_threads_UPDATE")
        .execute(&mut *tx)
        .await?;
    // Compare every other column, including any added by future migrations.
    let columns: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM pragma_table_info('threads') WHERE name != 'agent_acknowledged'",
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut ack_only = String::from(
        " AND NOT (OLD.send_to_agent=1 AND NEW.agent_acknowledged=1 AND OLD.rowid=NEW.rowid",
    );
    for column in columns {
        let name = column.replace('"', "\"\"");
        ack_only.push_str(&format!(r#" AND OLD."{name}" IS NEW."{name}""#));
    }
    ack_only.push(')');
    // The freeze runs inside the same SQLite write transactions as every
    // local writer (including board placements, peer links and agent CLI).
    for table in ["registrations", "threads", "replies"] {
        for operation in ["INSERT", "UPDATE", "DELETE"] {
            let row = if operation == "INSERT" { "NEW" } else { "OLD" };
            let exception = if table == "threads" && operation == "UPDATE" {
                ack_only.as_str()
            } else {
                ""
            };
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "CREATE TRIGGER IF NOT EXISTS freeze_transfer_{table}_{operation}
                 BEFORE {operation} ON {table}
                 WHEN EXISTS(SELECT 1 FROM local_review_transfers WHERE review={row}.review){exception}
                 BEGIN SELECT RAISE(ABORT, 'review transfer is read-only'); END"
            )))
            .execute(&mut *tx)
            .await?;
        }
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct LocalTransfer {
    pub id: String,
    pub origin: String,
    pub organization: Option<String>,
    pub publisher: String,
    pub trusted: bool,
    pub uploaded: i64,
    pub revision_count: i64,
    pub hosted_review: Option<String>,
    pub published_revision: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    title: Option<String>,
    revision: String,
    version: i64,
    created_at: Option<String>,
    updated_at: Option<String>,
    revisions: Vec<String>,
    threads: Vec<SnapshotThread>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Incoming {
    pub organization: Option<String>,
    pub publisher: String,
    #[serde(flatten)]
    pub operation: Operation,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(crate) enum Operation {
    Stage {
        html: String,
        digest: String,
    },
    StageManifest {
        digest: String,
        position: i64,
        chunk: String,
    },
    Commit {
        digest: String,
        chunks: i64,
    },
    Cancel,
}

const MANIFEST_CHUNK_SIZE: usize = 1024 * 1024;

impl Manifest {
    // The local history is frozen, so serialization produces the same bytes
    // after a retry or owner restart. Stage bounded UTF-8 chunks independently.
    fn operations(&self) -> Result<Vec<Operation>> {
        let body = serde_json::to_string(self)?;
        let digest = format!("{:x}", Sha256::digest(body.as_bytes()));
        let mut operations = Vec::new();
        let mut start = 0;
        while start < body.len() {
            let mut end = (start + MANIFEST_CHUNK_SIZE).min(body.len());
            while !body.is_char_boundary(end) {
                end -= 1;
            }
            operations.push(Operation::StageManifest {
                digest: digest.clone(),
                position: operations.len() as i64,
                chunk: body[start..end].to_owned(),
            });
            start = end;
        }
        operations.push(Operation::Commit {
            digest,
            chunks: operations.len() as i64,
        });
        Ok(operations)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub(crate) enum Receipt {
    Pending,
    Canceled,
    Committed { review: Uuid },
}

impl Store {
    pub(crate) async fn transfer_state(&self, review: &str) -> Result<Option<LocalTransfer>> {
        let row = sqlx::query("SELECT * FROM local_review_transfers WHERE review=$1")
            .bind(review)
            .fetch_optional(self.pool())
            .await?;
        row.map(|row| {
            Ok(LocalTransfer {
                id: row.try_get("id")?,
                origin: row.try_get("origin")?,
                organization: row.try_get("organization")?,
                publisher: row.try_get("publisher")?,
                trusted: row.try_get::<i64, _>("trusted")? != 0,
                uploaded: row.try_get("uploaded")?,
                revision_count: row.try_get("revision_count")?,
                hosted_review: row.try_get("hosted_review")?,
                published_revision: row.try_get("published_revision")?,
            })
        })
        .transpose()
    }

    pub(crate) async fn transfer_source(&self, review: &str) -> Result<PathBuf> {
        let bytes: Vec<u8> = sqlx::query_scalar("SELECT path FROM registrations WHERE review=$1")
            .bind(review)
            .fetch_one(self.pool())
            .await?;
        let path = PathBuf::from(OsString::from_vec(bytes));
        if !path.is_absolute() {
            return Err(StoreError::Invalid);
        }
        Ok(path)
    }

    pub(crate) async fn begin_transfer(
        &self,
        review: &str,
        origin: &str,
        organization: Option<&str>,
        publisher: &str,
        trusted: bool,
    ) -> Result<()> {
        self.transfer_source(review).await?;
        let mut tx = self.access_tx().await?;
        // Hold the same write lock through the freeze. No new delivery can
        // enter the queue between this check and recording the transfer.
        if let Some(thread) = Self::next_agent_request(&mut tx, review).await? {
            return Err(StoreError::PendingAgentRequest(format!(
                "{review}/{thread}"
            )));
        }
        bump_version(&mut tx, review).await?;
        let manifest = manifest_in(&mut tx, review).await?;
        let id = Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO local_review_transfers(review,id,origin,organization,publisher,trusted,revision_count) VALUES($1,$2,$3,$4,$5,$6,$7)")
            .bind(review).bind(&id).bind(origin).bind(organization).bind(publisher).bind(i64::from(trusted))
            .bind(manifest.revisions.len() as i64).execute(&mut *tx).await?;
        // Freeze the exact encoded manifest so a restart or another Scena
        // version can continue without rebuilding or reordering the history.
        for operation in manifest.operations()? {
            if let Operation::StageManifest {
                digest,
                position,
                chunk,
            } = operation
            {
                sqlx::query("INSERT INTO local_transfer_manifest(id,position,digest,chunk) VALUES($1,$2,$3,$4)")
                    .bind(&id).bind(position).bind(digest).bind(chunk).execute(&mut *tx).await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn manifest_operation(&self, id: &str, position: i64) -> Result<Operation> {
        let mut tx = self.pool().begin().await?;
        let chunk: Option<(String, String)> = sqlx::query_as(
            "SELECT digest,chunk FROM local_transfer_manifest WHERE id=$1 AND position=$2",
        )
        .bind(id)
        .bind(position)
        .fetch_optional(&mut *tx)
        .await?;
        let operation = if let Some((digest, chunk)) = chunk {
            Operation::StageManifest {
                digest,
                position,
                chunk,
            }
        } else {
            let (chunks, digest): (i64, Option<String>) = sqlx::query_as(
                "SELECT COUNT(*),MIN(digest) FROM local_transfer_manifest WHERE id=$1",
            )
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            if position != chunks {
                return Err(StoreError::Invalid);
            }
            Operation::Commit {
                digest: digest.ok_or(StoreError::Invalid)?,
                chunks,
            }
        };
        tx.commit().await?;
        Ok(operation)
    }

    pub(crate) async fn local_revision_at(
        &self,
        review: &str,
        position: i64,
    ) -> Result<(String, String)> {
        Ok(sqlx::query_as("SELECT v.artifact,v.digest FROM revisions v JOIN registrations r USING(artifact) WHERE r.review=$1 ORDER BY v.rowid LIMIT 1 OFFSET $2")
            .bind(review).bind(position).fetch_one(self.pool()).await?)
    }

    pub(crate) async fn local_revision_ids(&self, review: &str) -> Result<Vec<String>> {
        Ok(sqlx::query_scalar("SELECT v.digest FROM revisions v JOIN registrations r USING(artifact) WHERE r.review=$1 ORDER BY v.rowid")
            .bind(review).fetch_all(self.pool()).await?)
    }

    pub(crate) async fn advance_transfer(&self, review: &str, id: &str) -> Result<()> {
        sqlx::query(
            "UPDATE local_review_transfers SET uploaded=uploaded+1 WHERE review=$1 AND id=$2",
        )
        .bind(review)
        .bind(id)
        .execute(self.pool())
        .await?;
        Ok(())
    }

    pub(crate) async fn finish_transfer(
        &self,
        review: &str,
        id: &str,
        receipt: Receipt,
    ) -> Result<()> {
        match receipt {
            Receipt::Pending => return Err(StoreError::Invalid),
            Receipt::Canceled => {
                let mut tx = self.access_tx().await?;
                let deleted = sqlx::query("DELETE FROM local_review_transfers WHERE review=$1 AND id=$2 AND hosted_review IS NULL")
                    .bind(review).bind(id).execute(&mut *tx).await?;
                if deleted.rows_affected() != 0 {
                    bump_version(&mut tx, review).await?;
                }
                tx.commit().await?;
            }
            Receipt::Committed { review: remote } => {
                let mut tx = self.access_tx().await?;
                sqlx::query("UPDATE local_review_transfers SET hosted_review=$1,published_revision=(SELECT revision FROM registrations WHERE review=$2) WHERE review=$2 AND id=$3 AND hosted_review IS NULL")
                    .bind(remote.to_string()).bind(review).bind(id).execute(&mut *tx).await?;
                sqlx::query("DELETE FROM local_transfer_manifest WHERE id=$1")
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
                tx.commit().await?;
            }
        }
        Ok(())
    }

    pub(crate) async fn record_published(&self, review: &str, doc: Document) -> Result<()> {
        let revision = format!("{:x}", Sha256::digest(doc.html.as_bytes()));
        let mut tx = self.access_tx().await?;
        // Keep a local copy of the acknowledged hosted bytes for inspection.
        // The registration's accepted revision and conversation remain frozen.
        let changed = sqlx::query("UPDATE local_review_transfers SET published_revision=$1 WHERE review=$2 AND hosted_review IS NOT NULL")
            .bind(&revision).bind(review).execute(&mut *tx).await?;
        if changed.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        sqlx::query("INSERT INTO revisions(artifact,digest,html,bridge_offset) SELECT artifact,$1,$2,$3 FROM registrations WHERE review=$4 ON CONFLICT(artifact,digest) DO NOTHING")
            .bind(revision).bind(doc.html.as_bytes()).bind(doc.bridge_offset as i64).bind(review).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn receive_transfer(
        &self,
        id: Uuid,
        p: Option<&Principal>,
        input: Incoming,
    ) -> Result<Receipt> {
        let id = id.to_string();
        let cancel = matches!(input.operation, Operation::Cancel);
        // Authorize before accepting or uploading any revision bytes.
        let (publisher, org) = {
            let mut tx = self.access_tx().await?;
            let scope = scope(&mut tx, p, input.organization.as_deref()).await?;
            if scope.0 != input.publisher {
                return Err(StoreError::Forbidden);
            }
            let receipt = incoming_scope(&mut tx, &id, &scope.0, &scope.1).await?;
            if matches!(receipt, Receipt::Pending) && !cancel {
                authorize_pending(&mut tx, p, &scope.1).await?;
            }
            tx.commit().await?;
            if !matches!(receipt, Receipt::Pending) {
                return Ok(receipt);
            }
            scope
        };
        let prepared = match &input.operation {
            Operation::Stage { html, digest } => {
                let doc = crate::portable::validate_html(
                    html.as_bytes().to_vec(),
                    PathBuf::from("transferred.html"),
                )
                .map_err(|_| StoreError::Invalid)?;
                if format!("{:x}", Sha256::digest(doc.html.as_bytes())) != *digest {
                    return Err(StoreError::Invalid);
                }
                Some(self.prepare_revision(doc, None, None).await?)
            }
            _ => None,
        };
        let mut tx = self.access_tx().await?;
        let (current_publisher, current_org) =
            scope(&mut tx, p, input.organization.as_deref()).await?;
        if (current_publisher, current_org) != (publisher.clone(), org.clone()) {
            return Err(StoreError::Forbidden);
        }
        let receipt = incoming_scope(&mut tx, &id, &publisher, &org).await?;
        if !matches!(receipt, Receipt::Pending) {
            return Ok(receipt);
        }
        if !cancel {
            authorize_pending(&mut tx, p, &org).await?;
        }
        let result = match input.operation {
            Operation::Stage { .. } => {
                let PreparedRevision {
                    doc,
                    digest,
                    inline,
                } = prepared.ok_or(StoreError::Invalid)?;
                let (html, size) = self
                    .artifacts()
                    .bind_payload(&mut tx, doc.html.as_bytes(), inline)
                    .await?;
                sqlx::query("INSERT INTO incoming_transfer_revisions(id,digest,html,bridge_offset,external_size) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id,digest) DO NOTHING")
                    .bind(&id).bind(digest).bind(html).bind(doc.bridge_offset as i64).bind(size)
                    .execute(&mut *tx).await?;
                Receipt::Pending
            }
            Operation::StageManifest {
                digest,
                position,
                chunk,
            } => {
                stage_manifest(&mut tx, &id, &digest, position, &chunk).await?;
                Receipt::Pending
            }
            Operation::Commit { digest, chunks } => {
                let manifest = read_manifest(&mut tx, &id, &digest, chunks).await?;
                let review = commit_manifest(&mut tx, &id, p, &org, manifest).await?;
                sqlx::query(
                    "UPDATE incoming_review_transfers SET state='committed',review=$1 WHERE id=$2",
                )
                .bind(review.to_string())
                .bind(&id)
                .execute(&mut *tx)
                .await?;
                Receipt::Committed { review }
            }
            Operation::Cancel => {
                sqlx::query("UPDATE incoming_review_transfers SET state='canceled' WHERE id=$1")
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
                Receipt::Canceled
            }
        };
        if !matches!(result, Receipt::Pending) {
            sqlx::query("DELETE FROM incoming_transfer_revisions WHERE id=$1")
                .bind(&id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM incoming_transfer_manifest WHERE id=$1")
                .bind(&id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(result)
    }
}

async fn manifest_in(tx: &mut AnyConnection, review: &str) -> Result<Manifest> {
    let snapshot = snapshot_in(tx, review).await?;
    let revisions: Vec<String> =
        sqlx::query_scalar("SELECT digest FROM revisions WHERE artifact=$1 ORDER BY rowid")
            .bind(&snapshot.artifact)
            .fetch_all(&mut *tx)
            .await?;
    let (created_at, updated_at) =
        sqlx::query_as("SELECT created_at,updated_at FROM registrations WHERE review=$1")
            .bind(review)
            .fetch_one(tx)
            .await?;
    let mut threads = snapshot.threads;
    for entry in &mut threads {
        clean_actor(&mut entry.thread.actor);
        clean_actor(&mut entry.thread.status_actor);
        for reply in &mut entry.replies {
            clean_actor(&mut reply.actor);
        }
    }
    Ok(Manifest {
        title: snapshot.title,
        revision: snapshot.revision,
        version: snapshot.version,
        created_at,
        updated_at,
        revisions,
        threads,
    })
}

async fn scope(
    tx: &mut AnyConnection,
    p: Option<&Principal>,
    organization: Option<&str>,
) -> Result<(String, String)> {
    if let Some(p) = p {
        // An automation credential can edit its own review but cannot import history.
        access::human(tx, p).await?;
        let org = organization.ok_or(StoreError::Invalid)?;
        canonical_attempt(org)?;
        Ok((p.user_id.clone(), org.to_owned()))
    } else if organization.is_none() {
        Ok(("trusted".into(), String::new()))
    } else {
        Err(StoreError::Invalid)
    }
}

// Once a publisher begins a transfer, they can retrieve its terminal
// receipt or cancel it even if their organization membership was removed.
async fn authorize_pending(tx: &mut AnyConnection, p: Option<&Principal>, org: &str) -> Result<()> {
    if let Some(p) = p {
        access::select_organization(tx, p, Some(org)).await?;
    }
    Ok(())
}

async fn stage_manifest(
    tx: &mut AnyConnection,
    id: &str,
    digest: &str,
    position: i64,
    chunk: &str,
) -> Result<()> {
    if position < 0
        || !valid_revision(digest)
        || chunk.is_empty()
        || chunk.len() > MANIFEST_CHUNK_SIZE
    {
        return Err(StoreError::Invalid);
    }
    sqlx::query("INSERT INTO incoming_transfer_manifest(id,position,digest,chunk) VALUES($1,$2,$3,$4) ON CONFLICT(id,position) DO NOTHING")
        .bind(id).bind(position).bind(digest).bind(chunk).execute(&mut *tx).await?;
    let (stored_digest, stored_chunk): (String, String) = sqlx::query_as(
        "SELECT digest,chunk FROM incoming_transfer_manifest WHERE id=$1 AND position=$2",
    )
    .bind(id)
    .bind(position)
    .fetch_one(tx)
    .await?;
    if stored_digest != digest || stored_chunk != chunk {
        return Err(StoreError::Conflict);
    }
    Ok(())
}

async fn read_manifest(
    tx: &mut AnyConnection,
    id: &str,
    digest: &str,
    chunks: i64,
) -> Result<Manifest> {
    let rows: Vec<(i64,String,String)> = sqlx::query_as("SELECT position,digest,chunk FROM incoming_transfer_manifest WHERE id=$1 ORDER BY position")
        .bind(id).fetch_all(tx).await?;
    if chunks < 1 || rows.len() as i64 != chunks {
        return Err(StoreError::Invalid);
    }
    let mut body = String::new();
    for (index, (position, stored_digest, chunk)) in rows.into_iter().enumerate() {
        if position != index as i64 || stored_digest != digest {
            return Err(StoreError::Invalid);
        }
        body.push_str(&chunk);
    }
    if format!("{:x}", Sha256::digest(body.as_bytes())) != digest {
        return Err(StoreError::Invalid);
    }
    serde_json::from_str(&body).map_err(|_| StoreError::Invalid)
}

async fn incoming_scope(
    tx: &mut AnyConnection,
    id: &str,
    publisher: &str,
    org: &str,
) -> Result<Receipt> {
    sqlx::query("INSERT INTO incoming_review_transfers(id,publisher,organization,state) VALUES($1,$2,$3,'pending') ON CONFLICT(id) DO NOTHING")
        .bind(id).bind(publisher).bind(org).execute(&mut *tx).await?;
    let (owner, target, state, review): (String, String, String, Option<String>) = sqlx::query_as(
        "SELECT publisher,organization,state,review FROM incoming_review_transfers WHERE id=$1",
    )
    .bind(id)
    .fetch_one(tx)
    .await?;
    if owner != publisher || target != org {
        return Err(StoreError::Forbidden);
    }
    match state.as_str() {
        "pending" => Ok(Receipt::Pending),
        "canceled" => Ok(Receipt::Canceled),
        "committed" => Ok(Receipt::Committed {
            review: Uuid::parse_str(review.as_deref().unwrap_or_default())
                .map_err(|_| StoreError::Invalid)?,
        }),
        _ => Err(StoreError::Invalid),
    }
}

fn clean_actor(actor: &mut Option<Actor>) {
    if let Some(actor) = actor {
        actor.invite_id = None;
        actor.principal_id = None;
    }
}

async fn commit_manifest(
    tx: &mut AnyConnection,
    transfer: &str,
    p: Option<&Principal>,
    org: &str,
    manifest: Manifest,
) -> Result<Uuid> {
    let staged: Vec<String> =
        sqlx::query_scalar("SELECT digest FROM incoming_transfer_revisions WHERE id=$1")
            .bind(transfer)
            .fetch_all(&mut *tx)
            .await?;
    let digests: std::collections::HashSet<_> =
        manifest.revisions.iter().map(String::as_str).collect();
    if digests.len() != staged.len()
        || digests.len() != manifest.revisions.len()
        || !staged
            .iter()
            .all(|digest| digests.contains(digest.as_str()))
        || !digests.contains(manifest.revision.as_str())
        || manifest.version < 1
        || manifest
            .title
            .as_ref()
            .is_some_and(|title| title.chars().any(char::is_control) || title.chars().count() > 160)
    {
        return Err(StoreError::Invalid);
    }
    let review = Uuid::new_v4();
    let artifact = Uuid::new_v4().to_string();
    let review_id = review.to_string();
    let title = manifest.title.as_deref().unwrap_or("Untitled artifact");
    sqlx::query("INSERT INTO registrations(artifact,review,path,revision,version,title,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(&artifact).bind(&review_id).bind(format!("published/{review}").into_bytes()).bind(&manifest.revision)
        .bind(manifest.version).bind(title).bind(manifest.created_at).bind(manifest.updated_at).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO revisions(artifact,digest,html,bridge_offset,external_size) SELECT $1,digest,html,bridge_offset,external_size FROM incoming_transfer_revisions WHERE id=$2")
        .bind(&artifact).bind(transfer).execute(&mut *tx).await?;
    for (index, digest) in manifest.revisions.iter().enumerate() {
        sqlx::query(
            "INSERT INTO transferred_revision_order(review,digest,position) VALUES($1,$2,$3)",
        )
        .bind(&review_id)
        .bind(digest)
        .bind(index as i64)
        .execute(&mut *tx)
        .await?;
    }
    for entry in manifest.threads {
        let mut thread = entry.thread;
        if !digests.contains(thread.original_revision.as_str())
            || !digests.contains(thread.current_revision.as_str())
            || !matches!(thread.lifecycle.as_str(), "open" | "resolved")
            || thread.status_version < 0
            || (!thread.deleted && !valid_body(&thread.body))
        {
            return Err(StoreError::Invalid);
        }
        thread.original_target.validate()?;
        thread.current_target.validate()?;
        let thread_id = canonical_attempt(&thread.thread)?;
        clean_actor(&mut thread.actor);
        clean_actor(&mut thread.status_actor);
        sqlx::query("INSERT INTO threads(review,thread,attempt,revision,target,body,lifecycle,created_at,updated_at,attachment_target,attachment_revision,actor,status_actor,status_version,deleted)
                     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)")
            .bind(&review_id).bind(&thread_id).bind(Uuid::new_v4().to_string()).bind(thread.original_revision)
            .bind(serde_json::to_string(&thread.original_target)?).bind(if thread.deleted { String::new() } else { thread.body })
            .bind(thread.lifecycle).bind(thread.created_at).bind(thread.updated_at)
            .bind(serde_json::to_string(&thread.current_target)?).bind(thread.current_revision)
            .bind(thread.actor.map(|actor| serde_json::to_string(&actor)).transpose()?)
            .bind(thread.status_actor.map(|actor| serde_json::to_string(&actor)).transpose()?)
            .bind(thread.status_version).bind(i64::from(thread.deleted)).execute(&mut *tx).await?;
        for mut reply in entry.replies {
            if !reply.deleted && !valid_body(&reply.body) {
                return Err(StoreError::Invalid);
            }
            clean_actor(&mut reply.actor);
            // Reply IDs are globally unique on the destination. Re-importing a
            // separately transferred review must still have independent identity.
            sqlx::query("INSERT INTO replies(review,thread,id,attempt,body,created_at,actor,deleted) VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
                .bind(&review_id).bind(&thread_id).bind(Uuid::new_v4().to_string()).bind(Uuid::new_v4().to_string())
                .bind(if reply.deleted { String::new() } else { reply.body }).bind(reply.created_at)
                .bind(reply.actor.map(|actor| serde_json::to_string(&actor)).transpose()?)
                .bind(i64::from(reply.deleted)).execute(&mut *tx).await?;
        }
    }
    if let Some(p) = p {
        sqlx::query("INSERT INTO artifact_access(review,org_id) VALUES($1,$2)")
            .bind(&review_id)
            .bind(org)
            .execute(&mut *tx)
            .await?;
        access::grant(
            tx,
            &review_id,
            &p.user_id,
            access::ArtifactRole::Editor,
            true,
        )
        .await?;
        access::audit(tx, p, &review_id, "transfer_review", transfer).await?;
    }
    Ok(review)
}

pub(crate) async fn append_revision(
    tx: &mut AnyConnection,
    review: &str,
    digest: &str,
) -> Result<()> {
    sqlx::query("INSERT INTO transferred_revision_order(review,digest,position)
        SELECT $1,$2,MAX(position)+1 FROM transferred_revision_order WHERE review=$1 HAVING COUNT(*)>0
        ON CONFLICT(review,digest) DO NOTHING")
        .bind(review).bind(digest).execute(tx).await?;
    Ok(())
}

pub(crate) async fn hosted_revision_ids(
    tx: &mut AnyConnection,
    review: &str,
) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar(
        "SELECT digest FROM transferred_revision_order WHERE review=$1 ORDER BY position",
    )
    .bind(review)
    .fetch_all(tx)
    .await?)
}
