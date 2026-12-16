use super::{Result, Store};
use serde::Serialize;
use sqlx::FromRow;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS invites (
    id TEXT PRIMARY KEY, review TEXT NOT NULL REFERENCES registrations(review),
    label TEXT NOT NULL, token_hash BLOB NOT NULL, pin_hash TEXT, session_hash BLOB,
    failed_pin_attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, revoked_at INTEGER, last_seen_at INTEGER
);
CREATE INDEX IF NOT EXISTS invites_by_review ON invites(review, created_at);";

#[derive(FromRow)]
pub struct Invite {
    pub id: String,
    pub label: String,
    pub token_hash: Vec<u8>,
    pub pin_hash: Option<String>,
    pub session_hash: Option<Vec<u8>>,
}

#[derive(FromRow, Serialize)]
pub struct InviteSummary {
    pub id: String,
    pub review: String,
    label: String,
    created_at: i64,
    expires_at: i64,
    revoked_at: Option<i64>,
    last_seen_at: Option<i64>,
    state: String,
}

impl Store {
    pub async fn add_invite(
        &self,
        id: &str,
        review: &str,
        label: &str,
        token_hash: &[u8],
        pin_hash: Option<&str>,
        ttl: i64,
    ) -> Result<()> {
        sqlx::query(
            "INSERT INTO invites (id,review,label,token_hash,pin_hash,created_at,expires_at)
            VALUES($1,$2,$3,$4,$5,unixepoch(),unixepoch()+$6)",
        )
        .bind(id)
        .bind(review)
        .bind(label)
        .bind(token_hash)
        .bind(pin_hash)
        .bind(ttl)
        .execute(&self.0)
        .await?;
        Ok(())
    }

    pub async fn invite(&self, review: &str, id: &str) -> Result<Option<Invite>> {
        Ok(sqlx::query_as(
            "SELECT id,label,token_hash,pin_hash,session_hash FROM invites
            WHERE review=$1 AND id=$2 AND revoked_at IS NULL AND expires_at>unixepoch()
            AND failed_pin_attempts<5",
        )
        .bind(review)
        .bind(id)
        .fetch_optional(&self.0)
        .await?)
    }

    pub async fn invite_seen(&self, id: &str) -> Result<()> {
        sqlx::query(
            "UPDATE invites SET last_seen_at=unixepoch()
            WHERE id=$1 AND (last_seen_at IS NULL OR last_seen_at<unixepoch()-30)",
        )
        .bind(id)
        .execute(&self.0)
        .await?;
        Ok(())
    }

    pub async fn pin_result(&self, id: &str, session_hash: Option<&[u8]>) -> Result<bool> {
        let result = sqlx::query("UPDATE invites
            SET failed_pin_attempts=failed_pin_attempts+CASE WHEN $1 IS NULL THEN 1 ELSE 0 END,
                session_hash=coalesce($1, session_hash)
            WHERE id=$2 AND revoked_at IS NULL AND expires_at>unixepoch() AND failed_pin_attempts<5")
            .bind(session_hash).bind(id).execute(&self.0).await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn list_invites(&self, review: Option<&str>) -> Result<Vec<InviteSummary>> {
        Ok(sqlx::query_as("SELECT id,review,label,created_at,expires_at,revoked_at,last_seen_at,
            CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=unixepoch() THEN 'expired'
            WHEN failed_pin_attempts>=5 THEN 'locked' ELSE 'active' END AS state FROM invites
            WHERE $1 IS NULL OR review=$1 ORDER BY created_at,id")
            .bind(review).fetch_all(&self.0).await?)
    }

    pub async fn revoke_invite(&self, id: &str) -> Result<bool> {
        let result = sqlx::query(
            "UPDATE invites SET revoked_at=coalesce(revoked_at,unixepoch()),
            session_hash=NULL WHERE id=$1",
        )
        .bind(id)
        .execute(&self.0)
        .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn share_version(&self, review: &str) -> Result<i64> {
        Ok(
            sqlx::query_scalar("SELECT version FROM registrations WHERE review=$1")
                .bind(review)
                .fetch_one(&self.0)
                .await?,
        )
    }

    pub async fn current_preview(&self, review: &str) -> Result<String> {
        let (artifact, revision): (String, String) =
            sqlx::query_as("SELECT artifact,revision FROM registrations WHERE review=$1")
                .bind(review)
                .fetch_one(&self.0)
                .await?;
        Ok(format!("/preview/{artifact}/{revision}"))
    }
}
