//! Form queue and review-scoped permissions. Keep inputs out of snapshots and events.
use super::{
    Result, Store, StoreError, backend,
    hosted_access::{self, Tx},
    hosted_auth::{CredentialKind, Principal, random_token, valid_token},
    valid_revision,
};
use serde::{Deserialize, Deserializer, Serialize, de};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{AnyConnection, FromRow, Row};
use std::{collections::BTreeMap, fmt};
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS submissions (
    sequence INTEGER PRIMARY KEY,
    review TEXT NOT NULL REFERENCES registrations(review),
    id TEXT NOT NULL UNIQUE,
    attempt TEXT NOT NULL,
    input TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','working','completed','failed')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE(review,attempt)
);
CREATE INDEX IF NOT EXISTS submissions_by_status ON submissions(review,status,sequence);
CREATE INDEX IF NOT EXISTS submissions_by_review ON submissions(review,sequence);";

pub(super) const GRANTS_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS submission_instance (
    id BIGINT PRIMARY KEY CHECK(id = 1),
    identity TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS submission_grants (
    id TEXT PRIMARY KEY,
    review TEXT NOT NULL REFERENCES registrations(review),
    access TEXT NOT NULL CHECK(access IN ('submit','process')),
    kind TEXT NOT NULL CHECK(kind IN ('account','peer','private')),
    subject TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS submission_grants_by_subject
ON submission_grants(review,kind,access,subject);";

pub(super) async fn init_grants(tx: &mut Tx) -> std::result::Result<(), sqlx::Error> {
    sqlx::raw_sql(GRANTS_SCHEMA).execute(&mut **tx).await?;
    sqlx::query(
        "INSERT INTO submission_instance(id,identity) VALUES(1,$1) ON CONFLICT(id) DO NOTHING",
    )
    .bind(Uuid::new_v4().to_string())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

const MAX_PENDING: i64 = 64;
pub(crate) const DEFAULT_TTL_DAYS: i64 = 7;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Access {
    Submit,
    Process,
}

impl Access {
    fn name(self) -> &'static str {
        match self {
            Self::Submit => "submit",
            Self::Process => "process",
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum GrantKind {
    Account,
    Peer,
    Private,
}

impl GrantKind {
    fn name(self) -> &'static str {
        match self {
            Self::Account => "account",
            Self::Peer => "peer",
            Self::Private => "private",
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Caller<'a> {
    Owner,
    Account(&'a Principal),
    Token(GrantKind, &'a str),
}

struct Permission {
    producer: String,
    scope: String,
}

#[derive(Serialize)]
pub(crate) struct Grant {
    pub(crate) grant_id: String,
    pub(crate) expires_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) token: Option<String>,
}

pub(crate) fn token_digest(token: &str) -> String {
    format!("{:x}", Sha256::digest(format!("scena-submission/{token}")))
}

async fn permission(
    conn: &mut AnyConnection,
    review: &str,
    access: Access,
    caller: Caller<'_>,
) -> Result<Permission> {
    let (producer, credential, grant) = match caller {
        Caller::Owner => (String::new(), String::new(), String::new()),
        Caller::Account(principal) => {
            let required = match access {
                Access::Submit => CredentialKind::Browser,
                Access::Process => CredentialKind::Cli,
            };
            if principal.kind != required {
                return Err(StoreError::Forbidden);
            }
            hosted_access::authorize(conn, principal, review, hosted_access::Action::View).await?;
            let direct_access = sqlx::query_scalar::<_, super::backend::Flag>(
                "SELECT EXISTS(SELECT 1 FROM artifact_account_grants WHERE review=$1 AND user_id=$2)")
                .bind(review).bind(&principal.user_id).fetch_one(&mut *conn).await?.0;
            if !direct_access {
                return Err(StoreError::Forbidden);
            }
            let grant =
                live_grant(conn, review, GrantKind::Account, access, &principal.user_id).await?;
            (
                format!("account/{}", principal.user_id),
                principal.credential_id.clone(),
                grant,
            )
        }
        Caller::Token(kind, token) => {
            if !valid_token(token) {
                return Err(StoreError::Unauthorized);
            }
            let grant = live_grant(conn, review, kind, access, &token_digest(token)).await?;
            (format!("{}/{grant}", kind.name()), String::new(), grant)
        }
    };
    let instance: String =
        sqlx::query_scalar("SELECT identity FROM submission_instance WHERE id=1")
            .fetch_one(conn)
            .await
            .map_err(StoreError::Storage)?;
    let scope = token_digest(&format!(
        "{instance}/{review}/{producer}/{credential}/{grant}"
    ));
    Ok(Permission { producer, scope })
}

async fn live_grant(
    conn: &mut AnyConnection,
    review: &str,
    kind: GrantKind,
    access: Access,
    subject: &str,
) -> Result<String> {
    sqlx::query_scalar(
        "SELECT id FROM submission_grants WHERE review=$1 AND kind=$2 AND access=$3 AND subject=$4
         AND revoked_at IS NULL AND expires_at>unixepoch()",
    )
    .bind(review)
    .bind(kind.name())
    .bind(access.name())
    .bind(subject)
    .fetch_optional(conn)
    .await?
    .ok_or(StoreError::Forbidden)
}

async fn insert_grant(
    tx: &mut Tx,
    review: &str,
    kind: GrantKind,
    access: Access,
    account: Option<&str>,
    ttl_days: i64,
) -> Result<Grant> {
    if !(1..=30).contains(&ttl_days) {
        return Err(StoreError::Invalid);
    }
    let token = if account.is_none() {
        Some(random_token().map_err(|_| StoreError::Artifact)?)
    } else {
        None
    };
    let subject = token.as_deref().map(token_digest);
    let subject = account.or(subject.as_deref()).ok_or(StoreError::Invalid)?;
    if account.is_some() {
        sqlx::query(
            "UPDATE submission_grants SET revoked_at=unixepoch()
             WHERE review=$1 AND kind=$2 AND access=$3 AND subject=$4 AND revoked_at IS NULL",
        )
        .bind(review)
        .bind(kind.name())
        .bind(access.name())
        .bind(subject)
        .execute(&mut **tx)
        .await?;
    }
    let grant_id = Uuid::new_v4().to_string();
    let expires_at = sqlx::query_scalar(
        "INSERT INTO submission_grants(id,review,kind,access,subject,expires_at)
         VALUES($1,$2,$3,$4,$5,unixepoch()+$6) RETURNING expires_at",
    )
    .bind(&grant_id)
    .bind(review)
    .bind(kind.name())
    .bind(access.name())
    .bind(subject)
    .bind(ttl_days * 86_400)
    .fetch_one(&mut **tx)
    .await?;
    Ok(Grant {
        grant_id,
        expires_at,
        token,
    })
}

async fn revoke_grant(tx: &mut Tx, review: &str, grant_id: &str, kind: GrantKind) -> Result<()> {
    let result = sqlx::query(
        "UPDATE submission_grants SET revoked_at=coalesce(revoked_at,unixepoch())
         WHERE review=$1 AND id=$2 AND kind=$3",
    )
    .bind(review)
    .bind(grant_id)
    .bind(kind.name())
    .execute(&mut **tx)
    .await?;
    if result.rows_affected() == 0 {
        return Err(StoreError::NotFound);
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Input {
    schema_version: u8,
    attempt: Uuid,
    revision: String,
    form_id: String,
    #[serde(deserialize_with = "fields")]
    values: BTreeMap<String, Value>,
}

fn identifier(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn scalar(value: &Value) -> bool {
    match value {
        Value::String(text) => text.len() <= 8192 && !text.contains('\0'),
        Value::Bool(_) => true,
        Value::Number(number) => number
            .as_f64()
            .is_some_and(|n| n.abs() <= 9_007_199_254_740_991.0),
        _ => false,
    }
}

// Reject duplicate field names before a map can silently overwrite one.
// Sorted keys provide a stable representation for retry comparisons.
fn fields<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<BTreeMap<String, Value>, D::Error> {
    struct Fields;
    impl<'de> de::Visitor<'de> for Fields {
        type Value = BTreeMap<String, Value>;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("a map of 1 to 64 distinct form fields")
        }
        fn visit_map<A: de::MapAccess<'de>>(
            self,
            mut map: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            let mut fields = BTreeMap::new();
            while let Some((key, value)) = map.next_entry::<String, Value>()? {
                let valid = match &value {
                    Value::Array(items) => items.len() <= 64 && items.iter().all(scalar),
                    value => scalar(value),
                };
                if fields.len() == 64
                    || !identifier(&key)
                    || !valid
                    || fields.insert(key, value).is_some()
                {
                    return Err(de::Error::custom("invalid or duplicate field"));
                }
            }
            if fields.is_empty() {
                return Err(de::Error::custom("missing fields"));
            }
            Ok(fields)
        }
    }
    deserializer.deserialize_map(Fields)
}

#[derive(Serialize, FromRow)]
pub(crate) struct Summary {
    submission: String,
    sequence: i64,
    status: String,
    created_at: String,
    updated_at: String,
}

#[derive(Serialize)]
pub(crate) struct Detail {
    #[serde(flatten)]
    summary: Summary,
    input: Input,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Action {
    Start,
    Complete,
    Fail,
}

impl Store {
    pub(crate) async fn revoke_peer_submission_links(&self) -> Result<()> {
        // The owner holds its exclusive startup lock. No previous private
        // listener can move its grants to a newly chosen network or port.
        sqlx::query(
            "UPDATE submission_grants SET revoked_at=unixepoch()
             WHERE kind='peer' AND revoked_at IS NULL",
        )
        .execute(&self.0)
        .await?;
        Ok(())
    }

    pub(crate) async fn issue_submission_token(
        &self,
        review: &str,
        kind: GrantKind,
        access: Access,
        ttl_days: i64,
    ) -> Result<Grant> {
        let mut tx = backend::write(&self.0).await?;
        Self::require_review(&mut tx, review).await?;
        let grant = insert_grant(&mut tx, review, kind, access, None, ttl_days).await?;
        tx.commit().await?;
        Ok(grant)
    }

    pub(crate) async fn revoke_submission_token(
        &self,
        review: &str,
        grant_id: &str,
        kind: GrantKind,
    ) -> Result<()> {
        let mut tx = backend::write(&self.0).await?;
        revoke_grant(&mut tx, review, grant_id, kind).await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn grant_account_submission(
        &self,
        manager: &Principal,
        review: &str,
        user: &str,
        access: Access,
        ttl_days: i64,
    ) -> Result<Grant> {
        let mut tx = backend::write(&self.0).await?;
        hosted_access::authorize(&mut tx, manager, review, hosted_access::Action::Manage).await?;
        sqlx::query(
            "SELECT user_id FROM artifact_account_grants WHERE review=$1 AND user_id=$2 LIMIT 1",
        )
        .bind(review)
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
        let grant = insert_grant(
            &mut tx,
            review,
            GrantKind::Account,
            access,
            Some(user),
            ttl_days,
        )
        .await?;
        hosted_access::audit(
            &mut tx,
            manager,
            review,
            "submission_grant",
            &grant.grant_id,
        )
        .await?;
        tx.commit().await?;
        Ok(grant)
    }

    pub(crate) async fn revoke_account_submission(
        &self,
        manager: &Principal,
        review: &str,
        grant_id: &str,
    ) -> Result<()> {
        let mut tx = backend::write(&self.0).await?;
        hosted_access::authorize(&mut tx, manager, review, hosted_access::Action::Manage).await?;
        revoke_grant(&mut tx, review, grant_id, GrantKind::Account).await?;
        hosted_access::audit(&mut tx, manager, review, "submission_revoke", grant_id).await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn submission_scope(
        conn: &mut AnyConnection,
        review: &str,
        caller: Caller<'_>,
    ) -> Result<String> {
        Ok(permission(conn, review, Access::Submit, caller)
            .await?
            .scope)
    }

    pub(crate) async fn enqueue_submission(
        &self,
        review: &str,
        input: Input,
        caller: Caller<'_>,
        scope: Option<&str>,
    ) -> Result<String> {
        if input.schema_version != 1
            || !valid_revision(&input.revision)
            || !identifier(&input.form_id)
        {
            return Err(StoreError::Invalid);
        }
        // Compact numbers such as 1e15 can expand when serialized. The HTTP
        // limit applies to the original body, before this normalization.
        let encoded = serde_json::to_string(&input)?;
        let mut tx = backend::write(&self.0).await?;
        let permission = permission(&mut tx, review, Access::Submit, caller).await?;
        if scope.is_some_and(|value| value != permission.scope)
            || scope.is_none() && !matches!(caller, Caller::Owner)
        {
            return Err(StoreError::Forbidden);
        }
        let attempt = match caller {
            Caller::Owner => input.attempt.to_string(), // Preserve old owner retries.
            _ => format!("{}/{}", permission.producer, input.attempt),
        };
        // A lost response may be retried after the file changed or the queue filled.
        if let Some((id, previous)) = sqlx::query_as::<_, (String, String)>(
            "SELECT id,input FROM submissions WHERE review=$1 AND attempt=$2",
        )
        .bind(review)
        .bind(&attempt)
        .fetch_optional(&mut *tx)
        .await?
        {
            if previous != encoded {
                return Err(StoreError::Conflict);
            }
            tx.commit().await?;
            return Ok(id);
        }
        let frozen = sqlx::query_scalar::<_, super::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM local_review_transfers WHERE review=$1)",
        )
        .bind(review)
        .fetch_one(&mut *tx)
        .await?
        .0;
        if frozen {
            return Err(StoreError::Forbidden);
        }
        let (revision, source_status): (String, String) =
            sqlx::query_as("SELECT revision,source_status FROM registrations WHERE review=$1")
                .bind(review)
                .fetch_one(&mut *tx)
                .await?;
        if revision != input.revision || source_status != "available" {
            return Err(StoreError::Stale);
        }
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM submissions WHERE review=$1 AND status IN ('queued','working')",
        )
        .bind(review)
        .fetch_one(&mut *tx)
        .await?;
        if count >= MAX_PENDING {
            return Err(StoreError::RateLimited);
        }
        let id = Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO submissions(review,id,attempt,input) VALUES($1,$2,$3,$4)")
            .bind(review)
            .bind(&id)
            .bind(attempt)
            .bind(encoded)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(id)
    }

    async fn require_review(conn: &mut AnyConnection, review: &str) -> Result<()> {
        sqlx::query("SELECT review FROM registrations WHERE review=$1")
            .bind(review)
            .fetch_one(conn)
            .await?;
        Ok(())
    }

    async fn processing(&self, review: &str, caller: Caller<'_>) -> Result<Tx> {
        // Keep authorization and reads in one transaction, including watch polls.
        let mut tx = backend::write(&self.0).await?;
        if !matches!(caller, Caller::Owner) {
            permission(&mut tx, review, Access::Process, caller).await?;
        }
        Self::require_review(&mut tx, review).await?;
        Ok(tx)
    }

    pub(crate) async fn next_submission(
        &self,
        review: &str,
        caller: Caller<'_>,
    ) -> Result<Option<String>> {
        let mut tx = self.processing(review, caller).await?;
        let item = sqlx::query_scalar(
            "SELECT id FROM submissions WHERE review=$1 AND status='queued' ORDER BY sequence LIMIT 1",
        )
        .bind(review)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(item)
    }

    pub(crate) async fn submissions(
        &self,
        review: &str,
        after: i64,
        caller: Caller<'_>,
    ) -> Result<Vec<Summary>> {
        let mut tx = self.processing(review, caller).await?;
        let page = sqlx::query_as(
            "SELECT review || '/' || id AS submission,sequence,status,created_at,updated_at
             FROM submissions WHERE review=$1 AND sequence>$2 ORDER BY sequence LIMIT 100",
        )
        .bind(review)
        .bind(after)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(page)
    }

    pub(crate) async fn submission(
        &self,
        review: &str,
        id: &str,
        caller: Caller<'_>,
    ) -> Result<Detail> {
        let mut tx = self.processing(review, caller).await?;
        let row = sqlx::query(
            "SELECT review || '/' || id AS submission,sequence,status,created_at,updated_at,input
             FROM submissions WHERE review=$1 AND id=$2",
        )
        .bind(review)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Detail {
            summary: Summary::from_row(&row)?,
            input: serde_json::from_str(row.try_get("input")?)?,
        })
    }

    pub(crate) async fn advance_submission(
        &self,
        review: &str,
        id: &str,
        action: Action,
        caller: Caller<'_>,
    ) -> Result<Summary> {
        let (from, to) = match action {
            Action::Start => ("queued", "working"),
            Action::Complete => ("working", "completed"),
            Action::Fail => ("working", "failed"),
        };
        let mut tx = self.processing(review, caller).await?;
        let mut summary: Summary = sqlx::query_as(
            "SELECT review || '/' || id AS submission,sequence,status,created_at,updated_at
             FROM submissions WHERE review=$1 AND id=$2",
        )
        .bind(review)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if summary.status == from {
            summary.updated_at = sqlx::query_scalar(
                "UPDATE submissions SET status=$1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                 WHERE review=$2 AND id=$3 RETURNING updated_at",
            )
            .bind(to)
            .bind(review)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            summary.status = to.into();
        } else if matches!(action, Action::Start) || summary.status != to {
            // A second start must never grant another consumer the same item.
            return Err(StoreError::Conflict);
        }
        tx.commit().await?;
        Ok(summary)
    }
}
