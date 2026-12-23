use super::*;

#[tokio::test]
async fn admission_rejects_stale_administrator_actions() {
    use crate::store::admission::MemberStatus;
    let (_db, store) = Database::new().await;
    let first = account(&store, "first-admin", true).await;
    let second = account(&store, "second-admin", true).await;
    let member = account(&store, "member", false).await;
    let status = |admin, disabled| MemberStatus { admin, disabled };
    store
        .admission_member(
            &first,
            &member.user_id,
            status(false, false),
            status(false, true),
        )
        .await
        .unwrap();
    assert!(matches!(
        store
            .admission_member(
                &second,
                &member.user_id,
                status(false, false),
                status(true, false)
            )
            .await,
        Err(StoreError::LifecycleChanged)
    ));
    store
        .admission_member(
            &first,
            &member.user_id,
            status(false, true),
            status(true, true),
        )
        .await
        .unwrap();
    assert!(matches!(
        store
            .admission_member(
                &second,
                &member.user_id,
                status(false, true),
                status(false, false)
            )
            .await,
        Err(StoreError::LifecycleChanged)
    ));
    let overview = store.admission_overview(&second).await.unwrap();
    let member = overview
        .people
        .iter()
        .find(|person| person.id == member.user_id)
        .unwrap();
    assert!(member.disabled && member.admin);
}

#[tokio::test]
async fn admission_policy_fingerprint_scales_and_detects_stale_impact() {
    use crate::store::admission::Policy;
    let (_db, store) = Database::new().await;
    let admin = account(&store, "admin", true).await;
    let initial = store.admission_overview(&admin).await.unwrap();
    store
        .admission_policy(
            &admin,
            Policy {
                mode: "domain".into(),
                domain: Some("example.org".into()),
            },
            &initial.impact,
        )
        .await
        .unwrap();
    let empty = store.admission_overview(&admin).await.unwrap();
    let mut tx = store.access_tx().await.unwrap();
    for _ in 0..120 {
        let id = Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO hosted_users(id,issuer,subject,display_name,admission_source) VALUES($1,'https://accounts.google.com',$1,$1,'domain')")
            .bind(id).execute(&mut *tx).await.unwrap();
    }
    tx.commit().await.unwrap();
    let closed = || Policy {
        mode: "invite".into(),
        domain: None,
    };
    assert!(matches!(
        store
            .admission_policy(&admin, closed(), &empty.impact)
            .await,
        Err(StoreError::LifecycleChanged)
    ));
    assert!(matches!(
        store
            .admission_policy(&admin, closed(), &initial.impact)
            .await,
        Err(StoreError::LifecycleChanged)
    ));
    let overview = store.admission_overview(&admin).await.unwrap();
    assert_eq!(overview.impact.len(), 64);
    assert_eq!(
        overview
            .people
            .iter()
            .filter(|person| person.admission_source == "domain" && !person.disabled)
            .count(),
        120
    );
    store
        .admission_policy(&admin, closed(), &overview.impact)
        .await
        .unwrap();
    let overview = store.admission_overview(&admin).await.unwrap();
    assert_eq!(
        overview
            .people
            .iter()
            .filter(|person| person.admission_source == "domain" && person.disabled)
            .count(),
        120
    );
}

