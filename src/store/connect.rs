use super::{Result, Store, StoreError};
use crate::connect::Grant;
use sqlx::AnyConnection;
use uuid::Uuid;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS preview_connections (
    review TEXT PRIMARY KEY REFERENCES registrations(review),
    revision TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    origins TEXT NOT NULL
);";

pub(crate) async fn grant(
    conn: &mut AnyConnection,
    artifact: &str,
    revision: &str,
) -> Result<Option<Grant>> {
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT c.grant_id,c.origins FROM preview_connections c
         JOIN registrations r ON r.review=c.review AND r.revision=c.revision
         WHERE r.artifact=$1 AND c.revision=$2",
    )
    .bind(artifact)
    .bind(revision)
    .fetch_optional(conn)
    .await?;
    row.map(|(id, origins)| {
        let origins: Vec<String> = serde_json::from_str(&origins)?;
        // Validate retained data before using it as a CSP source.
        if origins.is_empty()
            || origins
                .iter()
                .any(|o| crate::connect::origin(o).as_ref().ok() != Some(o))
        {
            return Err(StoreError::Invalid);
        }
        Ok(Grant {
            id,
            origins,
            preview: None,
        })
    })
    .transpose()
}

pub(crate) async fn set(
    conn: &mut AnyConnection,
    review: &str,
    revision: &str,
    origins: &[String],
) -> Result<bool> {
    let (artifact, current): (String, String) =
        sqlx::query_as("SELECT artifact,revision FROM registrations WHERE review=$1")
            .bind(review)
            .fetch_one(&mut *conn)
            .await?;
    if current != revision {
        return Err(StoreError::Stale);
    }
    let existing = grant(conn, &artifact, revision).await?;
    if existing
        .as_ref()
        .map(|g| g.origins.as_slice())
        .unwrap_or_default()
        == origins
    {
        return Ok(false);
    }
    if origins.is_empty() {
        sqlx::query("DELETE FROM preview_connections WHERE review=$1")
            .bind(review)
            .execute(&mut *conn)
            .await?;
    } else {
        sqlx::query(
            "INSERT INTO preview_connections(review,revision,grant_id,origins)
            VALUES($1,$2,$3,$4) ON CONFLICT(review) DO UPDATE SET
            revision=excluded.revision,grant_id=excluded.grant_id,origins=excluded.origins",
        )
        .bind(review)
        .bind(revision)
        .bind(Uuid::new_v4().to_string())
        .bind(serde_json::to_string(origins)?)
        .execute(&mut *conn)
        .await?;
    }
    sqlx::query("UPDATE registrations SET version=version+1 WHERE review=$1")
        .bind(review)
        .execute(conn)
        .await?;
    Ok(true)
}

impl Store {
    pub(crate) async fn connection_grant(
        &self,
        artifact: &str,
        revision: &str,
    ) -> Result<Option<Grant>> {
        let mut conn = self.pool().acquire().await?;
        grant(&mut conn, artifact, revision).await
    }

    pub(crate) async fn set_connection_grant(
        &self,
        review: &str,
        revision: &str,
        origins: &[String],
    ) -> Result<bool> {
        let mut tx = self.access_tx().await?;
        let changed = set(&mut tx, review, revision, origins).await?;
        tx.commit().await?;
        Ok(changed)
    }
}
