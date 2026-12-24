use super::{Action, Database, Fixture, account, authorize, hosted_auth};
use crate::store::mcp::*;
use anyhow::Result;

const RESOURCE: &str = "https://scena.example/mcp";
const REDIRECT: &str = "https://client.example/redirect";
const OFFLINE: &str = "scena:read offline_access";

#[tokio::test]
async fn registration_and_consent_are_bound_to_browser_and_redirect() -> Result<()> {
    let f = Fixture::new().await;
    let s = &f.store;
    let redirects = vec!["https://client.example/other".into(), REDIRECT.into()];
    let (id, secret) = register(s, &redirects, "client_secret_basic", OFFLINE).await?;
    let saved = client(s, &id).await?.unwrap();
    assert_eq!(saved.method, "client_secret_basic");
    assert_eq!(saved.redirects, redirects);
    assert_eq!(
        saved.secret_digest.unwrap(),
        hosted_auth::credential_digest(&secret.unwrap())
    );
    assert!(
        redeem(s, &f.owner, &id, RESOURCE, "scena:read", "other")
            .await?
            .is_none()
    );
    let tokens = redeem(s, &f.owner, &id, RESOURCE, "scena:read", REDIRECT)
        .await?
        .unwrap();
    assert!(tokens.refresh_token.is_none());
    assert!(
        serde_json::to_value(&tokens)?
            .get("refresh_token")
            .is_none()
    );
    let (p, scope) = authenticate(s, RESOURCE, &tokens.access_token)
        .await?
        .unwrap();
    assert_eq!(p.user_id, f.owner.user_id);
    assert_eq!(scope, "scena:read");
    assert!(
        s.hosted_principal(&tokens.access_token, false)
            .await?
            .is_none()
    );
    assert!(
        authenticate(s, "other", &tokens.access_token)
            .await?
            .is_none()
    );
    assert!(
        redeem(s, &p, &id, RESOURCE, "scena:read", REDIRECT)
            .await?
            .is_none()
    );
    let mut tx = s.access_tx().await?;
    authorize(&mut tx, &p, &f.id, Action::View).await?;
    tx.commit().await?;

    assert_eq!(
        connections(s, &f.owner).await?,
        vec![(p.credential_id.clone(), REDIRECT.into(), scope)]
    );
    assert!(connections(s, &f.member).await?.is_empty());
    disconnect(s, &f.member, &p.credential_id).await?;
    disconnect(s, &f.owner, &f.owner.credential_id).await?;
    assert!(
        authenticate(s, RESOURCE, &tokens.access_token)
            .await?
            .is_some()
    );
    disconnect(s, &f.owner, &p.credential_id).await?;
    assert!(
        authenticate(s, RESOURCE, &tokens.access_token)
            .await?
            .is_none()
    );
    assert!(connections(s, &f.owner).await?.is_empty());
    sqlx::query("UPDATE mcp_clients SET created_at=unixepoch()-90000")
        .execute(s.pool())
        .await?;
    register(s, &redirects, "none", OFFLINE).await?;
    let again = redeem(s, &f.owner, &id, RESOURCE, "scena:read", REDIRECT)
        .await?
        .unwrap();
    enforce_callbacks(s, &redirects).await?;
    assert!(
        authenticate(s, RESOURCE, &again.access_token)
            .await?
            .is_some()
    );
    enforce_callbacks(s, &[]).await?;
    assert!(
        authenticate(s, RESOURCE, &again.access_token)
            .await?
            .is_none()
    );
    s.revoke_credential(&f.owner.credential_id).await?;
    assert!(
        redeem(s, &f.owner, &id, RESOURCE, "scena:read", REDIRECT)
            .await?
            .is_none()
    );
    Ok(())
}

