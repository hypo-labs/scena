pub(crate) mod admission;
pub(crate) mod artifacts;
pub(crate) mod backend;
pub(crate) mod boards;
pub(crate) mod connect;
pub(crate) mod hosted_access;
pub(crate) mod hosted_auth;
pub(crate) mod hosted_publication;
pub mod invites;
pub(crate) mod notification_preferences;
mod payload;
pub(crate) mod submissions;
use payload::PreparedRevision;
pub(crate) mod thread_deletion;
pub(crate) mod transfer;

use crate::portable::Document;
use anyhow::ensure;
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{AnyConnection, AnyPool, Row, any::AnyRow, sqlite::SqliteConnectOptions};
use std::{
    collections::HashMap,
    ffi::OsString,
    fmt,
    fs::{DirBuilder, OpenOptions},
    os::unix::{
        ffi::{OsStrExt, OsStringExt},
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub struct Store(AnyPool, pub(crate) artifacts::ArtifactStore);

#[derive(Debug)]
pub enum StoreError {
    NotFound,
    Forbidden,
    Unauthorized,
    RateLimited,
    Stale,
    LifecycleChanged,
    ThreadChanged,
    PendingAgentRequest(String),
    Conflict,
    SharePermission,
    OrganizationRequired,
    Invalid,
    Artifact,
    Storage(sqlx::Error),
    Data(serde_json::Error),
}
impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Forbidden => f.write_str("permission denied"),
            Self::Unauthorized => f.write_str("sign in required"),
            Self::RateLimited => f.write_str("try again shortly"),
            Self::NotFound => f.write_str("review or thread not found"),
            Self::Stale => f.write_str("revision changed; select a target again"),
            Self::LifecycleChanged => f.write_str("thread status changed"),
            Self::ThreadChanged => f.write_str("thread message count changed"),
            Self::PendingAgentRequest(reference) => {
                write!(f, "handle and acknowledge local agent request {reference} before transfer")
            }
            Self::SharePermission => {
                f.write_str("manage access to each included artifact before sharing this canvas")
            }
            Self::Conflict => f.write_str("attempt already accepted with different content"),
            Self::OrganizationRequired => f.write_str(
                "Multiple organization memberships. Specify --organization with an ID from `scena org list`.",
            ),
            Self::Invalid => f.write_str("invalid thread content"),
            Self::Artifact => f.write_str("artifact storage unavailable or invalid"),
            Self::Storage(err) => write!(f, "database error: {err}"),
            Self::Data(err) => write!(f, "invalid stored evidence: {err}"),
        }
    }
}
impl std::error::Error for StoreError {}
impl From<sqlx::Error> for StoreError {
    fn from(err: sqlx::Error) -> Self {
        match err {
            sqlx::Error::RowNotFound => Self::NotFound,
            sqlx::Error::Database(ref db) if db.message() == "review transfer is read-only" => {
                Self::Forbidden
            }
            err => Self::Storage(err),
        }
    }
}
impl From<serde_json::Error> for StoreError {
    fn from(err: serde_json::Error) -> Self {
        Self::Data(err)
    }
}
impl IntoResponse for StoreError {
    fn into_response(self) -> Response {
        let code = match self {
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::Forbidden => StatusCode::FORBIDDEN,
            Self::Unauthorized => StatusCode::UNAUTHORIZED,
            Self::RateLimited => {
                return (
                    StatusCode::TOO_MANY_REQUESTS,
                    [("retry-after", "1")],
                    self.to_string(),
                )
                    .into_response();
            }
            Self::Stale
            | Self::LifecycleChanged
            | Self::ThreadChanged
            | Self::PendingAgentRequest(_) => StatusCode::CONFLICT,
            Self::Conflict | Self::SharePermission => StatusCode::UNPROCESSABLE_ENTITY,
            Self::Invalid | Self::OrganizationRequired => StatusCode::BAD_REQUEST,
            Self::Artifact | Self::Storage(_) | Self::Data(_) => {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
        };
        (code, self.to_string()).into_response()
    }
}

type Result<T> = std::result::Result<T, StoreError>;

#[derive(Serialize, Deserialize, Clone)]
pub struct Review {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<HistoricalRevision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latest_published_revision: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub transfer_read_only: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub transfer_available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub artifact: String,
    pub review: String,
    pub revision: String,
    pub version: i64,
    pub source_status: String,
    pub preview: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_write: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connect: Option<crate::connect::Grant>,
    pub threads: Vec<SnapshotThread>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct CatalogOrganization {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct HistoricalRevision {
    pub revision: String,
    pub preview: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ReviewSummary {
    pub review: String,
    pub title: String,
    pub revision: String,
    pub version: i64,
    pub open_threads: i64,
    pub total_threads: i64,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub latest_message: Option<String>,
    #[serde(default)]
    pub can_delete: bool,
    #[serde(default)]
    pub created_by_me: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization: Option<CatalogOrganization>,
}

// TEXT affinity lets SQLite index the grouped placements for the join to registrations.
macro_rules! review_summary_query {
    ($($organization_columns:literal, $board_filter:literal, $access_filter:literal)?) => {
        concat!(
            "SELECT r.review, COALESCE(r.title, 'Untitled artifact') AS title, r.revision, r.version,
                    COALESCE(r.created_at, '') AS created_at, COALESCE(r.updated_at, '') AS updated_at,
                    (SELECT COUNT(*) FROM threads t WHERE t.review = r.review) AS total_threads,
                    (SELECT COUNT(*) FROM threads t WHERE t.review = r.review AND t.lifecycle = 'open') AS open_threads,
                    (SELECT body FROM (
                         SELECT body, created_at, 0 AS is_reply, rowid AS message_order FROM threads WHERE review = r.review AND deleted=0
                         UNION ALL
                         SELECT body, created_at, 1 AS is_reply, sequence AS message_order FROM replies WHERE review = r.review AND deleted=0
                     ) AS messages ORDER BY created_at DESC, is_reply DESC, message_order DESC LIMIT 1) AS latest_message, placements.canvas_id",
            $($organization_columns,)?
            " FROM registrations r
              LEFT JOIN (
                  SELECT CAST(json_extract(object,'$.review') AS TEXT) AS placed_review, MIN(board_id) AS canvas_id
                  FROM board_objects WHERE json_extract(object,'$.kind')='artifact' ",
            $($board_filter,)?
            "     GROUP BY placed_review HAVING COUNT(DISTINCT board_id)=1
              ) placements ON placements.placed_review=r.review ",
            $($access_filter,)?
            " ORDER BY COALESCE(r.updated_at, '') DESC, r.rowid DESC",
        )
    };
}
use review_summary_query;

impl ReviewSummary {
    fn from_row(row: &AnyRow) -> Result<Self> {
        let latest_message: Option<String> = row.try_get("latest_message")?;
        Ok(Self {
            review: row.try_get("review")?,
            title: row.try_get("title")?,
            revision: row.try_get("revision")?,
            version: row.try_get("version")?,
            open_threads: row.try_get("open_threads")?,
            total_threads: row.try_get("total_threads")?,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
            can_delete: true,
            created_by_me: false,
            owner_name: None,
            canvas_id: row.try_get("canvas_id")?,
            organization: None,
            latest_message: latest_message.map(|mut body| {
                if let Some((end, _)) = body.char_indices().nth(180) {
                    body.truncate(end);
                }
                body
            }),
        })
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(untagged)]
pub enum Target {
    Authored {
        anchor: String,
        #[serde(flatten)]
        evidence: Evidence,
    },
    Rendered {
        kind: RenderedKind,
        tag: String,
        path: Vec<u16>,
        #[serde(
            default,
            deserialize_with = "deserialize_present",
            skip_serializing_if = "Option::is_none"
        )]
        context: Option<RangeContext>,
        #[serde(
            default,
            deserialize_with = "deserialize_present",
            skip_serializing_if = "Option::is_none"
        )]
        structure: Option<String>,
        #[serde(flatten)]
        evidence: Evidence,
    },
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RenderedKind {
    Element,
    Range,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RangeContext {
    before: String,
    after: String,
}

fn deserialize_present<'de, D, T>(deserializer: D) -> std::result::Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Evidence {
    pub label: String,
    pub quote: String,
    pub before: String,
    pub after: String,
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub incomplete: bool,
}

impl Target {
    pub(crate) fn notification_label(&self) -> &str {
        match self {
            Self::Authored { anchor, evidence } => {
                if evidence.label.trim().is_empty() {
                    anchor
                } else {
                    &evidence.label
                }
            }
            Self::Rendered { tag, evidence, .. } => {
                if evidence.label.trim().is_empty() {
                    tag
                } else {
                    &evidence.label
                }
            }
        }
    }

