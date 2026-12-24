use super::Store;
use anyhow::{Context, Result, ensure};
use rustix::fs::{FlockOperation, OFlags, flock};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{Any, AnyPool, FromRow, SqlitePool, Transaction, sqlite::SqliteConnectOptions};
use std::{
    fs::{File, OpenOptions},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};
use tempfile::NamedTempFile;
use uuid::Uuid;

const DATABASE: &str = "reviews.sqlite3";
const AUTHENTICATED: &str = "authenticated";
pub(super) const SCHEMA: &str = "
CREATE TABLE hosted_users (
    id TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL,
    email TEXT, display_name TEXT NOT NULL, instance_admin INTEGER NOT NULL DEFAULT 0,
    UNIQUE(issuer, subject)
);
CREATE TABLE hosted_organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE hosted_migrated_artifacts (
    artifact TEXT PRIMARY KEY REFERENCES registrations(artifact),
    organization_id TEXT NOT NULL REFERENCES hosted_organizations(id)
);
CREATE TABLE hosted_credentials (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES hosted_users(id),
    kind TEXT NOT NULL CHECK(kind IN ('browser', 'cli', 'automation')),
    digest TEXT UNIQUE NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE TABLE hosted_bootstrap (
    id INTEGER PRIMARY KEY CHECK(id = 1), digest TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE hosted_cli_login (
    id TEXT PRIMARY KEY, callback TEXT NOT NULL, challenge TEXT NOT NULL,
    expires_at INTEGER NOT NULL, user_id TEXT REFERENCES hosted_users(id), code_digest TEXT
);
CREATE TABLE hosted_oidc_login (
    state_digest TEXT PRIMARY KEY, browser_digest TEXT NOT NULL, provider TEXT NOT NULL,
    nonce TEXT NOT NULL, verifier TEXT NOT NULL, return_to TEXT NOT NULL,
    cli_flow TEXT, expires_at INTEGER NOT NULL
);
CREATE INDEX hosted_oidc_login_expiry ON hosted_oidc_login(expires_at);
CREATE INDEX hosted_cli_login_expiry ON hosted_cli_login(expires_at);";

pub(crate) const LOGIN_TTL: i64 = 600;
pub(crate) const BROWSER_TTL: i64 = 12 * 3600;
const CLI_TTL: i64 = 30 * 86400;
const MAX_PENDING_OIDC: i64 = 512;
const MAX_PENDING_CLI: i64 = 256;

pub(crate) enum PendingLogin<T> {
    Created(T),
    AtCapacity { retry_after: i64 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CredentialKind {
    Browser,
    Cli,
    Automation,
}

impl CredentialKind {
    fn name(self) -> &'static str {
        match self {
            Self::Browser => "browser",
            Self::Cli => "cli",
            Self::Automation => "automation",
        }
    }
}
impl TryFrom<String> for CredentialKind {
    type Error = std::io::Error;
    fn try_from(value: String) -> Result<Self, Self::Error> {
        [Self::Browser, Self::Cli, Self::Automation]
            .into_iter()
            .find(|kind| kind.name() == value)
            .ok_or_else(|| std::io::Error::other("unknown credential kind"))
    }
}
#[derive(Clone, FromRow)]
pub(crate) struct Principal {
    pub user_id: String,
    pub credential_id: String,
    #[sqlx(try_from = "String")]
    pub kind: CredentialKind,
    pub expires_at: i64,
    #[sqlx(skip)]
    pub(super) csrf_token: Option<String>,
}

impl Principal {
    pub(crate) fn csrf_token(&self) -> Option<&str> {
        self.csrf_token.as_deref()
    }
}

#[derive(FromRow, Serialize)]
pub(crate) struct HostedUser {
    pub id: String,
    #[serde(rename = "name")]
    pub display_name: String,
    pub email: Option<String>,
    #[sqlx(try_from = "super::backend::Flag")]
    pub instance_admin: bool,
}

pub(crate) struct Identity {
    pub issuer: String,
    pub subject: String,
    pub email: Option<String>,
    pub display_name: String,
    pub hosted_domain: Option<String>,
}

#[derive(FromRow)]
pub(crate) struct Login {
    pub nonce: String,
    pub verifier: String,
    pub return_to: String,
    pub cli_flow: Option<String>,
    pub admission: Option<String>,
}

pub(crate) struct CompletedLogin {
    pub browser_token: Option<String>,
    pub cli_redirect: Option<(String, String)>,
}

pub(crate) fn random_token() -> Result<String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).context("generating authentication credential")?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(crate) fn valid_token(token: &str) -> bool {
    token.len() == 64
        && token
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn credential_digest(token: &str) -> String {
    digest("credential", token)
}

pub(crate) fn cli_challenge(token: &str) -> String {
    digest("cli-exchange", token)
}

pub(super) fn digest(domain: &str, token: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("scena-hosted/{domain}/{token}"))
    )
}

pub(crate) fn lock_volume(directory: &Path, exclusive: bool) -> Result<File> {
    Store::hosted_directory(directory)?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(OFlags::NOFOLLOW.bits() as i32)
        .open(directory.join("hosted.lock"))?;
    let metadata = lock.metadata()?;
    ensure!(
        metadata.is_file()
            && metadata.nlink() == 1
            && metadata.mode() & 0o077 == 0
            && metadata.uid() == rustix::process::geteuid().as_raw(),
        "hosted storage lock must be a private, owner-owned regular file"
    );
    let operation = if exclusive {
        FlockOperation::NonBlockingLockExclusive
    } else {
        FlockOperation::NonBlockingLockShared
    };
    flock(&lock, operation).context("hosted volume is in use; stop Scena before maintenance")?;
    Ok(lock)
}

fn require_protected_directory(directory: &Path) -> Result<()> {
    ensure!(
        directory.symlink_metadata()?.mode() & 0o022 == 0,
        "hosted storage directory cannot allow group or other users to write"
    );
    Ok(())
}

async fn database_mode(pool: &AnyPool) -> Result<String> {
    sqlx::query_scalar("SELECT mode FROM storage_mode WHERE id = 1")
        .fetch_one(pool)
        .await
        .context("database has no Scena hosted storage marker")
}

async fn snapshot(pool: &AnyPool, destination: &Path) -> Result<()> {
    sqlx::query("VACUUM INTO $1")
        .bind(
            destination
                .to_str()
                .context("SQLite backup path must be UTF-8")?,
        )
        .execute(pool)
        .await?;
    Ok(())
}

fn backup_parent(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

async fn write_backup(pool: &AnyPool, destination: &Path) -> Result<()> {
    // SQLite sidecar names also collide on case-insensitive volumes.
    let name = destination
        .as_os_str()
        .as_encoded_bytes()
        .to_ascii_lowercase();
    ensure!(
        !["-wal", "-shm", "-journal"]
            .iter()
            .any(|suffix| name.ends_with(suffix.as_bytes())),
        "choose a snapshot filename other than a SQLite sidecar"
    );
    let parent = backup_parent(destination);
    let temp = NamedTempFile::new_in(parent)?;
    snapshot(pool, temp.path()).await?;
    inspect_backup(temp.path()).await?;
    standalone(destination)?;
    temp.as_file().sync_all()?;
    temp.persist_noclobber(destination)
        .context("creating backup; choose an unused backup path")?;
    File::open(parent)?.sync_all()?;
    Ok(())
}

pub(crate) async fn init(directory: &Path) -> Result<()> {
    initialize(directory, false).await
}

pub(crate) async fn init_if_empty(directory: &Path) -> Result<()> {
    initialize(directory, true).await
}

async fn initialize(directory: &Path, automatic: bool) -> Result<()> {
    let _lock = lock_volume(directory, true)?;
    require_protected_directory(directory)?;
    let database = directory.join(DATABASE);
    match database.symlink_metadata() {
        Ok(metadata) if metadata.is_file() && metadata.len() == 0 => (),
        Ok(_) => {
            Store::open_protected(directory)
                .await
                .context("init requires a new or already authenticated volume")?;
            return Ok(());
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    if automatic {
        // lock_volume creates hosted.lock even on a brand new volume.
        for entry in directory.read_dir()? {
            ensure!(
                entry?.file_name() == "hosted.lock",
                "refusing automatic initialization in a nonempty directory without a valid database; inspect the volume and backups"
            );
        }
    }
    let store = Store::init_database(directory, AUTHENTICATED).await?;
    store.0.close().await;
    Ok(())
}

pub(crate) async fn migrate(directory: &Path, organization: &str, backup: &Path) -> Result<()> {
    let organization = organization.trim();
    ensure!(
        !organization.is_empty()
            && organization.len() <= 200
            && !organization.chars().any(char::is_control),
        "use an organization name with 1 to 200 bytes and no control characters"
    );
    ensure!(!backup.try_exists()?, "choose an unused backup path");
    let options = Store::database_options(directory, false)
        .context("migrate requires an existing trusted hosted database; use scena hosted init for a new volume")?;
    let _lock = lock_volume(directory, true)?;
    require_protected_directory(directory)?;
    let store = Store(super::backend::sqlite(options).await?, Default::default());
    let mode = database_mode(&store.0).await?;
    ensure!(
        mode == "hosted",
        "migrate requires trusted hosted storage, found {mode} storage"
    );
    write_backup(&store.0, backup).await?;
    store.initialize_schema(directory, "hosted").await?;

    let mut tx = store.0.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::raw_sql(
        "ALTER TABLE storage_mode RENAME TO old_storage_mode;
        CREATE TABLE storage_mode (
            id INTEGER PRIMARY KEY CHECK(id = 1),
            mode TEXT NOT NULL CHECK(mode IN ('local', 'hosted', 'authenticated'))
        );
        INSERT INTO storage_mode VALUES (1, 'authenticated');
        DROP TABLE old_storage_mode;",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::raw_sql(SCHEMA).execute(&mut *tx).await?;
    super::admission::migrate_sqlite(&mut tx).await?;
    sqlx::query("DELETE FROM slide_publications")
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE submission_grants SET revoked_at=unixepoch() WHERE revoked_at IS NULL")
        .execute(&mut *tx)
        .await?;
    let organization_id = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO hosted_organizations(id, name) VALUES ($1, $2)")
        .bind(&organization_id)
        .bind(organization)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO hosted_migrated_artifacts(artifact, organization_id)
        SELECT artifact, $1 FROM registrations",
    )
    .bind(&organization_id)
    .execute(&mut *tx)
    .await?;
    // Pending requests from the trusted network must not trigger an agent
    // connected under the new account permissions. Keep their comments.
    sqlx::query("UPDATE threads SET agent_acknowledged=1 WHERE send_to_agent=1")
        .execute(&mut *tx)
        .await?;
    // Anonymous recipients cannot be mapped to a signed-in account. Keep
    // their original queue in the backup and close it without redelivery.
    sqlx::query(
        "UPDATE board_requests SET acknowledged_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE recipient='' AND acknowledged_at IS NULL",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE boards SET org_id=$1 WHERE org_id IS NULL")
        .bind(&organization_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn backup(directory: &Path, destination: &Path) -> Result<()> {
    let path = live_database_path(directory)?;
    let pool = inspect_pool(&path, false).await?;
    hosted_mode(&pool).await?;
    let _lock = lock_volume(directory, false)?;
    write_backup(&pool, destination).await
}

pub(crate) async fn restore(directory: &Path, backup: &Path) -> Result<()> {
    let source = backup_pool(backup).await?;
    let mode = validate_snapshot(&source).await?;
    if directory.try_exists()? {
        require_empty_restore_directory(directory)?;
    }
    let _lock = lock_volume(directory, true)?;
    require_empty_restore_directory(directory)?;
    let target = directory.join(DATABASE);
    let temp = NamedTempFile::new_in(directory)?;
    snapshot(&source, temp.path()).await?;
    source.close().await;
    {
        let staged = SqlitePool::connect_with(
            SqliteConnectOptions::new()
                .filename(temp.path())
                .foreign_keys(true),
        )
        .await?;
        let mut tx = staged.begin_with("BEGIN IMMEDIATE").await?;
        if mode == HostedMode::Authenticated {
            sqlx::raw_sql(
                "UPDATE hosted_credentials SET revoked_at = coalesce(revoked_at, unixepoch());
            DELETE FROM hosted_cli_login;
            DELETE FROM hosted_oidc_login;
            DELETE FROM hosted_bootstrap;",
            )
            .execute(&mut *tx)
            .await?;
        }
        // Older snapshots can predate one or more link and access tables.
        for (table, cleanup) in [
            (
                "hosted_admission_invites",
                "UPDATE hosted_admission_invites SET revoked_at=coalesce(revoked_at,unixepoch())",
            ),
            (
                "invites",
                "UPDATE invites SET revoked_at=coalesce(revoked_at,unixepoch()), session_hash=NULL",
            ),
            (
                "access_invitations",
                "UPDATE access_invitations SET revoked=1 WHERE revoked=0",
            ),
            (
                "board_access_invitations",
                "UPDATE board_access_invitations SET revoked=1 WHERE revoked=0",
            ),
            (
                "access_preview_tickets",
                "DELETE FROM access_preview_tickets",
            ),
            ("mcp_clients", "DELETE FROM mcp_clients"),
            ("access_observations", "DELETE FROM access_observations"),
            ("preview_connections", "DELETE FROM preview_connections"),
            (
                "submission_grants",
                "UPDATE submission_grants SET revoked_at=coalesce(revoked_at,unixepoch())",
            ),
            ("hosted_public_tickets", "DELETE FROM hosted_public_tickets"),
            ("slide_publications", "DELETE FROM slide_publications"),
            (
                "hosted_publications",
                "UPDATE hosted_publications SET withdrawn_at=unixepoch() WHERE withdrawn_at IS NULL",
            ),
        ] {
            let exists: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
            )
            .bind(table)
            .fetch_one(&mut *tx)
            .await?;
            if exists {
                sqlx::query(cleanup).execute(&mut *tx).await?;
            }
        }
        tx.commit().await?;
        staged.close().await;
    }
    inspect_backup(temp.path()).await?;

    standalone(&target)?;
    temp.as_file().sync_all()?;
    temp.persist_noclobber(target)
        .context("installing restored database into a fresh volume")?;
    File::open(directory)?.sync_all()?;
    Ok(())
}

fn require_empty_restore_directory(directory: &Path) -> Result<()> {
    for entry in directory.read_dir()? {
        ensure!(
            entry?.file_name() == "hosted.lock",
            "restore requires a fresh volume; choose an empty data directory"
        );
    }
    Ok(())
}

impl Store {
    pub(crate) fn pool(&self) -> &AnyPool {
        &self.0
    }

    pub(crate) async fn open_protected(directory: &Path) -> Result<Self> {
        Self::hosted_directory(directory)?;
        require_protected_directory(directory)?;
        let pool = super::backend::sqlite(Self::database_options(directory, false).context(
            "initialize the volume with scena hosted init or convert it with scena hosted migrate",
        )?)
        .await?;
        let stored_mode = database_mode(&pool).await?;
        ensure!(
            stored_mode == AUTHENTICATED,
            "refusing to open {stored_mode} storage in authenticated mode; run scena hosted migrate first"
        );
        let mut tx = super::backend::write(&pool).await?;
        super::admission::migrate_sqlite(&mut tx).await?;
        tx.commit().await?;
        Ok(Self(pool, Default::default()))
    }

    pub(crate) async fn issue_bootstrap(&self) -> Result<String> {
        let token = random_token()?;
        let mut tx = super::backend::write(&self.0).await?;
        let bootstrapped: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM hosted_users WHERE instance_admin = 1)",
        )
        .fetch_one(&mut *tx)
        .await?
        .0;
        ensure!(!bootstrapped, "instance administrator is already assigned");
        sqlx::query("INSERT INTO hosted_bootstrap(id, digest, expires_at) VALUES (1, $1, unixepoch() + $2)
            ON CONFLICT(id) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at")
            .bind(digest("bootstrap", &token)).bind(LOGIN_TTL).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(token)
    }

    pub(crate) async fn create_oidc_login(
        &self,
        state: &str,
        browser: &str,
        provider: &str,
        login: &Login,
    ) -> Result<PendingLogin<()>, sqlx::Error> {
        let mut tx = super::backend::write(&self.0).await?;
        sqlx::query("DELETE FROM hosted_oidc_login WHERE expires_at <= unixepoch()")
            .execute(&mut *tx)
            .await?;
        let retry_after: Option<i64> = sqlx::query_scalar(
            "SELECT min(expires_at) - unixepoch() FROM hosted_oidc_login HAVING count(*) >= $1",
        )
        .bind(MAX_PENDING_OIDC)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(retry_after) = retry_after {
            tx.commit().await?;
            return Ok(PendingLogin::AtCapacity {
                retry_after: retry_after.max(1),
            });
        }
        sqlx::query("INSERT INTO hosted_oidc_login(state_digest, browser_digest, provider, nonce, verifier, return_to, cli_flow, expires_at, admission)
            VALUES ($1, $2, $3, $4, $5, $6, $7, unixepoch() + $8, $9)")
            .bind(digest("state", state)).bind(digest("browser-flow", browser)).bind(provider)
            .bind(&login.nonce).bind(&login.verifier).bind(&login.return_to).bind(&login.cli_flow)
            .bind(LOGIN_TTL).bind(&login.admission).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(PendingLogin::Created(()))
    }

    pub(crate) async fn take_oidc_login(
        &self,
        state: &str,
        browser: &str,
        provider: &str,
    ) -> Result<Option<Login>, sqlx::Error> {
        sqlx::query_as("DELETE FROM hosted_oidc_login WHERE state_digest = $1 AND browser_digest = $2 AND provider = $3
            AND expires_at > unixepoch() RETURNING nonce, verifier, return_to, cli_flow, admission")
            .bind(digest("state", state)).bind(digest("browser-flow", browser)).bind(provider)
            .fetch_optional(&self.0).await
    }

    pub(crate) async fn complete_oidc_login(
        &self,
        identity: Identity,
        cli_flow: Option<&str>,
        old_browser_token: Option<&str>,
        provider: &str,
        admission: Option<&str>,
    ) -> Result<Option<CompletedLogin>> {
        let token = random_token()?;
        let mut tx = super::backend::write(&self.0).await?;
        let Some(super::admission::Admission {
            user_id,
            review_claim: claim,
            organization_id,
            workspace,
        }) = super::admission::admit(&mut tx, identity, provider, admission, cli_flow.is_some())
            .await?
        else {
            return Ok(None);
        };
        let mut completion = CompletedLogin {
            browser_token: None,
            cli_redirect: None,
        };
        if let Some(flow) = cli_flow {
            let callback: Option<String> = sqlx::query_scalar(
                "UPDATE hosted_cli_login SET user_id = $1, code_digest = $2, hosted_domain = $3
                WHERE id = $4 AND expires_at > unixepoch() AND user_id IS NULL RETURNING callback",
            )
            .bind(user_id)
            .bind(digest("cli-code", &token))
            .bind(workspace)
            .bind(flow)
            .fetch_optional(&mut *tx)
            .await?;
            let Some(callback) = callback else {
                return Ok(None);
            };
            completion.cli_redirect = Some((callback, token));
        } else {
            let principal = insert_credential(
                &mut tx,
                &user_id,
                CredentialKind::Browser,
                &token,
                BROWSER_TTL,
            )
            .await?;
            super::hosted_access::memberships::join_on_login(
                &mut tx,
                &principal,
                organization_id.as_deref(),
                workspace.as_deref(),
            )
            .await?;
            if let Some((review, invitation)) = claim {
                super::hosted_access::audit(
                    &mut tx,
                    &principal,
                    &review,
                    "invite_claim",
                    &invitation,
                )
                .await?;
            }
            if let Some(old) = old_browser_token {
                sqlx::query(
                    "UPDATE hosted_credentials SET revoked_at = unixepoch()
                    WHERE digest = $1 AND kind = 'browser' AND revoked_at IS NULL",
                )
                .bind(credential_digest(old))
                .execute(&mut *tx)
                .await?;
            }
            completion.browser_token = Some(token);
        }
        tx.commit().await?;
        Ok(Some(completion))
    }

    pub(crate) async fn hosted_principal(
        &self,
        token: &str,
        browser: bool,
    ) -> Result<Option<Principal>, sqlx::Error> {
        if !valid_token(token) {
            return Ok(None);
        }
        let mut principal: Option<Principal> = sqlx::query_as(
            "SELECT id AS credential_id, user_id, kind, expires_at
            FROM hosted_credentials WHERE digest = $1 AND (kind = 'browser') = $2
            AND expires_at > unixepoch() AND revoked_at IS NULL
            AND EXISTS(SELECT 1 FROM hosted_users WHERE id=hosted_credentials.user_id AND disabled=0)",
        )
        .bind(credential_digest(token))
        .bind(browser)
        .fetch_optional(&self.0)
        .await?;
        if browser && let Some(principal) = &mut principal {
            principal.csrf_token = Some(digest("csrf", token));
        }
        Ok(principal)
    }

    pub(crate) async fn hosted_user(&self, id: &str) -> Result<HostedUser, sqlx::Error> {
        sqlx::query_as(
            "SELECT id, email, display_name, instance_admin FROM hosted_users WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&self.0)
        .await
    }

    pub(crate) async fn revoke_credential(&self, id: &str) -> Result<bool, sqlx::Error> {
        let mut tx = super::backend::write(&self.0).await?;
        let result = sqlx::query("UPDATE hosted_credentials SET revoked_at = unixepoch() WHERE id = $1 AND revoked_at IS NULL")
            .bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(result.rows_affected() == 1)
    }

    pub(crate) async fn create_cli_login(
        &self,
        callback: &str,
        challenge: &str,
    ) -> Result<PendingLogin<String>> {
        let flow = random_token()?;
        let mut tx = super::backend::write(&self.0).await?;
        sqlx::query("DELETE FROM hosted_cli_login WHERE expires_at <= unixepoch()")
            .execute(&mut *tx)
            .await?;
        let retry_after: Option<i64> = sqlx::query_scalar(
            "SELECT min(expires_at) - unixepoch() FROM hosted_cli_login HAVING count(*) >= $1",
        )
        .bind(MAX_PENDING_CLI)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(retry_after) = retry_after {
            tx.commit().await?;
            return Ok(PendingLogin::AtCapacity {
                retry_after: retry_after.max(1),
            });
        }
        sqlx::query("INSERT INTO hosted_cli_login(id, callback, challenge, expires_at) VALUES ($1, $2, $3, unixepoch() + $4)")
            .bind(&flow).bind(callback).bind(challenge).bind(LOGIN_TTL).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(PendingLogin::Created(flow))
    }

    pub(crate) async fn cli_login_pending(&self, flow: &str) -> Result<bool, sqlx::Error> {
        sqlx::query_scalar::<_,super::backend::Flag>("SELECT EXISTS(SELECT 1 FROM hosted_cli_login WHERE id = $1 AND expires_at > unixepoch() AND user_id IS NULL)")
            .bind(flow).fetch_one(&self.0).await.map(|v|v.0)
    }

    pub(crate) async fn exchange_cli_login(
        &self,
        flow: &str,
        code: &str,
        verifier: &str,
    ) -> Result<Option<String>> {
        let token = random_token()?;
        let mut tx = super::backend::write(&self.0).await?;
        let user: Option<(String, Option<String>)> = sqlx::query_as(
            "DELETE FROM hosted_cli_login
            WHERE id = $1 AND code_digest = $2 AND challenge = $3 AND expires_at > unixepoch()
            AND EXISTS(SELECT 1 FROM hosted_users WHERE id=hosted_cli_login.user_id AND disabled=0)
            RETURNING user_id,hosted_domain",
        )
        .bind(flow)
        .bind(digest("cli-code", code))
        .bind(cli_challenge(verifier))
        .fetch_optional(&mut *tx)
        .await?;
        let Some((user, workspace)) = user else {
            return Ok(None);
        };
        let principal =
            insert_credential(&mut tx, &user, CredentialKind::Cli, &token, CLI_TTL).await?;
        super::hosted_access::memberships::join_on_login(
            &mut tx,
            &principal,
            None,
            workspace.as_deref(),
        )
        .await?;
        tx.commit().await?;
        Ok(Some(token))
    }
}

async fn insert_credential(
    tx: &mut Transaction<'_, Any>,
    user: &str,
    kind: CredentialKind,
    token: &str,
    ttl: i64,
) -> Result<Principal, sqlx::Error> {
    sqlx::query_as("INSERT INTO hosted_credentials(id, user_id, kind, digest, expires_at) VALUES ($1, $2, $3, $4, unixepoch() + $5)
        RETURNING id AS credential_id,user_id,kind,expires_at")
        .bind(Uuid::new_v4().to_string()).bind(user).bind(kind.name()).bind(credential_digest(token)).bind(ttl)
        .fetch_one(&mut **tx).await
}

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HostedMode {
    Private,
    Authenticated,
}

impl HostedMode {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Private => "Private-network",
            Self::Authenticated => "Authenticated",
        }
    }
}

async fn hosted_mode(pool: &AnyPool) -> Result<HostedMode> {
    match database_mode(pool).await?.as_str() {
        "hosted" => Ok(HostedMode::Private),
        AUTHENTICATED => Ok(HostedMode::Authenticated),
        _ => anyhow::bail!("Use a database with a hosted Scena storage marker."),
    }
}

pub(crate) struct StorageInspection {
    pub(crate) mode: HostedMode,
    pub(crate) integrity: bool,
    pub(crate) foreign_keys: bool,
    pub(crate) administrator: Option<bool>,
}

/// Inspect an existing store without creating a directory, lock file or database.
fn live_database_path(directory: &Path) -> Result<std::path::PathBuf> {
    let metadata = directory
        .symlink_metadata()
        .context("Open an existing data directory as the service user.")?;
    ensure!(
        metadata.is_dir() && metadata.uid() == rustix::process::geteuid().as_raw(),
        "Use an owner-owned data directory and run doctor as the service user."
    );
    require_protected_directory(directory)
        .context("Remove group and other write permissions from the data directory.")?;
    let path = directory.join(DATABASE);
    let metadata = path
        .symlink_metadata()
        .context("Check for reviews.sqlite3 in the data directory.")?;
    ensure!(
        metadata.is_file()
            && metadata.nlink() == 1
            && metadata.mode() & 0o077 == 0
            && metadata.uid() == rustix::process::geteuid().as_raw(),
        "Use an owner-owned private regular reviews.sqlite3 file."
    );
    Ok(path)
}

pub(crate) async fn inspect(directory: &Path) -> Result<StorageInspection> {
    let pool = inspect_pool(&live_database_path(directory)?, false)
        .await
        .context("Open reviews.sqlite3 with read access as the service user.")?;
    let mode = hosted_mode(&pool).await?;
    check_review_schema(&pool).await?;
    let integrity = sqlite_integrity(&pool, "PRAGMA quick_check").await;
    let foreign_keys = sqlite_foreign_keys(&pool).await;
    let administrator = if mode == HostedMode::Authenticated {
        sqlx::query_scalar::<_, super::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM hosted_users WHERE instance_admin = 1)",
        )
        .fetch_one(&pool)
        .await
        .ok()
        .map(|f| f.0)
    } else {
        None
    };
    Ok(StorageInspection {
        mode,
        integrity,
        foreign_keys,
        administrator,
    })
}

async fn backup_pool(path: &Path) -> Result<AnyPool> {
    let metadata = path
        .symlink_metadata()
        .context("Provide a readable Scena SQLite snapshot.")?;
    ensure!(
        metadata.is_file()
            && metadata.nlink() == 1
            && metadata.uid() == rustix::process::geteuid().as_raw()
            && metadata.mode() & 0o077 == 0,
        "Use a private regular backup file."
    );
    standalone(path)?;
    inspect_pool(path, true)
        .await
        .context("Open a standalone snapshot created by scena hosted backup or migrate.")
}

fn standalone(path: &Path) -> Result<()> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut journal = path.as_os_str().to_os_string();
        journal.push(suffix);
        match std::fs::symlink_metadata(journal) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            _ => anyhow::bail!("Use a standalone snapshot without SQLite journal files."),
        }
    }
    Ok(())
}

async fn check_review_schema(pool: &AnyPool) -> Result<()> {
    sqlx::query(
        "SELECT registrations.review, revisions.html, threads.body, replies.body
                 FROM registrations, revisions, threads, replies LIMIT 0",
    )
    .execute(pool)
    .await
    .context("The database lacks the hosted review schema.")?;
    Ok(())
}

pub(crate) async fn inspect_backup(path: &Path) -> Result<HostedMode> {
    let pool = backup_pool(path).await?;
    validate_snapshot(&pool).await
}

async fn validate_snapshot(pool: &AnyPool) -> Result<HostedMode> {
    let mode = hosted_mode(pool).await?;
    check_review_schema(pool).await?;
    if mode == HostedMode::Authenticated {
        sqlx::query(
            "SELECT hosted_credentials.revoked_at, hosted_users.instance_admin
                     FROM hosted_credentials, hosted_users, hosted_cli_login,
                          hosted_oidc_login, hosted_bootstrap LIMIT 0",
        )
        .execute(pool)
        .await
        .context("The snapshot lacks the authentication schema required for restore.")?;
    }
    ensure!(
        sqlite_integrity(pool, "PRAGMA integrity_check").await && sqlite_foreign_keys(pool).await,
        "The snapshot failed SQLite integrity or foreign key checks."
    );
    Ok(mode)
}

async fn inspect_pool(path: &Path, immutable: bool) -> Result<AnyPool, sqlx::Error> {
    super::backend::sqlite(
        SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            .immutable(immutable),
    )
    .await
}

async fn sqlite_integrity(pool: &AnyPool, statement: &'static str) -> bool {
    let result: Result<String, _> = sqlx::query_scalar(statement).fetch_one(pool).await;
    matches!(result.as_deref(), Ok("ok"))
}

async fn sqlite_foreign_keys(pool: &AnyPool) -> bool {
    matches!(
        sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(pool)
            .await,
        Ok(None)
    )
}
