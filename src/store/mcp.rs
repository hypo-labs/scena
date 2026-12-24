//! OAuth grants for the hosted MCP resource. Never store an MCP token as a
//! general Scena bearer credential, even for a CLI-compatible principal.

use super::{
    Store, backend,
    hosted_auth::{Principal, credential_digest, digest, random_token},
};
use anyhow::{Result, ensure};
use serde::Serialize;
use sqlx::AnyConnection;
use uuid::Uuid;

pub(super) const SCHEMA: &str = include_str!("011-mcp.sql");
const MAX_CLIENTS: i64 = 4096;
const ACCESS_TTL: i64 = 3600;
const OFFLINE_TTL: i64 = 30 * 86400;

pub(crate) struct Client {
    pub redirects: Vec<String>,
    pub method: String,
    pub scope: String,
    pub secret_digest: Option<String>,
}

/// A narrower callback policy also revokes existing connections on restart.
pub(crate) async fn enforce_callbacks(store: &Store, callbacks: &[String]) -> Result<()> {
    let mut tx = backend::write(store.pool()).await?;
    let redirects = sqlx::query_scalar::<_, String>("SELECT DISTINCT redirect FROM mcp_grants")
        .fetch_all(&mut *tx)
        .await?;
    for removed in redirects.iter().filter(|uri| !callbacks.contains(uri)) {
        sqlx::query(
            "UPDATE hosted_credentials SET revoked_at=unixepoch() WHERE revoked_at IS NULL
            AND id IN (SELECT credential_id FROM mcp_grants WHERE redirect=$1)",
        )
        .bind(removed)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn register(
    store: &Store,
    redirects: &[String],
    method: &str,
    scope: &str,
) -> Result<(String, Option<String>)> {
    ensure!(!redirects.is_empty(), "missing redirect URI");
    let id = random_token()?;
    let secret = (method != "none").then(random_token).transpose()?;
    let mut tx = backend::write(store.pool()).await?;
    sqlx::query(
        "DELETE FROM mcp_grants WHERE expires_at<=unixepoch() OR credential_id IN
            (SELECT id FROM hosted_credentials WHERE revoked_at IS NOT NULL)",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM mcp_clients WHERE approved=0 AND created_at<=unixepoch()-86400
         AND NOT EXISTS (SELECT 1 FROM mcp_grants g WHERE g.client_id=mcp_clients.id)",
    )
    .execute(&mut *tx)
    .await?;
    let inserted = sqlx::query(
        "INSERT INTO mcp_clients(id,redirects,method,secret_digest,scope)
         SELECT $1,$2,$3,$4,$5 WHERE (SELECT count(*) FROM mcp_clients)<$6",
    )
    .bind(&id)
    .bind(serde_json::to_string(redirects)?)
    .bind(method)
    .bind(secret.as_deref().map(credential_digest))
    .bind(scope)
    .bind(MAX_CLIENTS)
    .execute(&mut *tx)
    .await?;
    ensure!(
        inserted.rows_affected() == 1,
        "MCP client registration limit reached"
    );
    tx.commit().await?;
    Ok((id, secret))
}

pub(crate) async fn client(store: &Store, id: &str) -> Result<Option<Client>> {
    let row: Option<(String, String, String, Option<String>)> =
        sqlx::query_as("SELECT redirects,scope,method,secret_digest FROM mcp_clients WHERE id=$1")
            .bind(id)
            .fetch_optional(store.pool())
            .await?;
    row.map(|(redirects, scope, method, secret_digest)| {
        Ok(Client {
            redirects: serde_json::from_str(&redirects)?,
            method,
            scope,
            secret_digest,
        })
    })
    .transpose()
}

#[derive(Serialize)]
pub(crate) struct Tokens {
    pub access_token: String,
    pub token_type: &'static str,
    pub expires_in: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    pub scope: String,
}

impl Tokens {
    fn new(scope: &str, remaining: i64) -> Result<Self> {
        let offline = scope
            .split_ascii_whitespace()
            .any(|s| s == "offline_access");
        Ok(Self {
            access_token: random_token()?,
            token_type: "Bearer",
            expires_in: ACCESS_TTL.min(remaining),
            refresh_token: offline.then(random_token).transpose()?,
            scope: scope.into(),
        })
    }

    async fn save_refresh(&self, conn: &mut AnyConnection, id: &str) -> Result<()> {
        if let Some(refresh) = &self.refresh_token {
            sqlx::query("INSERT INTO mcp_refresh_tokens(digest,credential_id) VALUES($1,$2)")
                .bind(digest("mcp-refresh", refresh))
                .bind(id)
                .execute(conn)
                .await?;
        }
        Ok(())
    }
}

async fn browser_active(conn: &mut AnyConnection, principal: &Principal) -> Result<bool> {
    Ok(sqlx::query_scalar::<_, backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM hosted_credentials c JOIN hosted_users u ON c.user_id=u.id
        WHERE c.id=$1 AND u.id=$2 AND c.kind='browser' AND c.revoked_at IS NULL
        AND c.expires_at>unixepoch() AND u.disabled=0)",
    )
    .bind(&principal.credential_id)
    .bind(&principal.user_id)
    .fetch_one(conn)
    .await?
    .0)
}

