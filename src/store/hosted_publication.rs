use super::StoreError;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{AnyConnection, AnyPool};
use uuid::Uuid;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS hosted_publications (
    id TEXT PRIMARY KEY,
    review TEXT NOT NULL REFERENCES registrations(review),
    artifact TEXT NOT NULL,
    revision TEXT NOT NULL,
    title TEXT NOT NULL,
    withdrawn_at INTEGER,
    FOREIGN KEY (artifact, revision) REFERENCES revisions(artifact, digest)
);
CREATE UNIQUE INDEX IF NOT EXISTS hosted_active_publication
ON hosted_publications(review) WHERE withdrawn_at IS NULL;
CREATE TABLE IF NOT EXISTS hosted_public_tickets (
    digest TEXT PRIMARY KEY,
    publication TEXT NOT NULL REFERENCES hosted_publications(id),
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hosted_public_ticket_expiry
ON hosted_public_tickets(expires_at);
CREATE INDEX IF NOT EXISTS hosted_public_ticket_owner
ON hosted_public_tickets(publication);";

pub(crate) async fn install(pool: &AnyPool) -> Result<(), sqlx::Error> {
    let mut tx = super::backend::write(pool).await?;
    sqlx::raw_sql(SCHEMA).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM hosted_public_tickets")
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

#[derive(sqlx::FromRow)]
pub(crate) struct Publication {
    pub(crate) id: String,
    pub(crate) revision: String,
    title: String,
}

#[derive(Serialize)]
pub(crate) struct PublicLink {
    url: String,
    revision: String,
    title: String,
}

impl Publication {
    pub(crate) fn link(self, app_origin: &str) -> PublicLink {
        PublicLink {
            url: format!("{app_origin}/public/{}", self.id),
            revision: self.revision,
            title: self.title,
        }
    }
}

pub(crate) async fn current(
    conn: &mut AnyConnection,
    review: &str,
) -> Result<Option<Publication>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, revision, title FROM hosted_publications
         WHERE review = $1 AND withdrawn_at IS NULL",
    )
    .bind(review)
    .fetch_optional(conn)
    .await
}

// The caller authorizes Manage access and records an audit entry in this
// same write transaction.
pub(crate) struct Pinned {
    pub(crate) publication: Publication,
    pub(crate) created: bool,
    pub(crate) withdrawn: Option<String>,
}

pub(crate) async fn pin(
    conn: &mut AnyConnection,
    review: &str,
    revision: &str,
    approved_title: &str,
) -> Result<Option<Pinned>, sqlx::Error> {
    if let Some(existing) = current(conn, review).await?
        && existing.revision == revision
        && existing.title == approved_title
    {
        return Ok(Some(Pinned {
            publication: existing,
            created: false,
            withdrawn: None,
        }));
    }

    // The title describes the currently reviewed revision. Capture it before
    // an editor publishes another revision or changes the title.
    let record: Option<(String, String)> = sqlx::query_as(
        "SELECT artifact, COALESCE(title, 'Untitled artifact')
         FROM registrations WHERE review = $1 AND revision = $2
         AND COALESCE(title, 'Untitled artifact') = $3",
    )
    .bind(review)
    .bind(revision)
    .bind(approved_title)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((artifact, title)) = record else {
        return Ok(None);
    };

    let withdrawn = withdraw(conn, review).await?;
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO hosted_publications(id, review, artifact, revision, title)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(&id)
    .bind(review)
    .bind(artifact)
    .bind(revision)
    .bind(&title)
    .execute(conn)
    .await?;
    Ok(Some(Pinned {
        publication: Publication {
            id,
            revision: revision.to_owned(),
            title,
        },
        created: true,
        withdrawn,
    }))
}

pub(crate) async fn withdraw(
    conn: &mut AnyConnection,
    review: &str,
) -> Result<Option<String>, sqlx::Error> {
    let id: Option<String> = sqlx::query_scalar(
        "UPDATE hosted_publications SET withdrawn_at = unixepoch()
         WHERE review = $1 AND withdrawn_at IS NULL RETURNING id",
    )
    .bind(review)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(id) = &id {
        sqlx::query("DELETE FROM hosted_public_tickets WHERE publication = $1")
            .bind(id)
            .execute(conn)
            .await?;
    }
    Ok(id)
}

fn digest(ticket: &str) -> String {
    format!("{:x}", Sha256::digest(ticket))
}