#[tokio::test]
async fn hosted_admission_enforces_bootstrap_invites_and_policy_on_both_backends() {
    use crate::store::admission::{MemberStatus, Policy, bootstrap_proof, invite_proof};
    use hosted_auth::Identity;
    let (_db, store) = Database::new().await;
    let identity = |subject: &str, email: Option<&str>, issuer: &str, hd: Option<&str>| Identity {
        issuer: issuer.into(),
        subject: subject.into(),
        email: email.map(str::to_owned),
        display_name: subject.into(),
        hosted_domain: hd.map(str::to_owned),
    };
    let status = |admin, disabled| MemberStatus { admin, disabled };
    let google = "https://accounts.google.com";
    let admin_identity = || identity("admin", Some("admin@example.org"), google, None);
    assert!(
        store
            .complete_oidc_login(admin_identity(), None, None, "google", None)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM hosted_users")
            .fetch_one(store.pool())
            .await
            .unwrap(),
        0
    );
    let bootstrap = bootstrap_proof(&store.issue_bootstrap().await.unwrap());
    let completed = store
        .complete_oidc_login(admin_identity(), None, None, "google", Some(&bootstrap))
        .await
        .unwrap()
        .unwrap();
    let token = completed.browser_token.unwrap();
    let admin = store.hosted_principal(&token, true).await.unwrap().unwrap();
    assert!(
        store
            .complete_oidc_login(admin_identity(), None, None, "google", Some(&bootstrap))
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .admission_member(
                &admin,
                &admin.user_id,
                status(true, false),
                status(true, true)
            )
            .await
            .is_err()
    );
    assert!(
        store
            .admission_member(
                &admin,
                &admin.user_id,
                status(true, false),
                status(false, false)
            )
            .await
            .is_err()
    );
    let invite = store
        .admission_invite(&admin, "LiA@example.org", "google", google, None)
        .await
        .unwrap();
    let proof = invite_proof(&invite);
    for (provider, person) in [
        (
            "other",
            identity("lia", Some("lia@example.org"), google, None),
        ),
        (
            "google",
            identity("lia", Some("wrong@example.org"), google, None),
        ),
        ("google", identity("lia", None, google, None)),
        (
            "google",
            identity(
                "lia",
                Some("lia@example.org"),
                "https://fake.example.org",
                None,
            ),
        ),
    ] {
        assert!(
            store
                .complete_oidc_login(person, None, None, provider, Some(&proof))
                .await
                .unwrap()
                .is_none()
        );
    }
    let lia_identity = || identity("lia", Some("lia@example.org"), google, None);
    let (a, b) = tokio::join!(
        store.complete_oidc_login(lia_identity(), None, None, "google", Some(&proof)),
        store.complete_oidc_login(lia_identity(), None, None, "google", Some(&proof))
    );
    let mut accepted = [a.unwrap(), b.unwrap()].into_iter().flatten();
    let lia_token = accepted.next().unwrap().browser_token.unwrap();
    assert!(accepted.next().is_none());
    let lia = store
        .hosted_principal(&lia_token, true)
        .await
        .unwrap()
        .unwrap();
    assert!(store.admission_overview(&lia).await.is_err());
    let mut tx = store.access_tx().await.unwrap();
    assert!(list(&mut tx, &lia).await.unwrap().is_empty());
    tx.commit().await.unwrap();
    let revoked = store
        .admission_invite(&admin, "new@example.org", "google", google, None)
        .await
        .unwrap();
    let overview = store.admission_overview(&admin).await.unwrap();
    let id = &overview
        .invitations
        .iter()
        .find(|i| i.email == "new@example.org")
        .unwrap()
        .id;
    store.admission_revoke_invite(&admin, id).await.unwrap();
    assert!(
        store
            .complete_oidc_login(
                identity("new", Some("new@example.org"), google, None),
                None,
                None,
                "google",
                Some(&invite_proof(&revoked))
            )
            .await
            .unwrap()
            .is_none()
    );
    let expired = store
        .admission_invite(&admin, "expired@example.org", "google", google, None)
        .await
        .unwrap();
    sqlx::query("UPDATE hosted_admission_invites SET expires_at=unixepoch() WHERE email='expired@example.org'").execute(store.pool()).await.unwrap();
    assert!(
        store
            .complete_oidc_login(
                identity("expired", Some("expired@example.org"), google, None),
                None,
                None,
                "google",
                Some(&invite_proof(&expired))
            )
            .await
            .unwrap()
            .is_none()
    );
    store
        .admission_policy(
            &admin,
            Policy {
                mode: "domain".into(),
                domain: Some("team.example.org".into()),
            },
            &store.admission_overview(&admin).await.unwrap().impact,
        )
        .await
        .unwrap();
    for (issuer, hd) in [
        (google, None),
        (google, Some("sub.team.example.org")),
        ("https://fake.example.org", Some("team.example.org")),
    ] {
        assert!(
            store
                .complete_oidc_login(
                    identity("domain", Some("person@team.example.org"), issuer, hd),
                    None,
                    None,
                    "google",
                    None
                )
                .await
                .unwrap()
                .is_none()
        );
    }
    let managed = || {
        identity(
            "domain",
            Some("person@team.example.org"),
            google,
            Some("team.example.org"),
        )
    };
    let managed_token = store
        .complete_oidc_login(managed(), None, None, "google", None)
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    let managed_user = store
        .hosted_principal(&managed_token, true)
        .await
        .unwrap()
        .unwrap();
    let verifier = hosted_auth::random_token().unwrap();
    let hosted_auth::PendingLogin::Created(flow) = store
        .create_cli_login("http://localhost", &hosted_auth::cli_challenge(&verifier))
        .await
        .unwrap()
    else {
        panic!("CLI flow")
    };
    let code = store
        .complete_oidc_login(managed(), Some(&flow), None, "google", None)
        .await
        .unwrap()
        .unwrap()
        .cli_redirect
        .unwrap()
        .1;
    let hosted_auth::PendingLogin::Created(exchange_flow) = store
        .create_cli_login("http://localhost", &hosted_auth::cli_challenge(&verifier))
        .await
        .unwrap()
    else {
        panic!("CLI flow")
    };
    let exchange_code = store
        .complete_oidc_login(managed(), Some(&exchange_flow), None, "google", None)
        .await
        .unwrap()
        .unwrap()
        .cli_redirect
        .unwrap()
        .1;
    let cli_token = store
        .exchange_cli_login(&exchange_flow, &exchange_code, &verifier)
        .await
        .unwrap()
        .unwrap();
    let automation = hosted_auth::random_token().unwrap();
    sqlx::query("INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES($1,$2,'automation',$3,unixepoch()+3600)")
        .bind(Uuid::new_v4().to_string()).bind(&managed_user.user_id).bind(hosted_auth::credential_digest(&automation)).execute(store.pool()).await.unwrap();
    store
        .admission_policy(
            &admin,
            Policy {
                mode: "open".into(),
                domain: None,
            },
            &store.admission_overview(&admin).await.unwrap().impact,
        )
        .await
        .unwrap();
    assert!(
        store
            .hosted_principal(&managed_token, true)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .hosted_principal(&cli_token, false)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .hosted_principal(&automation, false)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .exchange_cli_login(&flow, &code, &verifier)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .complete_oidc_login(managed(), None, None, "google", None)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .complete_oidc_login(
                identity("open", None, google, None),
                None,
                None,
                "google",
                None
            )
            .await
            .unwrap()
            .is_some()
    );
    store
        .admission_member(
            &admin,
            &managed_user.user_id,
            status(false, true),
            status(false, false),
        )
        .await
        .unwrap();
    assert!(
        store
            .complete_oidc_login(managed(), None, None, "google", None)
            .await
            .unwrap()
            .is_some()
    );
    store
        .admission_member(
            &admin,
            &lia.user_id,
            status(false, false),
            status(false, true),
        )
        .await
        .unwrap();
    assert!(
        store
            .hosted_principal(&lia_token, true)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .complete_oidc_login(lia_identity(), None, None, "google", None)
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn administrator_review_invites_grant_admission_and_review_access() {
    let fixture = Fixture::new().await;
    let store = &fixture.store;
    let issuer = "https://issuer.test";
    let identity = || hosted_auth::Identity {
        issuer: issuer.into(),
        subject: "new".into(),
        email: Some("new@example.org".into()),
        display_name: "New".into(),
        hosted_domain: None,
    };
    let result = store
        .admission_review_invite(
            &fixture.member,
            "new@example.org",
            "local",
            issuer,
            &fixture.id,
            ArtifactRole::Commenter,
        )
        .await;
    assert!(result.is_err());
    let token = store
        .admission_review_invite(
            &fixture.owner,
            "new@example.org",
            "local",
            issuer,
            &fixture.id,
            ArtifactRole::Commenter,
        )
        .await
        .unwrap();
    let overview = store.admission_overview(&fixture.owner).await.unwrap();
    let id = &overview.invitations[0].id;
    let review_invite: String =
        sqlx::query_scalar("SELECT review_invitation FROM hosted_admission_invites WHERE id=$1")
            .bind(id)
            .fetch_one(store.pool())
            .await
            .unwrap();
    let proof = crate::store::admission::invite_proof(&token);
    let session = store
        .complete_oidc_login(identity(), None, None, "local", Some(&proof))
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    let new = store
        .hosted_principal(&session, true)
        .await
        .unwrap()
        .unwrap();
    let mut tx = store.access_tx().await.unwrap();
    assert!(
        authorize(&mut tx, &new, &fixture.id, Action::Comment)
            .await
            .is_ok()
    );
    assert!(
        authorize(&mut tx, &new, &fixture.id, Action::Manage)
            .await
            .is_err()
    );
    let audit: (String, String, String) = sqlx::query_as("SELECT actor,credential,subject FROM access_audit WHERE resource=$1 AND event='invite_claim'")
        .bind(&fixture.id).fetch_one(&mut *tx).await.unwrap();
    assert_eq!(audit, (new.user_id, new.credential_id, review_invite));
    tx.commit().await.unwrap();

    store
        .admission_review_invite(
            &fixture.owner,
            "revoked@example.org",
            "local",
            issuer,
            &fixture.id,
            ArtifactRole::Viewer,
        )
        .await
        .unwrap();
    let overview = store.admission_overview(&fixture.owner).await.unwrap();
    let revoked = overview
        .invitations
        .iter()
        .find(|invitation| invitation.email == "revoked@example.org")
        .unwrap();
    let review_invite: String =
        sqlx::query_scalar("SELECT review_invitation FROM hosted_admission_invites WHERE id=$1")
            .bind(&revoked.id)
            .fetch_one(store.pool())
            .await
            .unwrap();
    store
        .admission_revoke_invite(&fixture.owner, &revoked.id)
        .await
        .unwrap();
    store
        .admission_revoke_invite(&fixture.owner, &revoked.id)
        .await
        .unwrap();
    let audit: Vec<(String, String, String)> = sqlx::query_as("SELECT actor,credential,subject FROM access_audit WHERE resource=$1 AND event='invite_revoke'")
        .bind(&fixture.id).fetch_all(store.pool()).await.unwrap();
    assert_eq!(
        audit,
        vec![(
            fixture.owner.user_id,
            fixture.owner.credential_id,
            review_invite
        )]
    );
}

#[tokio::test]
async fn hosted_admission_migration_preserves_existing_accounts() {
    let (database, store) = Database::new().await;
    let prior = account(&store, "legacy", false).await;
    membership::downgrade(&database, &store).await;
    match &database {
        Database::Postgres(_) => {
            sqlx::raw_sql(
                "DROP TABLE hosted_admission_invites,hosted_admission_policy;
                ALTER TABLE hosted_users DROP COLUMN admission_source,DROP COLUMN disabled;
                ALTER TABLE hosted_oidc_login DROP COLUMN admission;
                UPDATE scena_schema SET version=7;",
            )
            .execute(store.pool())
            .await
            .unwrap();
        }
        Database::Sqlite(_) => {
            sqlx::raw_sql(
                "DROP TABLE hosted_admission_invites; DROP TABLE hosted_admission_policy;
                ALTER TABLE hosted_users DROP COLUMN admission_source;
                ALTER TABLE hosted_users DROP COLUMN disabled;
                ALTER TABLE hosted_oidc_login DROP COLUMN admission;",
            )
            .execute(store.pool())
            .await
            .unwrap();
        }
    }
    store.pool().close().await;
    let upgraded = database.open().await;
    let identity = |subject: &str| hosted_auth::Identity {
        issuer: "local".into(),
        subject: subject.into(),
        email: Some(format!("{subject}@example.org")),
        display_name: subject.into(),
        hosted_domain: None,
    };
    let existing = upgraded
        .complete_oidc_login(identity("legacy"), None, None, "local", None)
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    assert_eq!(
        upgraded
            .hosted_principal(&existing, true)
            .await
            .unwrap()
            .unwrap()
            .user_id,
        prior.user_id
    );
    assert!(
        upgraded
            .complete_oidc_login(identity("new"), None, None, "local", None)
            .await
            .unwrap()
            .is_none()
    );
}
