use super::*;
use crate::{portable, store::Actor};

fn identity(issuer: &str, subject: &str) -> Identity {
    Identity {
        issuer: issuer.to_owned(),
        subject: subject.to_owned(),
        email: Some("reviewer@example.test".to_owned()),
        display_name: "Fixture reviewer".to_owned(),
        hosted_domain: None,
    }
}

fn created<T>(result: PendingLogin<T>) -> T {
    match result {
        PendingLogin::Created(value) => value,
        PendingLogin::AtCapacity { .. } => panic!("the test login is within capacity"),
    }
}

async fn sign_in(store: &Store, issuer: &str, subject: &str) -> (String, Principal) {
    sqlx::query("INSERT INTO hosted_users(id,issuer,subject,display_name) VALUES($1,$2,$3,'Fixture') ON CONFLICT(issuer,subject) DO NOTHING")
        .bind(Uuid::new_v4().to_string()).bind(issuer).bind(subject).execute(store.pool()).await.unwrap();
    let credential = store
        .complete_oidc_login(identity(issuer, subject), None, None, "local", None)
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    let principal = store
        .hosted_principal(&credential, true)
        .await
        .unwrap()
        .unwrap();
    (credential, principal)
}

#[tokio::test]
async fn login_state_binds_browser_and_provider_and_can_only_be_consumed_once() {
    let directory = tempfile::tempdir().unwrap();
    init(directory.path()).await.unwrap();
    let store = Store::open_protected(directory.path()).await.unwrap();
    let login = Login {
        nonce: "nonce".to_owned(),
        verifier: "verifier".to_owned(),
        return_to: "/reviews/existing?panel=discussion".to_owned(),
        cli_flow: None,
        admission: None,
    };
    store
        .create_oidc_login("state", "first browser", "local", &login)
        .await
        .unwrap();
    for (state, browser, provider) in [
        ("wrong state", "first browser", "local"),
        ("state", "other browser", "local"),
        ("state", "first browser", "other"),
    ] {
        assert!(
            store
                .take_oidc_login(state, browser, provider)
                .await
                .unwrap()
                .is_none()
        );
    }
    let (a, b) = tokio::join!(
        store.take_oidc_login("state", "first browser", "local"),
        store.take_oidc_login("state", "first browser", "local")
    );
    let mut successes = [a.unwrap(), b.unwrap()].into_iter().flatten();
    let consumed = successes.next().expect("one callback consumed the state");
    assert!(successes.next().is_none());
    assert_eq!(consumed.return_to, login.return_to);
    assert_eq!(consumed.nonce, login.nonce);
    assert_eq!(consumed.verifier, login.verifier);
    store
        .create_oidc_login("expired", "first browser", "local", &login)
        .await
        .unwrap();
    sqlx::query("UPDATE hosted_oidc_login SET expires_at = unixepoch()")
        .execute(store.pool())
        .await
        .unwrap();
    assert!(
        store
            .take_oidc_login("expired", "first browser", "local")
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn same_subject_keeps_an_identity_and_bootstrap_has_one_winner() {
    let directory = tempfile::tempdir().unwrap();
    init(directory.path()).await.unwrap();
    let store = Store::open_protected(directory.path()).await.unwrap();
    let (_, first) = sign_in(&store, "https://issuer-a.test", "subject").await;
    let (_, again) = sign_in(&store, "https://issuer-a.test", "subject").await;
    let (other_token, other) = sign_in(&store, "https://issuer-b.test", "subject").await;
    assert_eq!(first.user_id, again.user_id);
    assert_ne!(first.credential_id, again.credential_id);
    assert_ne!(first.user_id, other.user_id);
    assert!(
        store
            .hosted_principal(&other_token, false)
            .await
            .unwrap()
            .is_none()
    );

    let previous = store.issue_bootstrap().await.unwrap();
    let current = store.issue_bootstrap().await.unwrap();
    let stale = crate::store::admission::bootstrap_proof(&previous);
    let proof = crate::store::admission::bootstrap_proof(&current);
    assert!(
        store
            .complete_oidc_login(
                identity("https://issuer-a.test", "subject"),
                None,
                None,
                "local",
                Some(&stale)
            )
            .await
            .unwrap()
            .is_none()
    );
    let (a, b) = tokio::join!(
        store.complete_oidc_login(
            identity("https://issuer-a.test", "subject"),
            None,
            None,
            "local",
            Some(&proof)
        ),
        store.complete_oidc_login(
            identity("https://issuer-b.test", "subject"),
            None,
            None,
            "local",
            Some(&proof)
        )
    );
    let (a, b) = (a.unwrap().is_some(), b.unwrap().is_some());
    assert_ne!(a, b);
    assert_eq!(
        store
            .hosted_user(&first.user_id)
            .await
            .unwrap()
            .instance_admin,
        a
    );
    assert_eq!(
        store
            .hosted_user(&other.user_id)
            .await
            .unwrap()
            .instance_admin,
        b
    );
    assert!(store.issue_bootstrap().await.is_err());
}

#[tokio::test]
async fn cli_handoff_and_restore_revoke_all_credentials() {
    let directory = tempfile::tempdir().unwrap();
    let data = directory.path().join("active");
    let restored_volume = directory.path().join("restored");
    let version = directory.path().join("protected.sqlite3");
    init(&data).await.unwrap();
    let store = Store::open_protected(&data).await.unwrap();
    let (browser_token, browser) = sign_in(&store, "https://issuer.test", "subject").await;
    let callback = "http://127.0.0.1:8123/auth/callback";
    let verifier = random_token().unwrap();
    let flow = created(
        store
            .create_cli_login(callback, &cli_challenge(&verifier))
            .await
            .unwrap(),
    );
    let completion = store
        .complete_oidc_login(
            identity("https://issuer.test", "subject"),
            Some(&flow),
            Some(&browser_token),
            "local",
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert!(completion.browser_token.is_none());
    let (destination, code) = completion.cli_redirect.unwrap();
    assert_eq!(destination, callback);
    assert!(
        store
            .hosted_principal(&browser_token, true)
            .await
            .unwrap()
            .is_some()
    );
    assert!(
        store
            .exchange_cli_login(&flow, &code, "wrong verifier")
            .await
            .unwrap()
            .is_none()
    );
    let (first, second) = tokio::join!(
        store.exchange_cli_login(&flow, &code, &verifier),
        store.exchange_cli_login(&flow, &code, &verifier)
    );
    let mut accepted = [first.unwrap(), second.unwrap()].into_iter().flatten();
    let cli_token = accepted.next().expect("one CLI exchange");
    assert!(accepted.next().is_none());
    let cli = store
        .hosted_principal(&cli_token, false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(cli.kind, CredentialKind::Cli);
    assert_eq!(cli.user_id, browser.user_id);
    assert!(
        store
            .hosted_principal(&cli_token, true)
            .await
            .unwrap()
            .is_none()
    );

    let automation_token = random_token().unwrap();
    let mut tx = store.pool().begin().await.unwrap();
    insert_credential(
        &mut tx,
        &browser.user_id,
        CredentialKind::Automation,
        &automation_token,
        3600,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    assert!(
        store
            .hosted_principal(&automation_token, false)
            .await
            .unwrap()
            .is_some()
    );
    let bootstrap = store.issue_bootstrap().await.unwrap();
    let retained_flow = created(
        store
            .create_cli_login(callback, &cli_challenge(&verifier))
            .await
            .unwrap(),
    );
    backup(&data, &version).await.unwrap();
    let active = lock_volume(&data, false).unwrap();
    assert!(restore(&data, &version).await.is_err());
    drop(active);
    store.pool().close().await;
    let existing = std::fs::read(data.join(DATABASE)).unwrap();
    assert!(restore(&data, &version).await.is_err());
    assert_eq!(std::fs::read(data.join(DATABASE)).unwrap(), existing);
    restore(&restored_volume, &version).await.unwrap();
    let restored = Store::open_protected(&restored_volume).await.unwrap();
    for (token, cookie) in [
        (&browser_token, true),
        (&cli_token, false),
        (&automation_token, false),
    ] {
        assert!(
            restored
                .hosted_principal(token, cookie)
                .await
                .unwrap()
                .is_none()
        );
    }
    assert!(!restored.cli_login_pending(&retained_flow).await.unwrap());
    let (_, new) = sign_in(&restored, "https://issuer.test", "subject").await;
    assert_eq!(new.user_id, browser.user_id);
    assert!(
        restored
            .complete_oidc_login(
                identity("https://issuer.test", "subject"),
                None,
                None,
                "local",
                Some(&crate::store::admission::bootstrap_proof(&bootstrap))
            )
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn restore_revokes_pending_admission_and_preserves_admitted_accounts() {
    use crate::store::admission::{bootstrap_proof, invite_proof};

    let directory = tempfile::tempdir().unwrap();
    let data = directory.path().join("active");
    let snapshot = directory.path().join("protected.sqlite3");
    let restored_volume = directory.path().join("restored");
    init(&data).await.unwrap();
    let store = Store::open_protected(&data).await.unwrap();
    let issuer = "https://issuer.test";
    let member_identity = || Identity {
        email: Some("member@example.test".into()),
        ..identity(issuer, "member")
    };
    let pending_identity = || Identity {
        email: Some("pending@example.test".into()),
        ..identity(issuer, "pending")
    };
    let bootstrap = bootstrap_proof(&store.issue_bootstrap().await.unwrap());
    let token = store
        .complete_oidc_login(
            identity(issuer, "admin"),
            None,
            None,
            "local",
            Some(&bootstrap),
        )
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    let admin = store.hosted_principal(&token, true).await.unwrap().unwrap();
    let used = store
        .admission_invite(&admin, "member@example.test", "local", issuer, None)
        .await
        .unwrap();
    let member_token = store
        .complete_oidc_login(
            member_identity(),
            None,
            None,
            "local",
            Some(&invite_proof(&used)),
        )
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    let member = store
        .hosted_principal(&member_token, true)
        .await
        .unwrap()
        .unwrap();
    let pending = store
        .admission_invite(&admin, "pending@example.test", "local", issuer, None)
        .await
        .unwrap();
    let proof = invite_proof(&pending);
    created(
        store
            .create_oidc_login(
                "state",
                "browser",
                "local",
                &Login {
                    nonce: "nonce".into(),
                    verifier: "verifier".into(),
                    return_to: "/".into(),
                    cli_flow: None,
                    admission: Some(proof.clone()),
                },
            )
            .await
            .unwrap(),
    );

    backup(&data, &snapshot).await.unwrap();
    store.pool().close().await;
    restore(&restored_volume, &snapshot).await.unwrap();
    let restored = Store::open_protected(&restored_volume).await.unwrap();
    assert!(
        restored
            .take_oidc_login("state", "browser", "local")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        restored
            .complete_oidc_login(pending_identity(), None, None, "local", Some(&proof))
            .await
            .unwrap()
            .is_none()
    );

    let token = restored
        .complete_oidc_login(identity(issuer, "admin"), None, None, "local", None)
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    let restored_admin = restored
        .hosted_principal(&token, true)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(restored_admin.user_id, admin.user_id);
    let overview = restored.admission_overview(&restored_admin).await.unwrap();
    assert_eq!(overview.people.len(), 2);
    assert!(
        overview
            .people
            .iter()
            .any(|person| person.id == member.user_id && !person.disabled)
    );
    let pending = overview
        .invitations
        .iter()
        .find(|invite| invite.email == "pending@example.test")
        .unwrap();
    assert!(pending.used_at.is_none());
    assert!(pending.revoked_at.is_some());
    let used = overview
        .invitations
        .iter()
        .find(|invite| invite.email == "member@example.test")
        .unwrap();
    assert!(used.used_at.is_some());

    let member_token = restored
        .complete_oidc_login(member_identity(), None, None, "local", None)
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    let restored_member = restored
        .hosted_principal(&member_token, true)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(restored_member.user_id, member.user_id);
}

#[tokio::test]
async fn migration_requires_an_existing_trusted_database() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("missing");
    let backup = dir.path().join("backup.sqlite3");
    assert!(migrate(&data, "Product", &backup).await.is_err());
    assert!(!data.exists());
    assert!(!backup.exists());

    std::fs::create_dir(&data).unwrap();
    assert!(migrate(&data, "Product", &backup).await.is_err());
    assert!(!data.join(DATABASE).exists());
    assert!(!backup.exists());

    init(&data).await.unwrap();
    assert!(migrate(&data, "Product", &backup).await.is_err());
    assert!(!backup.exists());
    assert!(Store::open_protected(&data).await.is_ok());
}

#[tokio::test]
async fn trusted_upgrade_preserves_revision_bytes_and_discussion() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let snapshot = dir.path().join("trusted.sqlite3");
    let rollback = dir.path().join("rollback");
    let store = Store::open_hosted(&data).await.unwrap();
    assert!(init(&data).await.is_err());
    let original =
        "<!doctype html><html><body><h1 data-scena-anchor=\"title\">Version one</h1></body></html>";
    let updated = original.replace("Version one", "Version two");
    let doc = |html: &str| {
        portable::validate_html(html.as_bytes().to_vec(), "fixture.html".into()).unwrap()
    };
    let (review, revision, _, _, _) = store.publish(doc(original), None, None).await.unwrap();
    let thread = store
        .comment(
            &review,
            &Uuid::new_v4().to_string(),
            "title".to_owned(),
            "Review this section",
        )
        .await
        .unwrap();
    let (reply, _) = store
        .reply(
            &review,
            &thread.thread,
            &Uuid::new_v4().to_string(),
            "History is retained",
            Actor::reviewer(Some("Legacy reviewer".to_owned())).unwrap(),
            false,
        )
        .await
        .unwrap();
    let (_, current_revision, _, _, _) = store
        .publish(doc(&updated), Some(&review), None)
        .await
        .unwrap();
    let artifacts_before: Vec<(String, String, Vec<u8>)> =
        sqlx::query_as("SELECT artifact, digest, html FROM revisions ORDER BY digest")
            .fetch_all(store.pool())
            .await
            .unwrap();
    let expected_thread = store.lookup(&review, &thread.thread).await.unwrap();
    sqlx::query("UPDATE threads SET send_to_agent=1 WHERE review=$1 AND thread=$2")
        .bind(&review)
        .bind(&thread.thread)
        .execute(store.pool())
        .await
        .unwrap();
    // Fill a trusted queue that no signed-in recipient can claim.
    sqlx::query("INSERT INTO boards(id,title) VALUES('legacy','Legacy')")
        .execute(store.pool())
        .await
        .unwrap();
    sqlx::query(
        "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<64)
        INSERT INTO board_requests(board_id,id,attempt,sender,recipient,input,objects,reviews)
        SELECT 'legacy',i,i,'','','{}','[]','[]' FROM n",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let pending =
        "SELECT count(*) FROM board_requests WHERE board_id='legacy' AND acknowledged_at IS NULL";
    assert_ne!(current_revision, revision);
    store.pool().close().await;

    migrate(&data, "Migrated organization", &snapshot)
        .await
        .unwrap();
    assert!(Store::open_hosted(&data).await.is_err());
    let upgraded = Store::open_protected(&data).await.unwrap();
    let artifacts_after: Vec<(String, String, Vec<u8>)> =
        sqlx::query_as("SELECT artifact, digest, html FROM revisions ORDER BY digest")
            .fetch_all(upgraded.pool())
            .await
            .unwrap();
    assert_eq!(artifacts_after, artifacts_before);
    assert_eq!(
        sqlx::query_scalar::<_, i64>(pending)
            .fetch_one(upgraded.pool())
            .await
            .unwrap(),
        0
    );
    assert!(
        !Store::agent_request_pending(
            &mut upgraded.pool().acquire().await.unwrap(),
            &review,
            &thread.thread
        )
        .await
        .unwrap()
    );
    assert_eq!(
        upgraded.lookup(&review, &thread.thread).await.unwrap(),
        expected_thread
    );
    let organization: String = sqlx::query_scalar(
        "SELECT org.name FROM hosted_migrated_artifacts mapped
        JOIN hosted_organizations org ON org.id = mapped.organization_id
        JOIN registrations data ON data.artifact = mapped.artifact WHERE data.review = ?",
    )
    .bind(&review)
    .fetch_one(upgraded.pool())
    .await
    .unwrap();
    assert_eq!(organization, "Migrated organization");
    let attribution: String = sqlx::query_scalar("SELECT actor FROM replies WHERE id = ?")
        .bind(&reply.id)
        .fetch_one(upgraded.pool())
        .await
        .unwrap();
    assert!(attribution.contains("Legacy reviewer"));

    restore(&rollback, &snapshot).await.unwrap();
    assert!(Store::open_protected(&rollback).await.is_err());
    let restored = Store::open_hosted(&rollback).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>(pending)
            .fetch_one(restored.pool())
            .await
            .unwrap(),
        64
    );
    assert!(
        Store::agent_request_pending(
            &mut restored.pool().acquire().await.unwrap(),
            &review,
            &thread.thread
        )
        .await
        .unwrap()
    );
    assert_eq!(
        restored.lookup(&review, &thread.thread).await.unwrap(),
        expected_thread
    );
}

#[tokio::test]
async fn pending_login_caps_are_atomic_across_store_connections() {
    let directory = tempfile::tempdir().unwrap();
    init(directory.path()).await.unwrap();
    let store = Store::open_protected(directory.path()).await.unwrap();
    let other = Store::open_protected(directory.path()).await.unwrap();
    let login = Login {
        nonce: "nonce".to_owned(),
        verifier: "verifier".to_owned(),
        return_to: "/".to_owned(),
        cli_flow: None,
        admission: None,
    };
    sqlx::query("WITH RECURSIVE sequence(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < ?)
        INSERT INTO hosted_oidc_login(state_digest,browser_digest,provider,nonce,verifier,return_to,expires_at)
        SELECT 'state-' || n, 'browser', 'local', 'n', 'v', '/', unixepoch() + 300 FROM sequence")
        .bind(MAX_PENDING_OIDC - 1).execute(store.pool()).await.unwrap();
    sqlx::query(
        "WITH RECURSIVE sequence(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < ?)
        INSERT INTO hosted_cli_login(id,callback,challenge,expires_at)
        SELECT 'flow-' || n, 'callback', 'challenge', unixepoch() + 300 FROM sequence",
    )
    .bind(MAX_PENDING_CLI - 1)
    .execute(store.pool())
    .await
    .unwrap();
    let (a, b) = tokio::join!(
        store.create_oidc_login("a", "browser", "local", &login),
        other.create_oidc_login("b", "browser", "local", &login)
    );
    assert_one_created(a.unwrap(), b.unwrap());
    let (a, b) = tokio::join!(
        store.create_cli_login("callback", "challenge"),
        other.create_cli_login("callback", "challenge")
    );
    assert_one_created(a.unwrap(), b.unwrap());

    sqlx::query(
        "UPDATE hosted_oidc_login SET expires_at = unixepoch() WHERE state_digest = 'state-1'",
    )
    .execute(store.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE hosted_cli_login SET expires_at = unixepoch() WHERE id = 'flow-1'")
        .execute(store.pool())
        .await
        .unwrap();
    created(
        store
            .create_oidc_login("reclaimed", "browser", "local", &login)
            .await
            .unwrap(),
    );
    created(
        other
            .create_cli_login("callback", "challenge")
            .await
            .unwrap(),
    );
}

fn assert_one_created<T>(a: PendingLogin<T>, b: PendingLogin<T>) {
    match (a, b) {
        (PendingLogin::Created(_), PendingLogin::AtCapacity { retry_after })
        | (PendingLogin::AtCapacity { retry_after }, PendingLogin::Created(_)) => {
            assert!((1..=300).contains(&retry_after))
        }
        _ => panic!("one login must be created and the other limited"),
    }
}

#[tokio::test]
async fn startup_only_initializes_empty_storage() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("new");
    init_if_empty(&data).await.unwrap();
    init_if_empty(&data).await.unwrap();
    let db = data.join(DATABASE);
    std::fs::rename(&db, data.join("backup.sqlite3")).unwrap();
    assert!(init_if_empty(&data).await.is_err());
    assert!(!db.exists());

    let empty = root.path().join("empty");
    std::fs::create_dir(&empty).unwrap();
    File::create(empty.join(DATABASE)).unwrap();
    assert!(init_if_empty(&empty).await.is_err());
    assert_eq!(std::fs::metadata(empty.join(DATABASE)).unwrap().len(), 0);
}

#[tokio::test]
async fn snapshot_requires_the_tables_used_to_revoke_credentials_on_restore() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let snapshot = dir.path().join("snapshot.sqlite3");
    init(&data).await.unwrap();
    backup(&data, &snapshot).await.unwrap();
    inspect_backup(&snapshot).await.unwrap();
    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(&snapshot))
        .await
        .unwrap();
    sqlx::query("DROP TABLE hosted_cli_login")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    assert!(
        inspect_backup(&snapshot)
            .await
            .unwrap_err()
            .to_string()
            .contains("authentication schema")
    );
}

#[tokio::test]
async fn private_maintenance_preserves_source_and_refuses_unsafe_destinations() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("private");
    let db = source.join(DATABASE);
    let snapshot = root.path().join("snapshot");
    assert!(backup(&source, &snapshot).await.is_err());
    assert!(!source.exists());
    Store::open_hosted(&source)
        .await
        .unwrap()
        .pool()
        .close()
        .await;
    let bytes = std::fs::read(&db).unwrap();
    assert_eq!(db.metadata().unwrap().mode() & 0o777, 0o600);
    assert_eq!(source.metadata().unwrap().mode() & 0o777, 0o700);
    backup(&source, &snapshot).await.unwrap();
    assert_eq!(snapshot.metadata().unwrap().mode() & 0o777, 0o600);
    for suffix in ["-wal", "-WaL", "-SHM", "-Journal"] {
        let path = source.join(format!("{DATABASE}{suffix}"));
        assert!(backup(&source, &path).await.is_err());
        assert!(!path.exists());
    }
    let target = root.path().join("target");
    std::fs::create_dir(&target).unwrap();
    symlink("missing", target.join("reviews.sqlite3-journal")).unwrap();
    assert!(restore(&target, &snapshot).await.is_err());
    assert_eq!(target.read_dir().unwrap().count(), 1);
    std::fs::set_permissions(&db, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(inspect(&source).await.is_err());
    assert!(Store::open_hosted(&source).await.is_err());
    assert_eq!(std::fs::read(&db).unwrap(), bytes);
    let local = root.path().join("local");
    Store::open_directory(&local)
        .await
        .unwrap()
        .pool()
        .close()
        .await;
    assert!(backup(&local, &root.path().join("other")).await.is_err());
    assert!(!local.join("hosted.lock").exists());
    assert!(inspect(&local).await.is_err());
}

#[tokio::test]
async fn restored_snapshot_withdraws_public_artifact_links() {
    use crate::store::hosted_publication;
    let dir = tempfile::tempdir().unwrap();
    let active = dir.path().join("active");
    let copy = dir.path().join("copy");
    let snapshot = dir.path().join("snapshot");
    init(&active).await.unwrap();
    let store = Store::open_protected(&active).await.unwrap();
    store.init_access().await.unwrap();
    hosted_publication::install(store.pool()).await.unwrap();
    let doc = portable::validate_html(
        b"<!doctype html><html><body>Snapshot</body></html>".to_vec(),
        "sample.html".into(),
    )
    .unwrap();
    let (id, digest, _, title, _) = store.publish(doc, None, None).await.unwrap();
    let mut tx = store.access_tx().await.unwrap();
    let pinned = hosted_publication::pin(&mut tx, &id, &digest, &title)
        .await
        .unwrap()
        .unwrap();
    tx.commit().await.unwrap();
    let link = pinned.publication.id.parse().unwrap();
    assert!(
        hosted_publication::issue_ticket(store.pool(), link)
            .await
            .unwrap()
            .is_some()
    );
    backup(&active, &snapshot).await.unwrap();
    restore(&copy, &snapshot).await.unwrap();
    let restored = Store::open_protected(&copy).await.unwrap();
    assert!(
        hosted_publication::issue_ticket(restored.pool(), link)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        restored
            .export_html(&id)
            .await
            .unwrap()
            .1
            .contains("Snapshot")
    );
}