/// Called only after the service has consumed the one-use authorization code.
pub(crate) async fn redeem(
    store: &Store,
    principal: &Principal,
    client_id: &str,
    resource: &str,
    scope: &str,
    redirect: &str,
) -> Result<Option<Tokens>> {
    let mut tx = backend::write(store.pool()).await?;
    if !browser_active(&mut tx, principal).await? {
        return Ok(None);
    }
    let redirects: Option<String> =
        sqlx::query_scalar("UPDATE mcp_clients SET approved=1 WHERE id=$1 RETURNING redirects")
            .bind(client_id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some(redirects) = redirects else {
        return Ok(None);
    };
    if !serde_json::from_str::<Vec<String>>(&redirects)?
        .iter()
        .any(|r| r == redirect)
    {
        return Ok(None);
    }
    let tokens = Tokens::new(scope, ACCESS_TTL)?;
    let id = Uuid::new_v4().to_string();
    // A non-hex marker cannot match a hosted bearer digest. Use the ordinary
    // credential row for transactional access checks and admin revocation.
    sqlx::query(
        "INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at)
         VALUES($1,$2,'cli',$3,unixepoch()+$4)",
    )
    .bind(&id)
    .bind(&principal.user_id)
    .bind(format!("mcp:{id}"))
    .bind(ACCESS_TTL)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO mcp_grants(credential_id,client_id,resource,scope,redirect,access_digest,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,unixepoch()+$7)",
    )
    .bind(&id)
    .bind(client_id)
    .bind(resource)
    .bind(scope)
    .bind(redirect)
    .bind(digest("mcp-access", &tokens.access_token))
    .bind(if tokens.refresh_token.is_some() { OFFLINE_TTL } else { ACCESS_TTL })
    .execute(&mut *tx)
    .await?;
    tokens.save_refresh(&mut tx, &id).await?;
    tx.commit().await?;
    Ok(Some(tokens))
}

