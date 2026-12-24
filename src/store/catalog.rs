//! Creation receipts share the resource's serialized write transaction.
//! They survive deletion so a delayed retry cannot recreate a deleted resource.
use super::{hosted_access as access, hosted_auth::Principal, *};

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS catalog_attempts (
    operation TEXT NOT NULL, actor TEXT NOT NULL, attempt TEXT NOT NULL,
    fingerprint TEXT NOT NULL, resource TEXT NOT NULL,
    PRIMARY KEY (operation, actor, attempt)
);";

pub(super) struct Receipt<'a> {
    operation: &'static str,
    actor: &'a str,
    attempt: String,
    fingerprint: String,
}

impl<'a> Receipt<'a> {
    pub(super) fn new(
        operation: &'static str,
        principal: Option<&'a Principal>,
        attempt: Uuid,
        payload: impl Serialize,
    ) -> Result<Self> {
        // Local and trusted stores each have one authority per database.
        Ok(Self {
            operation,
            actor: principal.map_or("", |p| p.user_id.as_str()),
            attempt: attempt.to_string(),
            fingerprint: format!("{:x}", Sha256::digest(serde_json::to_vec(&payload)?)),
        })
    }

    pub(super) async fn lookup(&self, conn: &mut AnyConnection) -> Result<Option<String>> {
        let row: Option<(String, String)> = sqlx::query_as(
            "SELECT fingerprint,resource FROM catalog_attempts
             WHERE operation=$1 AND actor=$2 AND attempt=$3",
        )
        .bind(self.operation)
        .bind(self.actor)
        .bind(&self.attempt)
        .fetch_optional(conn)
        .await?;
        match row {
            Some((hash, id)) if hash == self.fingerprint => Ok(Some(id)),
            Some(_) => Err(StoreError::Conflict),
            None => Ok(None),
        }
    }

    async fn review(
        &self,
        conn: &mut AnyConnection,
        principal: Option<&Principal>,
    ) -> Result<Option<Published>> {
        let Some(review_id) = self.lookup(conn).await? else {
            return Ok(None);
        };
        if let Some(p) = principal {
            access::human(conn, p).await?;
            access::authorize(conn, p, &review_id, access::Action::View).await?;
        }
        // A later edit or connection revocation must survive the replay.
        let (artifact, revision, version, title): (String, String, i64, String) = sqlx::query_as(
            "SELECT artifact,revision,version,title FROM registrations WHERE review=$1",
        )
        .bind(&review_id)
        .fetch_one(&mut *conn)
        .await?;
        let connect_allowed = connect::grant(conn, &artifact, &revision)
            .await?
            .map(|grant| grant.origins)
            .unwrap_or_default();
        Ok(Some(Published {
            review_id,
            revision,
            version,
            title,
            changed: false,
            connect_allowed,
        }))
    }

    pub(super) async fn save(self, conn: &mut AnyConnection, id: &str) -> Result<()> {
        sqlx::query(
            "INSERT INTO catalog_attempts(operation,actor,attempt,fingerprint,resource)
             VALUES($1,$2,$3,$4,$5)",
        )
        .bind(self.operation)
        .bind(self.actor)
        .bind(self.attempt)
        .bind(self.fingerprint)
        .bind(id)
        .execute(conn)
        .await?;
        Ok(())
    }
}

#[derive(Serialize)]
pub(crate) struct Published {
    pub review_id: String,
    pub revision: String,
    pub version: i64,
    pub title: String,
    #[serde(skip)]
    pub changed: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub connect_allowed: Vec<String>,
}

impl Store {
    pub(crate) async fn publish_with_connect(
        &self,
        doc: Document,
        review: Option<&str>,
        title: Option<&str>,
        allowed: Vec<String>,
        attempt: Option<Uuid>,
        account: Option<(&Principal, Option<&str>)>,
    ) -> Result<Published> {
        if attempt.is_some() && review.is_some() {
            return Err(StoreError::Invalid);
        }
        let digest = Self::revision_digest(&doc, title)?;
        let principal = account.map(|(p, _)| p);
        let org = account.and_then(|(_, org)| org);
        let receipt = attempt
            .map(|id| Receipt::new("review", principal, id, (&digest, title, &allowed, org)))
            .transpose()?;
        // A committed import needs no byte store access. Release the connection
        // before uploading and repeat the lookup under the final write lock.
        if self.artifacts().is_external() && (receipt.is_some() || account.is_some()) {
            let mut tx = self.pool().begin().await?;
            if let Some(receipt) = &receipt
                && let Some(result) = receipt.review(&mut tx, principal).await?
            {
                tx.commit().await?;
                return Ok(result);
            }
            if let Some(p) = principal {
                access::authorize_publish(&mut tx, p, review, org).await?;
            }
            tx.commit().await?;
        }
        let doc = self.prepare_hashed_revision(doc, review, digest).await?;
        let mut tx = self.access_tx().await?;
        if let Some(receipt) = &receipt
            && let Some(result) = receipt.review(&mut tx, principal).await?
        {
            tx.commit().await?;
            return Ok(result);
        }
        let (review_id, revision, mut version, title, mut changed) = match account {
            Some((p, org)) => access::publish(self, &mut tx, p, doc, review, title, org).await?,
            None => self.publish_in(&mut tx, doc, review, title).await?,
        };
        if connect::set(&mut tx, &review_id, &revision, &allowed).await? {
            if let Some((p, _)) = account {
                access::audit(
                    &mut tx,
                    p,
                    &review_id,
                    "connect_approval",
                    &json!({"revision":revision, "origins":allowed}).to_string(),
                )
                .await?;
            }
            version += 1;
            changed = true;
        }
        if let Some(receipt) = receipt {
            receipt.save(&mut tx, &review_id).await?;
        }
        tx.commit().await?;
        Ok(Published {
            review_id,
            revision,
            version,
            title,
            changed,
            connect_allowed: allowed,
        })
    }
}