pub(crate) async fn issue_ticket(
    pool: &AnyPool,
    publication: Uuid,
) -> Result<Option<(String, String)>, StoreError> {
    let mut tx = super::backend::write(pool).await?;
    let publication = publication.to_string();
    let title: Option<String> = sqlx::query_scalar(
        "SELECT title FROM hosted_publications WHERE id = $1 AND withdrawn_at IS NULL",
    )
    .bind(&publication)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(title) = title else {
        return Ok(None);
    };
    sqlx::query("DELETE FROM hosted_public_tickets WHERE expires_at <= unixepoch()")
        .execute(&mut *tx)
        .await?;
    let ticket = Uuid::new_v4().simple().to_string();
    let issued = sqlx::query(
        "INSERT INTO hosted_public_tickets(digest, publication, expires_at)
         SELECT $1, $2, unixepoch() + 30
         WHERE (SELECT count(*) FROM hosted_public_tickets) < 2048",
    )
    .bind(digest(&ticket))
    .bind(publication)
    .execute(&mut *tx)
    .await?;
    if issued.rows_affected() == 0 {
        return Err(StoreError::RateLimited);
    }
    tx.commit().await?;
    Ok(Some((title, ticket)))
}

pub(crate) async fn redeem_ticket(
    pool: &AnyPool,
    publication: Uuid,
    ticket: Uuid,
) -> Result<Option<(Vec<u8>, String, Option<i64>)>, sqlx::Error> {
    let mut tx = super::backend::write(pool).await?;
    let publication = publication.to_string();
    let consumed = sqlx::query(
        "DELETE FROM hosted_public_tickets
         WHERE digest = $1 AND publication = $2 AND expires_at > unixepoch()",
    )
    .bind(digest(&ticket.simple().to_string()))
    .bind(&publication)
    .execute(&mut *tx)
    .await?;
    if consumed.rows_affected() != 1 {
        return Ok(None);
    }
    let html = sqlx::query_as(
        "SELECT r.html,r.digest,r.external_size FROM hosted_publications p
         JOIN revisions r ON r.artifact = p.artifact AND r.digest = p.revision
         WHERE p.id = $1 AND p.withdrawn_at IS NULL",
    )
    .bind(publication)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(html)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pin_survives_new_revision_and_withdrawal_blocks_outstanding_ticket() {
        sqlx::any::install_default_drivers();
        let db = sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(
            "CREATE TABLE registrations(
                 artifact TEXT PRIMARY KEY, review TEXT UNIQUE, revision TEXT, title TEXT
             );
             CREATE TABLE revisions(
                 artifact TEXT, digest TEXT, html BLOB, external_size BIGINT, PRIMARY KEY (artifact, digest)
             );
             INSERT INTO registrations VALUES ('artifact', 'review', 'a', 'Approved title');
             INSERT INTO revisions(artifact,digest,html) VALUES ('artifact', 'a', X'41'), ('artifact', 'b', X'42'),
                                          ('artifact', 'c', X'43');",
        )
        .execute(&db)
        .await
        .unwrap();
        install(&db).await.unwrap();

        let mut tx = db.begin().await.unwrap();
        assert!(
            pin(&mut tx, "review", "a", "Stale title")
                .await
                .unwrap()
                .is_none()
        );
        let pinned = pin(&mut tx, "review", "a", "Approved title")
            .await
            .unwrap()
            .unwrap();
        let public = pinned.publication;
        assert!(pinned.created);
        let same = pin(&mut tx, "review", "a", "Approved title")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(same.publication.id, public.id);
        assert!(!same.created);
        tx.commit().await.unwrap();

        for (revision, title) in [("b", "Reviewed title"), ("c", "Internal title")] {
            sqlx::query("UPDATE registrations SET revision = $1, title = $2")
                .bind(revision)
                .bind(title)
                .execute(&db)
                .await
                .unwrap();
        }
        let mut tx = db.begin().await.unwrap();
        assert!(
            pin(&mut tx, "review", "b", "Reviewed title")
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            current(&mut tx, "review").await.unwrap().unwrap().id,
            public.id
        );
        tx.commit().await.unwrap();
        let id = Uuid::parse_str(&public.id).unwrap();
        let (title, ticket) = issue_ticket(&db, id).await.unwrap().unwrap();
        assert_eq!(title, "Approved title");
        let ticket = Uuid::parse_str(&ticket).unwrap();
        let (first, second) = tokio::join!(
            redeem_ticket(&db, id, ticket),
            redeem_ticket(&db, id, ticket)
        );
        let results = [first.unwrap(), second.unwrap()];
        assert!(results.contains(&Some((b"A".to_vec(), "a".into(), None))));
        assert!(results.contains(&None));

        let (_, pending) = issue_ticket(&db, id).await.unwrap().unwrap();
        let pending = Uuid::parse_str(&pending).unwrap();
        let mut tx = db.begin().await.unwrap();
        assert_eq!(withdraw(&mut tx, "review").await.unwrap(), Some(public.id));
        tx.commit().await.unwrap();
        assert!(issue_ticket(&db, id).await.unwrap().is_none());
        assert!(redeem_ticket(&db, id, pending).await.unwrap().is_none());
    }
}