pub(crate) async fn refresh(
    store: &Store,
    client: &str,
    resource: &str,
    token: &str,
    requested_scope: Option<&str>,
) -> Result<Option<Tokens>> {
    let refresh_digest = digest("mcp-refresh", token);
    let mut tx = backend::write(store.pool()).await?;
    let grant: Option<(String, String, i64, i64)> = sqlx::query_as(
        "SELECT c.id,g.scope,g.expires_at-unixepoch(),t.spent FROM mcp_refresh_tokens t
         JOIN mcp_grants g ON t.credential_id=g.credential_id
         JOIN hosted_credentials c ON c.id=g.credential_id
         JOIN hosted_users u ON u.id=c.user_id
         WHERE t.digest=$1 AND g.client_id=$2 AND g.resource=$3 AND g.expires_at>unixepoch()
           AND c.revoked_at IS NULL AND u.disabled=0",
    )
    .bind(&refresh_digest)
    .bind(client)
    .bind(resource)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((id, scope, remaining, spent)) = grant else {
        return Ok(None);
    };
    if spent != 0 {
        sqlx::query("UPDATE hosted_credentials SET revoked_at=unixepoch() WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(None);
    }
    if requested_scope.is_some_and(|s| s != scope) {
        return Ok(None);
    }
    let tokens = Tokens::new(&scope, remaining)?;
    sqlx::query("UPDATE mcp_refresh_tokens SET spent=1 WHERE digest=$1")
        .bind(refresh_digest)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE hosted_credentials SET expires_at=unixepoch()+$1 WHERE id=$2")
        .bind(tokens.expires_in)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE mcp_grants SET access_digest=$1 WHERE credential_id=$2")
        .bind(digest("mcp-access", &tokens.access_token))
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tokens.save_refresh(&mut tx, &id).await?;
    tx.commit().await?;
    Ok(Some(tokens))
}

pub(crate) async fn revoke(store: &Store, client: &str, token: &str) -> Result<()> {
    let mut tx = backend::write(store.pool()).await?;
    sqlx::query(
        "UPDATE hosted_credentials SET revoked_at=unixepoch() WHERE revoked_at IS NULL AND id IN
         (SELECT credential_id FROM mcp_grants WHERE client_id=$1 AND
          (access_digest=$2 OR credential_id IN
            (SELECT credential_id FROM mcp_refresh_tokens WHERE digest=$3)))",
    )
    .bind(client)
    .bind(digest("mcp-access", token))
    .bind(digest("mcp-refresh", token))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn authenticate(
    store: &Store,
    resource: &str,
    token: &str,
) -> Result<Option<(Principal, String)>> {
    #[derive(sqlx::FromRow)]
    struct Access {
        #[sqlx(flatten)]
        principal: Principal,
        scope: String,
    }
    let access: Option<Access> = sqlx::query_as(
        "SELECT c.id AS credential_id,c.user_id,c.kind,c.expires_at,g.scope
         FROM mcp_grants g JOIN hosted_credentials c ON c.id=g.credential_id
         JOIN hosted_users u ON u.id=c.user_id
         WHERE g.resource=$1 AND g.access_digest=$2 AND g.expires_at>unixepoch()
         AND c.expires_at>unixepoch() AND c.revoked_at IS NULL AND u.disabled=0",
    )
    .bind(resource)
    .bind(digest("mcp-access", token))
    .fetch_optional(store.pool())
    .await?;
    Ok(access.map(|a| (a.principal, a.scope)))
}

pub(crate) async fn connections(
    store: &Store,
    principal: &Principal,
) -> Result<Vec<(String, String, String)>> {
    let mut tx = store.pool().begin().await?;
    ensure!(
        browser_active(&mut tx, principal).await?,
        "inactive browser"
    );
    let rows = sqlx::query_as(
        "SELECT c.id,g.redirect,g.scope FROM mcp_grants g
         JOIN hosted_credentials c ON c.id=g.credential_id
         WHERE c.user_id=$1 AND c.revoked_at IS NULL AND g.expires_at>unixepoch()
         ORDER BY g.expires_at DESC,c.id",
    )
    .bind(&principal.user_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(rows)
}

pub(crate) async fn disconnect(store: &Store, principal: &Principal, id: &str) -> Result<()> {
    let mut tx = backend::write(store.pool()).await?;
    ensure!(
        browser_active(&mut tx, principal).await?,
        "inactive browser"
    );
    sqlx::query(
        "UPDATE hosted_credentials SET revoked_at=unixepoch()
         WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL
         AND EXISTS (SELECT 1 FROM mcp_grants WHERE credential_id=$1)",
    )
    .bind(id)
    .bind(&principal.user_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