    fn validate(&self) -> Result<()> {
        let evidence = match self {
            Self::Authored { anchor, evidence }
                if !anchor.is_empty() && anchor.chars().count() <= 256 =>
            {
                evidence
            }
            Self::Rendered {
                kind,
                tag,
                path,
                context,
                structure,
                evidence,
            } if (1..=64).contains(&tag.len())
                && tag.as_bytes()[0].is_ascii_alphabetic()
                && tag.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                && (1..=32).contains(&path.len())
                && !path.contains(&0)
                && (*kind != RenderedKind::Range || !evidence.quote.trim().is_empty())
                && structure.as_ref().is_none_or(|key| {
                    *kind == RenderedKind::Element
                        && evidence.incomplete
                        && key.len() == 16
                        && key
                            .bytes()
                            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                })
                && context.as_ref().is_none_or(|context| {
                    *kind == RenderedKind::Range
                        && (!context.before.is_empty() || !context.after.is_empty())
                        && context.before.chars().count() <= 256
                        && context.after.chars().count() <= 256
                }) =>
            {
                evidence
            }
            _ => return Err(StoreError::Invalid),
        };
        if evidence.label.chars().count() > 256
            || evidence.quote.chars().count() > 2000
            || evidence.before.chars().count() > 256
            || evidence.after.chars().count() > 256
        {
            return Err(StoreError::Invalid);
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attachment {
    pub revision: String,
    pub target: Target,
}

fn valid_revision(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|c| c.is_ascii_hexdigit())
}

pub(crate) fn valid_body(value: &str) -> bool {
    !value.trim().is_empty() && !value.contains('\0') && value.chars().count() <= 8192
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attempt {
    pub attempt: String,
    pub revision: String,
    pub body: String,
    pub target: Target,
    pub name: Option<String>,
    #[serde(default)]
    pub send_to_agent: bool,
}

struct NewThread<'a> {
    attempt: &'a str,
    expected_revision: Option<&'a str>,
    target: Target,
    body: &'a str,
    actor: Actor,
    send_to_agent: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplyAttempt {
    pub attempt: String,
    pub body: String,
    pub name: Option<String>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    Author,
    Agent,
    Reviewer,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Actor {
    role: Role,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    invite_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    principal_id: Option<String>,
}

impl Actor {
    pub fn author(name: Option<String>) -> Result<Self> {
        Self::with_name(Role::Author, name)
    }

    pub fn reviewer(name: Option<String>) -> Result<Self> {
        Self::with_name(Role::Reviewer, name)
    }

    pub fn guest(id: String, label: String) -> Result<Self> {
        let mut actor = Self::reviewer(Some(label))?;
        actor.invite_id = Some(id);
        Ok(actor)
    }

    pub fn agent() -> Self {
        Self {
            role: Role::Agent,
            name: None,
            invite_id: None,
            principal_id: None,
        }
    }

    pub(crate) fn notification_actor(&self) -> Option<(&str, bool)> {
        match self.role {
            Role::Author => None,
            Role::Agent => Some((self.name.as_deref().unwrap_or("Agent"), true)),
            Role::Reviewer => Some((self.name.as_deref().unwrap_or("Reviewer"), false)),
        }
    }

    fn with_name(role: Role, name: Option<String>) -> Result<Self> {
        let name = if let Some(name) = name {
            let trimmed = name.trim();
            if name.chars().any(char::is_control) || trimmed.chars().count() > 80 {
                return Err(StoreError::Invalid);
            }
            (!trimmed.is_empty()).then(|| trimmed.to_owned())
        } else {
            None
        };
        Ok(Self {
            role,
            name,
            invite_id: None,
            principal_id: None,
        })
    }

    fn matches_retry(&self, previous: Option<&Self>) -> bool {
        match previous {
            Some(previous) if self.principal_id.is_some() => {
                // Hosted CLI agent writes used to be stored with the Reviewer role.
                self.principal_id == previous.principal_id
                    && (self.role == previous.role
                        || (self.role == Role::Agent && previous.role == Role::Reviewer))
            }
            Some(previous) => self == previous,
            // Old rows accepted only the unnamed browser write payload.
            None => self.role == Role::Author && self.name.is_none(),
        }
    }
}

fn stored_actor(row: &AnyRow, column: &str) -> Result<Option<Actor>> {
    row.try_get::<Option<&str>, _>(column)?
        .map(serde_json::from_str)
        .transpose()
        .map_err(Into::into)
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Reply {
    pub id: String,
    pub body: String,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deleted: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub can_delete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor: Option<Actor>,
}

fn reply_from(row: &AnyRow) -> Result<Reply> {
    Ok(Reply {
        id: row.try_get("id")?,
        body: row.try_get("body")?,
        created_at: row.try_get("created_at")?,
        deleted: row.try_get::<i64, _>("deleted")? != 0,
        can_delete: false,
        actor: stored_actor(row, "actor")?,
    })
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Thread {
    pub thread: String,
    pub lifecycle: String,
    pub revision: String,
    pub original_target: Target,
    pub original_revision: String,
    pub current_target: Target,
    pub current_revision: String,
    pub body: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deleted: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub can_delete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor: Option<Actor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_actor: Option<Actor>,
    pub status_version: i64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SnapshotThread {
    #[serde(flatten)]
    thread: Thread,
    replies: Vec<Reply>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    can_delete_thread: bool,
}

fn thread_from(row: &AnyRow) -> Result<Thread> {
    let original: Target = serde_json::from_str(row.try_get("target")?)?;
    let revision: String = row.try_get("revision")?;
    let replacement: Option<&str> = row.try_get("attachment_target")?;
    Ok(Thread {
        thread: row.try_get("thread")?,
        lifecycle: row.try_get("lifecycle")?,
        original_revision: revision.clone(),
        current_revision: row
            .try_get::<Option<String>, _>("attachment_revision")?
            .unwrap_or_else(|| revision.clone()),
        revision,
        current_target: match replacement {
            Some(json) => serde_json::from_str(json)?,
            None => original.clone(),
        },
        original_target: original,
        body: row.try_get("body")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
        deleted: row.try_get::<i64, _>("deleted")? != 0,
        can_delete: false,
        actor: stored_actor(row, "actor")?,
        status_actor: stored_actor(row, "status_actor")?,
        status_version: row.try_get("status_version")?,
    })
}

// The review and artifact are one-to-one for the local workflow. Source bytes live
// separately so thread updates and review snapshots never fetch a 5 MiB document.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS registrations (
    artifact TEXT PRIMARY KEY, review TEXT NOT NULL UNIQUE, path BLOB NOT NULL UNIQUE,
    revision TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
    source_status TEXT NOT NULL DEFAULT 'available'
);
CREATE TABLE IF NOT EXISTS revisions (
    artifact TEXT NOT NULL REFERENCES registrations(artifact), digest TEXT NOT NULL,
    html BLOB NOT NULL, bridge_offset INTEGER NOT NULL, PRIMARY KEY (artifact, digest)
);
CREATE TABLE IF NOT EXISTS threads (
    review TEXT NOT NULL REFERENCES registrations(review), thread TEXT NOT NULL,
    attempt TEXT NOT NULL, revision TEXT NOT NULL, target TEXT NOT NULL, body TEXT NOT NULL,
    lifecycle TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (review, thread), UNIQUE(review, attempt)
);
CREATE TABLE IF NOT EXISTS replies (
    sequence INTEGER PRIMARY KEY, review TEXT NOT NULL, thread TEXT NOT NULL,
    id TEXT NOT NULL UNIQUE, attempt TEXT NOT NULL, body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    FOREIGN KEY (review, thread) REFERENCES threads(review, thread),
    UNIQUE(review, thread, attempt)
);
CREATE INDEX IF NOT EXISTS replies_in_thread_order ON replies(review, thread, sequence);";

impl Store {
    pub(super) async fn open_directory(directory: &Path) -> anyhow::Result<Self> {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(directory)?;
        let metadata = directory.symlink_metadata()?;
        ensure!(
            metadata.is_dir()
                && metadata.mode() & 0o077 == 0
                && metadata.uid() == rustix::process::geteuid().as_raw(),
            "review storage requires a private directory"
        );
        ensure!(
            !directory.join("hosted.json").try_exists()?,
            "refusing to open hosted storage as a local Scena profile"
        );
        Self::init_database(directory, "local").await
    }

    pub(super) async fn open_hosted(directory: &Path) -> anyhow::Result<Self> {
        Self::hosted_directory(directory)?;
        Self::init_database(directory, "hosted").await
    }

    fn hosted_directory(directory: &Path) -> anyhow::Result<()> {
        let mut local_candidates = Vec::new();
        if let Some(p) = std::env::var_os("SCENA_PROFILE") {
            local_candidates.push(PathBuf::from(p));
        }
        if let Some(xdg) = std::env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            local_candidates.push(xdg.join("scena"));
        } else if let Some(home) = std::env::var_os("HOME") {
            local_candidates.push(PathBuf::from(home).join(".local/state/scena"));
        }
        let target_canon = directory
            .canonicalize()
            .unwrap_or_else(|_| directory.to_path_buf());
        for candidate in local_candidates {
            let cand_canon = candidate.canonicalize().unwrap_or(candidate);
            ensure!(
                target_canon != cand_canon,
                "refusing to open local Scena profile as hosted data directory; use a dedicated --data-dir"
            );
        }

        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(directory)?;
        let metadata = directory.symlink_metadata()?;
        ensure!(
            metadata.is_dir()
                && metadata.uid() == rustix::process::geteuid().as_raw()
                && metadata.mode() & 0o022 == 0,
            "hosted storage directory must be owner-owned and disallow group or other writes"
        );
        Ok(())
    }

    fn database_options(directory: &Path, create: bool) -> anyhow::Result<SqliteConnectOptions> {
        let path = directory.join("reviews.sqlite3");
        let database = OpenOptions::new()
            .read(true)
            .write(true)
            .create(create)
            .truncate(false)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
            .mode(0o600)
            .open(&path)?;
        let metadata = database.metadata()?;
        ensure!(
            path.symlink_metadata()?.is_file()
                && metadata.is_file()
                && metadata.nlink() == 1
                && metadata.mode() & 0o077 == 0
                && metadata.uid() == rustix::process::geteuid().as_raw(),
            "review database must be a private, owner-owned regular file"
        );
        Ok(SqliteConnectOptions::new()
            .filename(path)
            .foreign_keys(true))
    }

    async fn init_database(directory: &Path, mode: &str) -> anyhow::Result<Self> {
        let options = Self::database_options(directory, true)?;
        // A single owner connection serializes read/modify/write transactions.
        let store = Self(backend::sqlite(options).await?, Default::default());
        store.initialize_schema(directory, mode).await?;
        Ok(store)
    }

    async fn initialize_schema(&self, directory: &Path, mode: &str) -> anyhow::Result<()> {
        let hosted = mode != "local";
        // Claim the mode in the same write transaction as schema initialization.
        let mut tx = self.0.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS storage_mode (
                 id INTEGER PRIMARY KEY CHECK(id = 1),
                 mode TEXT NOT NULL CHECK(mode IN ('local', 'hosted', 'authenticated'))
             )",
        )
        .execute(&mut *tx)
        .await?;
        let stored_mode: Option<String> =
            sqlx::query_scalar("SELECT mode FROM storage_mode WHERE id = 1")
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(stored_mode) = &stored_mode {
            ensure!(
                stored_mode == mode,
                "refusing to open {stored_mode} storage in {mode} mode"
            );
        } else if hosted {
            for entry in std::fs::read_dir(directory)? {
                let name = entry?.file_name();
                let name = name.to_string_lossy();
                ensure!(
                    !matches!(name.as_ref(), "owner.json" | "owner.lock" | "start.lock")
                        && !name.ends_with(".html"),
                    "refusing to open local Scena profile as hosted data directory; use a dedicated --data-dir"
                );
            }
        }
        sqlx::raw_sql(SCHEMA).execute(&mut *tx).await?;
        if !hosted {
            sqlx::raw_sql(notification_preferences::SCHEMA)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::raw_sql(notification_preferences::INDEXES)
            .execute(&mut *tx)
            .await?;
        sqlx::raw_sql(connect::SCHEMA).execute(&mut *tx).await?;
        if stored_mode.is_none() {
            let has_other_registrations: bool = sqlx::query_scalar::<_,crate::store::backend::Flag>(
                "SELECT EXISTS(SELECT 1 FROM registrations WHERE (CAST(path AS TEXT) LIKE 'published/%') != $1)",
            )
            .bind(hosted)
            .fetch_one(&mut *tx)
            .await?.0;
            ensure!(
                !has_other_registrations,
                "database contains registrations from a different Scena mode; use a dedicated directory"
            );
            sqlx::query("INSERT INTO storage_mode(id, mode) VALUES (1, $1)")
                .bind(mode)
                .execute(&mut *tx)
                .await?;
            if mode == "authenticated" {
                sqlx::raw_sql(hosted_auth::SCHEMA).execute(&mut *tx).await?;
            }
        }
        if mode == "authenticated" {
            admission::migrate_sqlite(&mut tx).await?;
        }
        sqlx::raw_sql(submissions::SCHEMA).execute(&mut *tx).await?;
        submissions::init_grants(&mut tx).await?;
        sqlx::raw_sql(invites::SCHEMA).execute(&mut *tx).await?;
        sqlx::raw_sql(boards::SCHEMA).execute(&mut *tx).await?;
        sqlx::raw_sql(boards::SETTINGS_SCHEMA)
            .execute(&mut *tx)
            .await?;
        sqlx::raw_sql(boards::SLIDE_SCHEMA)
            .execute(&mut *tx)
            .await?;
        payload::migrate_sqlite(&mut tx).await?;
        // Pre-Inspect databases keep their original attempt payload untouched.
        let upgraded: bool = sqlx::query_scalar::<_,crate::store::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('threads') WHERE name='attachment_revision')"
        ).fetch_one(&mut *tx).await?.0;
        if !upgraded {
            sqlx::raw_sql(
                "ALTER TABLE threads ADD COLUMN attachment_target TEXT;
                           ALTER TABLE threads ADD COLUMN attachment_revision TEXT;",
            )
            .execute(&mut *tx)
            .await?;
        }
        for (table, column, migration) in [
            (
                "registrations",
                "manual_title",
                "ALTER TABLE registrations ADD COLUMN manual_title INTEGER NOT NULL DEFAULT 0",
            ),
            (
                "threads",
                "actor",
                "ALTER TABLE threads ADD COLUMN actor TEXT",
            ),
            (
                "threads",
                "status_actor",
                "ALTER TABLE threads ADD COLUMN status_actor TEXT",
            ),
            (
                "threads",
                "status_version",
                "ALTER TABLE threads ADD COLUMN status_version INTEGER NOT NULL DEFAULT 0",
            ),
            (
                "threads",
                "send_to_agent",
                "ALTER TABLE threads ADD COLUMN send_to_agent INTEGER NOT NULL DEFAULT 0",
            ),
            (
                "threads",
                "agent_acknowledged",
                "ALTER TABLE threads ADD COLUMN agent_acknowledged INTEGER NOT NULL DEFAULT 0",
            ),
            (
                "replies",
                "actor",
                "ALTER TABLE replies ADD COLUMN actor TEXT",
            ),
            (
                "registrations",
                "title",
                "ALTER TABLE registrations ADD COLUMN title TEXT",
            ),
            (
                "registrations",
                "created_at",
                "ALTER TABLE registrations ADD COLUMN created_at TEXT",
            ),
            (
                "registrations",
                "updated_at",
                "ALTER TABLE registrations ADD COLUMN updated_at TEXT",
            ),
        ] {
            let exists: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info($1) WHERE name=$2)",
            )
            .bind(table)
            .bind(column)
            .fetch_one(&mut *tx)
            .await?
            .0;
            if !exists {
                sqlx::query(migration).execute(&mut *tx).await?;
            }
        }
        thread_deletion::initialize(&mut tx).await?;
        sqlx::raw_sql(transfer::SCHEMA).execute(&mut *tx).await?;
        if !hosted {
            transfer::initialize_local(&mut tx).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn paths(&self) -> Result<Vec<(String, PathBuf)>> {
        let rows: Vec<(String, Vec<u8>)> = sqlx::query_as("SELECT review,path FROM registrations")
            .fetch_all(&self.0)
            .await?;
        Ok(rows
            .into_iter()
            .map(|(id, bytes)| (id, OsString::from_vec(bytes).into()))
            .collect())
    }

    pub async fn register(&self, doc: Document) -> Result<(String, bool)> {
        self.register_source(doc, None).await
    }

    // A watcher may hold an old registration after the catalog deletes it.
    // Only an explicit open can insert a new review.
    pub async fn refresh_source(&self, doc: Document, review: &str) -> Result<bool> {
        match self.register_source(doc, Some(review)).await {
            Ok((_, changed)) => Ok(changed),
            Err(StoreError::NotFound) => Ok(false),
            Err(error) => Err(error),
        }
    }

    async fn register_source(
        &self,
        doc: Document,
        expected: Option<&str>,
    ) -> Result<(String, bool)> {
        let revision = format!("{:x}", Sha256::digest(doc.html.as_bytes()));
        let path = doc.source.as_os_str().as_bytes();
        let mut tx = self.access_tx().await?;
        let frozen: Option<String> = sqlx::query_scalar("SELECT r.review FROM registrations r JOIN local_review_transfers t USING(review) WHERE r.path=$1 AND ($2 IS NULL OR r.review=$2)")
            .bind(path).bind(expected).fetch_optional(&mut *tx).await?;
        if let Some(review) = frozen {
            tx.commit().await?;
            return Ok((review, false));
        }
        let title = crate::portable::extract_title(&doc.html);
        let changed = if let Some(review) = expected {
            sqlx::query("UPDATE registrations SET revision=$1,source_status='available',title=CASE WHEN manual_title=1 THEN title ELSE $2 END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),version=version+1 WHERE review=$3 AND path=$4 AND (revision!=$1 OR source_status!='available')")
                .bind(&revision).bind(title).bind(review).bind(path).execute(&mut *tx).await?
        } else {
            sqlx::query(
            "INSERT INTO registrations(artifact,review,path,revision,title,created_at,updated_at)
            VALUES($1,$2,$3,$4,$5,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            ON CONFLICT(path) DO UPDATE SET revision=excluded.revision,source_status='available',
            title=CASE WHEN manual_title=1 THEN title ELSE excluded.title END,updated_at=excluded.updated_at,version=version+1
            WHERE revision!=excluded.revision OR source_status!='available'",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(Uuid::new_v4().to_string())
        .bind(path)
        .bind(&revision)
        .bind(title)
        .execute(&mut *tx)
        .await?
        };
        let (artifact, id): (String, String) = sqlx::query_as(
            "SELECT artifact,review FROM registrations WHERE path=$1 AND ($2 IS NULL OR review=$2)",
        )
        .bind(path)
        .bind(expected)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO revisions(artifact,digest,html,bridge_offset) VALUES($1,$2,$3,$4) ON CONFLICT(artifact,digest) DO NOTHING",
        )
        .bind(artifact)
        .bind(&revision)
        .bind(doc.html.as_bytes())
        .bind(doc.bridge_offset as i64)
        .execute(&mut *tx)
        .await?;
        sqlx::query("DELETE FROM preview_connections WHERE review=$1 AND revision!=$2")
            .bind(&id)
            .bind(&revision)
            .execute(&mut *tx)
            .await?;
        // Older local profiles left catalog metadata empty. Backfill on
        // the next registration without publishing a spurious revision.
        if changed.rows_affected() == 0 {
            sqlx::query("UPDATE registrations SET title=$1, created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                         updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE review=$2 AND created_at IS NULL")
                .bind(crate::portable::extract_title(&doc.html))
                .bind(&id).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok((id, changed.rows_affected() != 0))
    }

    pub async fn status(&self, review: &str, status: &str) -> Result<bool> {
        let changed = sqlx::query("UPDATE registrations SET source_status=$1,version=version+1 WHERE review=$2 AND source_status!=$3 AND NOT EXISTS(SELECT 1 FROM local_review_transfers WHERE review=$2)")
            .bind(status).bind(review).bind(status).execute(&self.0).await?;
        Ok(changed.rows_affected() != 0)
    }

    #[cfg(test)]
    pub async fn publish(
        &self,
        doc: Document,
        review_id: Option<&str>,
        title: Option<&str>,
    ) -> Result<(String, String, i64, String, bool)> {
        self.publish_with_connect(doc, review_id, title, &[]).await
    }

    pub async fn publish_with_connect(
        &self,
        doc: Document,
        review_id: Option<&str>,
        title: Option<&str>,
        allowed: &[String],
    ) -> Result<(String, String, i64, String, bool)> {
        let doc = self.prepare_revision(doc, review_id, title).await?;
        let mut tx = self.access_tx().await?;
        let mut result = self.publish_in(&mut tx, doc, review_id, title).await?;
        if connect::set(&mut tx, &result.0, &result.1, allowed).await? {
            result.2 += 1;
            result.4 = true;
        }
        tx.commit().await?;
        Ok(result)
    }

    async fn publish_in(
        &self,
        tx: &mut AnyConnection,
        prepared: PreparedRevision,
        review_id: Option<&str>,
        title: Option<&str>,
    ) -> Result<(String, String, i64, String, bool)> {
        let PreparedRevision {
            doc,
            digest: revision,
            inline,
        } = prepared;
        let explicit_title = title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let extracted_title = crate::portable::extract_title(&doc.html);
        let (artifact, review, version, resolved_title, changed) = if let Some(id) = review_id {
            let row = sqlx::query(
                "SELECT artifact, title, revision, version FROM registrations WHERE review=$1",
            )
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            let artifact: String = row.try_get("artifact")?;
            let existing_title: Option<String> = row.try_get("title")?;
            let existing_revision: String = row.try_get("revision")?;
            let existing_version: i64 = row.try_get("version")?;
            let resolved_title = explicit_title
                .or_else(|| existing_title.clone())
                .or(extracted_title)
                .unwrap_or_else(|| "Untitled artifact".to_owned());
            let changed = existing_revision != revision
                || existing_title.as_deref() != Some(resolved_title.as_str());
            let version = if changed {
                sqlx::query(
                    "UPDATE registrations SET revision=$1, title=$2, source_status='available',
                     version=version+1, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                     WHERE review=$3",
                )
                .bind(&revision)
                .bind(&resolved_title)
                .bind(id)
                .execute(&mut *tx)
                .await?;
                existing_version + 1
            } else {
                existing_version
            };
            (artifact, id.to_owned(), version, resolved_title, changed)
        } else {
            let artifact = Uuid::new_v4().to_string();
            let review = Uuid::new_v4().to_string();
            let resolved_title = explicit_title
                .or(extracted_title)
                .unwrap_or_else(|| "Untitled artifact".to_owned());
            let path = format!("published/{review}").into_bytes();
            sqlx::query(
                "INSERT INTO registrations(artifact,review,path,revision,title,created_at,updated_at)
                 VALUES($1,$2,$3,$4,$5,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
            )
            .bind(&artifact)
            .bind(&review)
            .bind(&path)
            .bind(&revision)
            .bind(&resolved_title)
            .execute(&mut *tx)
            .await?;
            (artifact, review, 1, resolved_title, true)
        };
        let (html, size) = self
            .artifacts()
            .bind_payload(tx, doc.html.as_bytes(), inline)
            .await?;
        sqlx::query(
            "INSERT INTO revisions(artifact,digest,html,bridge_offset,external_size) VALUES($1,$2,$3,$4,$5) ON CONFLICT(artifact,digest) DO NOTHING",
        )
        .bind(&artifact)
        .bind(&revision)
        .bind(html)
        .bind(doc.bridge_offset as i64).bind(size)
        .execute(&mut *tx)
        .await?;
        sqlx::query("DELETE FROM preview_connections WHERE review=$1 AND revision!=$2")
            .bind(&review)
            .bind(&revision)
            .execute(&mut *tx)
            .await?;
        transfer::append_revision(tx, &review, &revision).await?;
        Ok((review, revision, version, resolved_title, changed))
    }

    pub async fn list_reviews(&self) -> Result<Vec<ReviewSummary>> {
        let rows = sqlx::query(review_summary_query!())
            .fetch_all(&self.0)
            .await?;
        rows.iter().map(ReviewSummary::from_row).collect()
    }

    pub async fn export_html(&self, review: &str) -> Result<(String, String)> {
        let (title, html, digest, size): (String, Vec<u8>, String, Option<i64>) = sqlx::query_as(
            "SELECT COALESCE(r.title, r.review), rev.html,rev.digest,rev.external_size
             FROM registrations r
             JOIN revisions rev ON rev.artifact = r.artifact AND rev.digest = r.revision
             WHERE r.review = $1",
        )
        .bind(review)
        .fetch_one(&self.0)
        .await?;
        Ok((
            title,
            decode_html(self.artifacts().resolve(&digest, html, size).await?)?,
        ))
    }

    pub async fn snapshot(&self, id: &str) -> Result<Review> {
        let mut tx = self.0.begin().await?;
        let review = snapshot_in(&mut tx, id).await?;
        tx.commit().await?;
        Ok(review)
    }

    pub async fn preview_revision(&self, review: &str) -> Result<(String, String)> {
        Ok(
            sqlx::query_as("SELECT artifact, revision FROM registrations WHERE review=$1")
                .bind(review)
                .fetch_one(&self.0)
                .await?,
        )
    }

    pub async fn preview(&self, artifact: &str, revision: &str) -> Result<(String, usize)> {
        let (html, offset,size): (Vec<u8>, i64,Option<i64>) = sqlx::query_as(
            "SELECT html,bridge_offset,external_size FROM revisions WHERE artifact=$1 AND digest=$2",
        )
        .bind(artifact)
        .bind(revision)
        .fetch_one(&self.0)
        .await?;
        Ok((
            decode_html(self.artifacts().resolve(revision, html, size).await?)?,
            offset as usize,
        ))
    }

    pub async fn create(
        &self,
        review: &str,
        input: Attempt,
        identity: Option<Actor>,
    ) -> Result<Thread> {
        Ok(self.create_with_receipt(review, input, identity).await?.0)
    }

    pub async fn create_with_receipt(
        &self,
        review: &str,
        input: Attempt,
        identity: Option<Actor>,
    ) -> Result<(Thread, bool)> {
        let mut tx = self.0.begin().await?;
        let result = Self::create_in(&mut tx, review, input, identity).await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn create_in(
        tx: &mut AnyConnection,
        review: &str,
        mut input: Attempt,
        identity: Option<Actor>,
    ) -> Result<(Thread, bool)> {
        let actor = match identity {
            Some(actor) => {
                // A trusted hosted author has a browser identity just like a guest.
                // Only the author can enqueue a standalone review comment.
                input.send_to_agent &= actor.role == Role::Author;
                actor
            }
            None => Actor::author(input.name)?,
        };
        Self::create_thread_in(
            tx,
            review,
            NewThread {
                attempt: &input.attempt,
                expected_revision: Some(&input.revision),
                target: input.target,
                body: &input.body,
                actor,
                send_to_agent: input.send_to_agent,
            },
        )
        .await
    }

    pub async fn comment(
        &self,
        review: &str,
        attempt: &str,
        anchor: String,
        body: &str,
    ) -> Result<Thread> {
        Ok(self
            .comment_with_receipt(review, attempt, anchor, body)
            .await?
            .0)
    }

    pub async fn comment_with_receipt(
        &self,
        review: &str,
        attempt: &str,
        anchor: String,
        body: &str,
    ) -> Result<(Thread, bool)> {
        let attempt = canonical_attempt(attempt)?;
        let target = Target::Authored {
            evidence: Evidence {
                label: anchor.clone(),
                quote: String::new(),
                before: String::new(),
                after: String::new(),
                truncated: false,
                incomplete: true,
            },
            anchor,
        };
        self.create_thread(
            review,
            NewThread {
                attempt: &attempt,
                expected_revision: None,
                target,
                body,
                actor: Actor::agent(),
                send_to_agent: false,
            },
        )
        .await
    }

    async fn create_thread(&self, review: &str, input: NewThread<'_>) -> Result<(Thread, bool)> {
        let mut tx = self.0.begin().await?;
        let result = Self::create_thread_in(&mut tx, review, input).await?;
        tx.commit().await?;
        Ok(result)
    }

    async fn create_thread_in(
        tx: &mut AnyConnection,
        review: &str,
        input: NewThread<'_>,
    ) -> Result<(Thread, bool)> {
        let NewThread {
            attempt,
            expected_revision,
            target,
            body,
            actor,
            send_to_agent,
        } = input;
        if attempt.trim().is_empty()
            || attempt.len() > 128
            || expected_revision.is_some_and(|revision| !valid_revision(revision))
            || !valid_body(body)
        {
            return Err(StoreError::Invalid);
        }
        target.validate()?;
        if let Some(row) = sqlx::query("SELECT * FROM threads WHERE review=$1 AND attempt=$2")
            .bind(review)
            .bind(attempt)
            .fetch_optional(&mut *tx)
            .await?
        {
            let previous = thread_from(&row)?;
            if expected_revision.is_some_and(|revision| previous.revision != revision)
                || previous.body != body
                || previous.original_target != target
                || !actor.matches_retry(previous.actor.as_ref())
                || (row.try_get::<i64, _>("send_to_agent")? != 0) != send_to_agent
            {
                return Err(StoreError::Conflict);
            }
            return Ok((previous, false));
        }
        let deleted: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM deleted_thread_attempts WHERE review=$1 AND attempt=$2)",
        )
        .bind(review)
        .bind(attempt)
        .fetch_one(&mut *tx)
        .await?
        .0;
        if deleted {
            return Err(StoreError::Conflict);
        }
        let revision: String =
            sqlx::query_scalar("SELECT revision FROM registrations WHERE review=$1")
                .bind(review)
                .fetch_one(&mut *tx)
                .await?;
        if expected_revision.is_some_and(|expected| revision != expected) {
            return Err(StoreError::Stale);
        }
        let row = sqlx::query(
            "INSERT INTO threads(review,thread,attempt,revision,target,body,actor,send_to_agent)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
        )
        .bind(review)
        .bind(Uuid::new_v4().to_string())
        .bind(attempt)
        .bind(revision)
        .bind(serde_json::to_string(&target)?)
        .bind(body)
        .bind(serde_json::to_string(&actor)?)
        .bind(i64::from(send_to_agent))
        .fetch_one(&mut *tx)
        .await?;
        let thread = thread_from(&row)?;
        notification_preferences::suppress_if_disabled(tx, review, &thread.thread, None, &actor)
            .await?;
        bump_version(tx, review).await?;
        Ok((thread, true))
    }

    pub async fn next_agent_request(
        tx: &mut AnyConnection,
        review: &str,
    ) -> Result<Option<String>> {
        let thread = sqlx::query_scalar(
            "SELECT (SELECT thread FROM threads
             WHERE threads.review=registrations.review AND send_to_agent=1 AND agent_acknowledged=0
             ORDER BY rowid LIMIT 1)
             FROM registrations WHERE review=$1",
        )
        .bind(review)
        .fetch_one(tx)
        .await?;
        Ok(thread)
    }

    pub async fn agent_request_pending(
        tx: &mut AnyConnection,
        review: &str,
        thread: &str,
    ) -> Result<bool> {
        Ok(sqlx::query_scalar::<_,backend::Flag>(
            "SELECT send_to_agent=1 AND agent_acknowledged=0 FROM threads WHERE review=$1 AND thread=$2",
        )
        .bind(review)
        .bind(thread)
        .fetch_one(tx)
        .await?.0)
    }

    pub async fn acknowledge_agent_request(
        tx: &mut AnyConnection,
        review: &str,
        thread: &str,
    ) -> Result<()> {
        // Keep send_to_agent as part of the original attempt after acknowledgement.
        let result = sqlx::query(
            "UPDATE threads SET agent_acknowledged=1 WHERE review=$1 AND thread=$2 AND send_to_agent=1",
        )
        .bind(review)
        .bind(thread)
        .execute(tx)
        .await?;
        if result.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    pub async fn reply(
        &self,
        review: &str,
        id: &str,
        attempt: &str,
        body: &str,
        actor: Actor,
        acknowledge: bool,
    ) -> Result<(Reply, bool)> {
        let mut tx = self.0.begin().await?;
        let result = Self::reply_in(&mut tx, review, id, attempt, body, actor, acknowledge).await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn reply_in(
        tx: &mut AnyConnection,
        review: &str,
        id: &str,
        attempt: &str,
        body: &str,
        actor: Actor,
        acknowledge: bool,
    ) -> Result<(Reply, bool)> {
        let attempt = canonical_attempt(attempt)?;
        if !valid_body(body) {
            return Err(StoreError::Invalid);
        }
        let inserted = sqlx::query(
            "INSERT INTO replies(review,thread,id,attempt,body,actor)
            SELECT review,thread,$1,$2,$3,$4 FROM threads WHERE review=$5 AND thread=$6
            ON CONFLICT(review,thread,attempt) DO NOTHING RETURNING id,body,created_at,actor,deleted",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&attempt)
        .bind(body)
        .bind(serde_json::to_string(&actor)?)
        .bind(review)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        let (reply, added) = if let Some(row) = inserted {
            let reply = reply_from(&row)?;
            notification_preferences::suppress_if_disabled(tx, review, id, Some(&reply.id), &actor)
                .await?;
            bump_version(tx, review).await?;
            (reply, true)
        } else {
            let row = sqlx::query(
                "SELECT id,body,created_at,actor,deleted FROM replies WHERE review=$1 AND thread=$2 AND attempt=$3",
            )
            .bind(review)
            .bind(id)
            .bind(attempt)
            .fetch_one(&mut *tx)
            .await?;
            let previous = reply_from(&row)?;
            if previous.body != body || !actor.matches_retry(previous.actor.as_ref()) {
                return Err(StoreError::Conflict);
            }
            (previous, false)
        };
        if acknowledge {
            let completed = sqlx::query(
                "UPDATE threads SET agent_acknowledged=1
                 WHERE review=$1 AND thread=$2 AND send_to_agent=1 AND (agent_acknowledged=0 OR $3)",
            )
            .bind(review)
            .bind(id)
            .bind(!added)
            .execute(&mut *tx)
            .await?;
            if completed.rows_affected() == 0 {
                return Err(StoreError::NotFound);
            }
        }
        Ok((reply, added))
    }

    pub async fn attach(&self, review: &str, id: &str, input: Attachment) -> Result<Thread> {
        let mut tx = self.0.begin().await?;
        let result = Self::attach_in(&mut tx, review, id, input).await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn attach_in(
        tx: &mut AnyConnection,
        review: &str,
        id: &str,
        input: Attachment,
    ) -> Result<Thread> {
        input.target.validate()?;
        if !valid_revision(&input.revision) {
            return Err(StoreError::Invalid);
        }
        let revision: String = sqlx::query_scalar(
            "SELECT r.revision FROM registrations r JOIN threads t USING (review)
             WHERE r.review=$1 AND t.thread=$2",
        )
        .bind(review)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if revision != input.revision {
            return Err(StoreError::Stale);
        }
        let row = sqlx::query(
            "UPDATE threads SET attachment_target=$1,attachment_revision=$2,
             updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE review=$3 AND thread=$4 RETURNING *",
        )
        .bind(serde_json::to_string(&input.target)?)
        .bind(revision)
        .bind(review)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        let thread = thread_from(&row)?;
        bump_version(tx, review).await?;
        Ok(thread)
    }

    pub async fn lifecycle(
        &self,
        review: &str,
        id: &str,
        state: &str,
        actor: Actor,
        if_status_version: Option<i64>,
    ) -> Result<(Thread, bool)> {
        let mut tx = self.0.begin().await?;
        let result =
            Self::lifecycle_in(&mut tx, review, id, state, actor, if_status_version).await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn lifecycle_in(
        tx: &mut AnyConnection,
        review: &str,
        id: &str,
        state: &str,
        actor: Actor,
        if_status_version: Option<i64>,
    ) -> Result<(Thread, bool)> {
        if !matches!(state, "open" | "resolved")
            || if_status_version.is_some_and(|version| version < 0)
        {
            return Err(StoreError::Invalid);
        }
        let updated = sqlx::query(
            "UPDATE threads SET lifecycle=$1,status_actor=$2,status_version=status_version+1,
             updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE review=$3 AND thread=$4 AND lifecycle!=$5
             AND (CAST($6 AS BIGINT) IS NULL OR status_version=$6)",
        )
        .bind(state)
        .bind(serde_json::to_string(&actor)?)
        .bind(review)
        .bind(id)
        .bind(state)
        .bind(if_status_version)
        .execute(&mut *tx)
        .await?;
        let changed = updated.rows_affected() != 0;
        let row = sqlx::query("SELECT * FROM threads WHERE review=$1 AND thread=$2")
            .bind(review)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        let thread = thread_from(&row)?;
        if changed {
            bump_version(tx, review).await?;
        } else if if_status_version.is_some_and(|version| version != thread.status_version) {
            return Err(StoreError::LifecycleChanged);
        }
        Ok((thread, changed))
    }

    pub async fn lookup(&self, review: &str, id: &str) -> Result<Value> {
        let mut tx = self.0.begin().await?;
        let result = Self::lookup_in(&mut tx, review, id).await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn lookup_in(tx: &mut AnyConnection, review: &str, id: &str) -> Result<Value> {
        let row = sqlx::query(
            "SELECT t.*,r.path,r.source_status,r.version AS review_version,r.revision AS current_revision
            FROM threads t JOIN registrations r USING (review) WHERE t.review=$1 AND thread=$2",
        )
        .bind(review)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        let thread = thread_from(&row)?;
        let rows = sqlx::query(
            "SELECT id,body,created_at,actor,deleted FROM replies WHERE review=$1 AND thread=$2 ORDER BY sequence",
        )
        .bind(review)
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        let replies = rows.iter().map(reply_from).collect::<Result<Vec<_>>>()?;
        let path: Vec<u8> = row.try_get("path")?;
        let mut value = json!({
            "schema_version":1,"review":review,"thread":id,"lifecycle":thread.lifecycle,"status_version":thread.status_version,
            "quoted_content":{"body":thread.body,"replies":replies},"original_target":thread.original_target,
            "original_revision":thread.original_revision,"attachment_revision":thread.current_revision,
            "current_target":thread.current_target,"review_version":row.try_get::<i64,_>("review_version")?,
            "revision":thread.revision,"created_at":thread.created_at,"updated_at":thread.updated_at,
            "current_target_status":"unavailable","current_revision":row.try_get::<String,_>("current_revision")?,
            "source_status":row.try_get::<String,_>("source_status")?,
            "source_path":String::from_utf8_lossy(&path),"source_path_bytes":path
        });
        if thread.deleted {
            value["quoted_content"]["deleted"] = json!(true);
        }
        if let Some(actor) = thread.actor {
            value["actor"] = json!(actor);
        }
        if let Some(actor) = thread.status_actor {
            value["status_actor"] = json!(actor);
        }
        Ok(value)
    }
}

fn canonical_attempt(attempt: &str) -> Result<String> {
    Uuid::parse_str(attempt)
        .map(|id| id.to_string())
        .map_err(|_| StoreError::Invalid)
}

pub(crate) fn decode_html(bytes: Vec<u8>) -> Result<String> {
    String::from_utf8(bytes).map_err(|err| StoreError::Storage(sqlx::Error::Decode(Box::new(err))))
}

async fn bump_version(conn: &mut AnyConnection, review: &str) -> Result<()> {
    sqlx::query(
        "UPDATE registrations SET version=version+1, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE review=$1",
    )
    .bind(review)
    .execute(conn)
    .await?;
    Ok(())
}

async fn snapshot_in(conn: &mut AnyConnection, id: &str) -> Result<Review> {
    let row = sqlx::query(
        "SELECT artifact,revision,source_status,version,title FROM registrations WHERE review=$1",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    let artifact: String = row.try_get("artifact")?;
    let revision: String = row.try_get("revision")?;
    let rows = sqlx::query("SELECT * FROM threads WHERE review=$1 ORDER BY rowid")
        .bind(id)
        .fetch_all(&mut *conn)
        .await?;
    let reply_rows = sqlx::query(
        "SELECT thread,id,body,created_at,actor,deleted FROM replies WHERE review=$1 ORDER BY thread,sequence",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let mut replies = HashMap::<String, Vec<Reply>>::new();
    for row in &reply_rows {
        replies
            .entry(row.try_get("thread")?)
            .or_default()
            .push(reply_from(row)?);
    }
    let threads = rows
        .iter()
        .map(|row| {
            let thread = thread_from(row)?;
            Ok(SnapshotThread {
                replies: replies.remove(&thread.thread).unwrap_or_default(),
                thread,
                can_delete_thread: false,
            })
        })
        .collect::<Result<_>>()?;
    let transfer_read_only = sqlx::query_scalar::<_, crate::store::backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM local_review_transfers WHERE review=$1)",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await?
    .0;
    Ok(Review {
        history: Vec::new(),
        latest_published_revision: None,
        transfer_read_only,
        transfer_available: false,
        title: row.try_get("title")?,
        preview: format!("/preview/{artifact}/{revision}"),
        connect: None,
        local_write: None,
        artifact,
        review: id.to_owned(),
        revision,
        source_status: row.try_get("source_status")?,
        version: row.try_get("version")?,
        threads,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn review_summaries_use_latest_message_time_across_threads() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open_hosted(directory.path()).await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO registrations(artifact,review,path,revision)
             VALUES('a','review',X'61','rev'),('b','empty',X'62','rev');
             INSERT INTO threads(review,thread,attempt,revision,target,body,created_at,updated_at)
             VALUES('review','first','a','rev','{}','First','2026-01-01T00:00:00.000Z','2026-01-05T00:00:00.000Z'),
                   ('review','second','b','rev','{}','Second','2026-01-02T00:00:00.000Z','2026-01-02T00:00:00.000Z');
             INSERT INTO replies(review,thread,id,attempt,body,created_at)
             VALUES('review','second','earlier','c','Earlier reply','2026-01-03T00:00:00.000Z');",
        )
        .execute(&store.0)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO replies(review,thread,id,attempt,body,created_at)
             VALUES('review','first','latest','d',$1,'2026-01-04T00:00:00.000Z')",
        )
        .bind("🦀".repeat(181))
        .execute(&store.0)
        .await
        .unwrap();

        let summaries = store.list_reviews().await.unwrap();
        let review = summaries.iter().find(|r| r.review == "review").unwrap();
        assert_eq!(review.total_threads, 2);
        assert_eq!(review.latest_message, Some("🦀".repeat(180)));
        let empty = summaries.iter().find(|r| r.review == "empty").unwrap();
        assert_eq!(empty.latest_message, None);

        let mut legacy = serde_json::to_value(review).unwrap();
        legacy.as_object_mut().unwrap().remove("latest_message");
        legacy.as_object_mut().unwrap().remove("can_delete");
        let legacy: ReviewSummary = serde_json::from_value(legacy).unwrap();
        assert_eq!(legacy.latest_message, None);
        assert!(!legacy.can_delete);
    }

    #[tokio::test]
    async fn storage_mode_survives_reopen_and_rejects_the_other_mode() {
        let parent = tempfile::tempdir().unwrap();
        let local = parent.path().join("local");
        let hosted = parent.path().join("hosted");
        drop(Store::open_directory(&local).await.unwrap());
        drop(Store::open_hosted(&hosted).await.unwrap());

        let err = Store::open_hosted(&local).await.err().unwrap();
        assert!(err.to_string().contains("local storage in hosted mode"));
        let err = Store::open_directory(&hosted).await.err().unwrap();
        assert!(err.to_string().contains("hosted storage in local mode"));

        // An attempted owner startup takes these locks before opening the store.
        std::fs::write(hosted.join("start.lock"), "").unwrap();
        std::fs::write(hosted.join("owner.lock"), "").unwrap();
        assert!(Store::open_hosted(&hosted).await.is_ok());
        assert!(Store::open_directory(&local).await.is_ok());
    }

    #[tokio::test]
    async fn legacy_hosted_storage_cannot_be_opened_as_local() {
        let parent = tempfile::tempdir().unwrap();
        let directory = parent.path().join("hosted");
        let store = Store::open_hosted(&directory).await.unwrap();
        sqlx::query("DROP TABLE storage_mode")
            .execute(&store.0)
            .await
            .unwrap();
        drop(store);
        std::fs::write(directory.join("hosted.json"), "{}").unwrap();

        let err = Store::open_directory(&directory).await.err().unwrap();
        assert!(
            err.to_string()
                .contains("hosted storage as a local Scena profile")
        );
        assert!(Store::open_hosted(&directory).await.is_ok());
    }

    #[test]
    fn bounds_rendered_targets_and_rejects_mixed_shapes() {
        fn valid(json: Value) -> bool {
            serde_json::from_value::<Target>(json).is_ok_and(|target| target.validate().is_ok())
        }
        let element = json!({"kind":"element","tag":"rect","path":[1,65535],
            "label":"🦀".repeat(256),"quote":"","before":"","after":"","truncated":false});
        assert!(valid(element.clone()));
        for (key, field) in [
            ("kind", json!("unknown")),
            ("kind", json!("range")),
            ("anchor", json!("a")),
            ("path", json!([])),
            ("path", json!([65536])),
            ("path", json!([0])),
            ("path", json!(vec![1; 33])),
            ("path", json!([1.5])),
            ("tag", json!("a b")),
            ("label", json!("🦀".repeat(257))),
            ("quote", json!("a".repeat(2001))),
            ("after", json!("a".repeat(257))),
            ("before", json!("a".repeat(257))),
            ("context", json!({"before":"Heading","after":""})),
        ] {
            let mut bad = element.clone();
            bad[key] = field;
            assert!(!valid(bad), "{key}");
        }
        let mut structured = element.clone();
        structured["structure"] = json!("0123456789abcdef");
        assert!(!valid(structured.clone()));
        structured["incomplete"] = json!(true);
        assert!(valid(structured.clone()));
        structured["kind"] = json!("range");
        structured["quote"] = json!("Some text");
        assert!(!valid(structured.clone()));
        structured["kind"] = json!("element");
        for key in [json!(null), json!("0123456789abcdeg"), json!("abc")] {
            structured["structure"] = key;
            assert!(!valid(structured.clone()));
        }
        let mut range = element;
        range["kind"] = json!("range");
        range["quote"] = json!("Release complete");
        assert!(valid(range.clone()));
        range["context"] = json!({"before":"Heading","after":""});
        assert!(valid(range.clone()));
        for context in [
            json!(null),
            json!({"before":"","after":""}),
            json!({"before":"a".repeat(257),"after":""}),
            json!({"before":"Heading","after":"","extra":true}),
        ] {
            range["context"] = context;
            assert!(!valid(range.clone()));
        }
    }

    #[tokio::test]
    async fn migrate_anchor_only_database_and_replay_original_attempt() {
        use sqlx::Connection;
        let temp = tempfile::tempdir().unwrap();
        let directory = temp.path().join("private");
        DirBuilder::new().mode(0o700).create(&directory).unwrap();
        let path = directory.join("reviews.sqlite3");
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .unwrap();
        drop(file);
        let mut conn =
            sqlx::SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&path))
                .await
                .unwrap();
        sqlx::raw_sql(SCHEMA).execute(&mut conn).await.unwrap();
        let revision = "a".repeat(64);
        sqlx::query(
            "INSERT INTO registrations(artifact,review,path,revision) VALUES('a','r',X'2F',$1)",
        )
        .bind(&revision)
        .execute(&mut conn)
        .await
        .unwrap();
        let target = json!({"anchor":"old","label":"Old","quote":"Old","before":"","after":"","truncated":false});
        sqlx::query("INSERT INTO threads(review,thread,attempt,revision,target,body) VALUES('r','t','existing',$1,$2,'body')")
            .bind(&revision).bind(target.to_string()).execute(&mut conn).await.unwrap();
        let attempt = "367d3dca-5d2a-4e2c-ae26-353a6eea6018";
        sqlx::query(
            "INSERT INTO replies(review,thread,id,attempt,body) VALUES('r','t','reply',$1,'body')",
        )
        .bind(attempt)
        .execute(&mut conn)
        .await
        .unwrap();
        conn.close().await.unwrap();
        let store = Store::open_directory(&directory).await.unwrap();
        let retried = store
            .create(
                "r",
                serde_json::from_value(json!({"revision":revision,"target":target,
            "body":"body","attempt":"existing"}))
                .unwrap(),
                None,
            )
            .await
            .unwrap();
        assert_eq!(retried.thread, "t");
        assert!(retried.actor.is_none());
        assert!(retried.status_actor.is_none());
        assert_eq!(retried.status_version, 0);
        assert_eq!(
            serde_json::to_value(retried.current_target).unwrap(),
            target
        );
        assert_eq!(store.snapshot("r").await.unwrap().version, 1);
        assert_eq!(
            Store::next_agent_request(&mut store.0.acquire().await.unwrap(), "r")
                .await
                .unwrap(),
            None
        );
        let (old_reply, added) = store
            .reply(
                "r",
                "t",
                attempt,
                "body",
                Actor::author(None).unwrap(),
                false,
            )
            .await
            .unwrap();
        assert!(!added);
        assert_eq!(old_reply.id, "reply");
        assert!(old_reply.actor.is_none());
        assert_eq!(store.snapshot("r").await.unwrap().version, 1);
    }
}