#[tokio::test]
async fn offline_rotation_survives_restart_and_replay_revokes_the_family() -> Result<()> {
    let (db, store) = Database::new().await;
    let owner = account(&store, "owner", true).await;
    let (id, secret) = register(&store, &[REDIRECT.into()], "none", OFFLINE).await?;
    assert!(secret.is_none());
    let first = redeem(&store, &owner, &id, RESOURCE, OFFLINE, REDIRECT)
        .await?
        .unwrap();
    let token = first.refresh_token.as_deref().unwrap();
    store.pool().close().await;
    let store = db.open().await;
    let s = &store;
    let (p, _) = authenticate(s, RESOURCE, &first.access_token)
        .await?
        .unwrap();
    assert!(authenticate(s, RESOURCE, token).await?.is_none());
    assert!(refresh(s, &id, "other", token, None).await?.is_none());
    assert!(refresh(s, "other", RESOURCE, token, None).await?.is_none());
    revoke(s, "other", token).await?;
    sqlx::query("UPDATE hosted_credentials SET expires_at=unixepoch() WHERE id=$1")
        .bind(&p.credential_id)
        .execute(s.pool())
        .await?;
    assert!(
        authenticate(s, RESOURCE, &first.access_token)
            .await?
            .is_none()
    );
    assert!(
        refresh(
            s,
            &id,
            RESOURCE,
            token,
            Some("scena:read scena:write offline_access")
        )
        .await?
        .is_none()
    );
    let next = refresh(s, &id, RESOURCE, token, Some(OFFLINE))
        .await?
        .unwrap();
    assert_eq!(next.scope, OFFLINE);
    assert_ne!(first.refresh_token, next.refresh_token);
    assert!(
        authenticate(s, RESOURCE, &first.access_token)
            .await?
            .is_none()
    );
    assert!(
        authenticate(s, RESOURCE, &next.access_token)
            .await?
            .is_some()
    );
    assert!(refresh(s, &id, RESOURCE, token, None).await?.is_none());
    assert!(
        authenticate(s, RESOURCE, &next.access_token)
            .await?
            .is_none()
    );
    assert!(
        refresh(s, &id, RESOURCE, &next.refresh_token.unwrap(), None)
            .await?
            .is_none()
    );
    Ok(())
}

#[tokio::test]
async fn revocation_and_absolute_expiration_block_access_and_renewal() -> Result<()> {
    let (_db, store) = Database::new().await;
    let s = &store;
    let owner = account(s, "owner", true).await;
    let (id, _) = register(s, &[REDIRECT.into()], "client_secret_post", OFFLINE).await?;
    for cause in ["access", "refresh", "admin", "deadline", "disabled"] {
        let tokens = redeem(s, &owner, &id, RESOURCE, OFFLINE, REDIRECT)
            .await?
            .unwrap();
        let access = &tokens.access_token;
        let renewal = tokens.refresh_token.as_deref().unwrap();
        let (p, _) = authenticate(s, RESOURCE, access).await?.unwrap();
        match cause {
            "access" => revoke(s, &id, access).await?,
            "refresh" => revoke(s, &id, renewal).await?,
            "admin" => assert!(s.revoke_credential(&p.credential_id).await?),
            "deadline" => {
                sqlx::query("UPDATE mcp_grants SET expires_at=unixepoch() WHERE credential_id=$1")
                    .bind(&p.credential_id)
                    .execute(s.pool())
                    .await?;
            }
            "disabled" => {
                sqlx::query("UPDATE hosted_users SET disabled=1 WHERE id=$1")
                    .bind(&owner.user_id)
                    .execute(s.pool())
                    .await?;
            }
            _ => unreachable!(),
        }
        assert!(
            authenticate(s, RESOURCE, access).await?.is_none(),
            "{cause}"
        );
        assert!(
            refresh(s, &id, RESOURCE, renewal, None).await?.is_none(),
            "{cause}"
        );
    }
    Ok(())
}

#[tokio::test]
async fn sqlite_restore_removes_clients_and_offline_grants() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let volume = dir.path().join("volume");
    let snapshot = dir.path().join("backup");
    let restored = dir.path().join("restored");
    hosted_auth::init(&volume).await?;
    let s = crate::store::Store::open_protected(&volume).await?;
    let owner = account(&s, "owner", true).await;
    let (id, _) = register(&s, &[REDIRECT.into()], "client_secret_basic", OFFLINE).await?;
    let tokens = redeem(&s, &owner, &id, RESOURCE, OFFLINE, REDIRECT)
        .await?
        .unwrap();
    hosted_auth::backup(&volume, &snapshot).await?;
    hosted_auth::restore(&restored, &snapshot).await?;
    let restored = crate::store::Store::open_protected(&restored).await?;
    assert!(client(&restored, &id).await?.is_none());
    assert!(
        authenticate(&restored, RESOURCE, &tokens.access_token)
            .await?
            .is_none()
    );
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM mcp_refresh_tokens")
        .fetch_one(restored.pool())
        .await?;
    assert_eq!(count, 0);
    Ok(())
}
