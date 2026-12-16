//! Private, local form submissions. Never include inputs in review snapshots or events.
use super::{Result, Store, StoreError, backend, valid_revision};
use serde::{Deserialize, Deserializer, Serialize, de};
use serde_json::Value;
use sqlx::{FromRow, Row};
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

const MAX_PENDING: i64 = 64;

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
    pub(crate) async fn enqueue_submission(&self, review: &str, input: Input) -> Result<String> {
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
        let attempt = input.attempt.to_string();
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

    pub(crate) async fn next_submission(&self, review: &str) -> Result<Option<String>> {
        Ok(sqlx::query_scalar(
            "SELECT (SELECT id FROM submissions WHERE review=registrations.review
               AND status='queued' ORDER BY sequence LIMIT 1)
             FROM registrations WHERE review=$1",
        )
        .bind(review)
        .fetch_one(&self.0)
        .await?)
    }

    pub(crate) async fn submissions(&self, review: &str, after: i64) -> Result<Vec<Summary>> {
        sqlx::query("SELECT review FROM registrations WHERE review=$1")
            .bind(review)
            .fetch_one(&self.0)
            .await?;
        Ok(sqlx::query_as(
            "SELECT review || '/' || id AS submission,sequence,status,created_at,updated_at
             FROM submissions WHERE review=$1 AND sequence>$2 ORDER BY sequence LIMIT 100",
        )
        .bind(review)
        .bind(after)
        .fetch_all(&self.0)
        .await?)
    }

    pub(crate) async fn submission(&self, review: &str, id: &str) -> Result<Detail> {
        let row = sqlx::query(
            "SELECT review || '/' || id AS submission,sequence,status,created_at,updated_at,input
             FROM submissions WHERE review=$1 AND id=$2",
        )
        .bind(review)
        .bind(id)
        .fetch_one(&self.0)
        .await?;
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
    ) -> Result<Summary> {
        let (from, to) = match action {
            Action::Start => ("queued", "working"),
            Action::Complete => ("working", "completed"),
            Action::Fail => ("working", "failed"),
        };
        let mut tx = backend::write(&self.0).await?;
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
