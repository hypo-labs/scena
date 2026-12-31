mod admission;
mod board_batches;
mod canvas_access;
mod catalog;
mod database;
mod delivery;
mod membership;
mod publication;

use super::*;
use crate::{portable, store::hosted_auth};
use database::Database;
use reqwest::RequestBuilder;

struct Fixture {
    store: Store,
    database: Database,
    owner: Principal,
    member: Principal,
    outsider: Principal,
    migrated_org: String,
    id: String,
    rev: String,
    artifact: String,
}

async fn account(store: &Store, name: &str, admin: bool) -> Principal {
    let mut tx = store.access_tx().await.unwrap();
    sqlx::query("INSERT INTO hosted_users(id,issuer,subject,email,display_name,instance_admin) VALUES($1,'local',$2,$3,$4,$5)")
        .bind(name).bind(name).bind(format!("{name}@example.org")).bind(name).bind(i64::from(admin)).execute(&mut *tx).await.unwrap();
    let id = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES($1,$2,'browser',$3,unixepoch()+3600)")
        .bind(&id).bind(name).bind(digest(&id)).execute(&mut *tx).await.unwrap();
    let p = credential(&mut tx, &id).await.unwrap();
    tx.commit().await.unwrap();
    p
}
fn doc(text: &str) -> Document {
    portable::validate_html(
        format!("<!doctype html><html><body><p>{text}</p></body></html>").into_bytes(),
        PathBuf::from("test.html"),
    )
    .unwrap()
}
impl Fixture {
    async fn new() -> Self {
        let (database, store) = Database::new().await;
        let owner = account(&store, "owner", true).await;
        let member = account(&store, "member", false).await;
        let outsider = account(&store, "outsider", false).await;
        let mut tx = store.access_tx().await.unwrap();
        let org: String = sqlx::query_scalar("SELECT id FROM hosted_organizations")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        change_member(&mut tx, &owner, &org, "owner", Some("owner"), None)
            .await
            .unwrap();
        change_member(&mut tx, &owner, &org, "member", Some("member"), None)
            .await
            .unwrap();
        create_org(&mut tx, &owner, "Other", "outsider", false)
            .await
            .unwrap();
        let (id, rev, _, _, _) = publish(
            &store,
            &mut tx,
            &owner,
            store
                .prepare_revision(doc("private"), None, None)
                .await
                .unwrap(),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        let artifact = sqlx::query_scalar("SELECT artifact FROM registrations WHERE review=$1")
            .bind(&id)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        Self {
            store,
            database,
            owner,
            member,
            outsider,
            migrated_org: org,
            id,
            rev,
            artifact,
        }
    }
}

#[tokio::test]
async fn org_selection_separate_management_recovery_and_atomic_multi_grants() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    assert!(matches!(
        authorize(&mut tx, &f.outsider, &f.id, Action::View).await,
        Err(StoreError::NotFound)
    ));
    assert!(list(&mut tx, &f.outsider).await.unwrap().is_empty());
    assert!(matches!(
        change_member(&mut tx, &f.owner, &f.migrated_org, "owner", None, None).await,
        Err(StoreError::Forbidden)
    ));
    assert!(
        recover(&mut tx, &f.outsider, &f.migrated_org, &f.id, "outsider")
            .await
            .is_err()
    );
    let second = create_org(&mut tx, &f.owner, "Another", "owner", true)
        .await
        .unwrap();
    assert!(matches!(
        create_org(&mut tx, &f.owner, " Another ", "owner", true).await,
        Err(StoreError::Invalid)
    ));
    let error = publish(
        &f.store,
        &mut tx,
        &f.owner,
        f.store
            .prepare_revision(doc("choose"), None, None)
            .await
            .unwrap(),
        None,
        None,
        None,
    )
    .await
    .unwrap_err();
    assert!(matches!(error, StoreError::OrganizationRequired));
    let response = axum::response::IntoResponse::into_response(error);
    assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
    let body = axum::body::to_bytes(response.into_body(), 1024)
        .await
        .unwrap();
    let body = std::str::from_utf8(&body).unwrap();
    assert!(body.contains("--organization"));
    assert!(body.contains("scena org list"));
    publish(
        &f.store,
        &mut tx,
        &f.owner,
        f.store
            .prepare_revision(doc("choose"), None, None)
            .await
            .unwrap(),
        None,
        None,
        second["id"].as_str(),
    )
    .await
    .unwrap();
    set_audience(
        &mut tx,
        &f.owner,
        &f.id,
        Audience {
            audience: "organization".into(),
            organization_role: ArtifactRole::Commenter,
        },
    )
    .await
    .unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, true)
        .await
        .unwrap();
    let caps = authorize(&mut tx, &f.member, &f.id, Action::Manage)
        .await
        .unwrap();
    assert_eq!(caps.role, ArtifactRole::Commenter);
    assert!(matches!(
        authorize(&mut tx, &f.member, &f.id, Action::Edit).await,
        Err(StoreError::Forbidden)
    ));
    grant(&mut tx, &f.id, "member", ArtifactRole::Editor, false)
        .await
        .unwrap();
    assert!(
        authorize(&mut tx, &f.member, &f.id, Action::Edit)
            .await
            .is_ok()
    );
    assert!(
        authorize(&mut tx, &f.member, &f.id, Action::Manage)
            .await
            .is_err()
    );
    tx.commit().await.unwrap();
    let mut tx = f.store.access_tx().await.unwrap();
    let attempt = GrantInput {
        people: vec!["member".into(), "outsider".into()],
        role: ArtifactRole::Viewer,
        manage_access: true,
    };
    assert!(matches!(
        add_people(&mut tx, &f.owner, &f.id, attempt).await,
        Err(StoreError::NotFound)
    ));
    tx.rollback().await.unwrap();
    let mut tx = f.store.access_tx().await.unwrap();
    assert!(
        !authorize(&mut tx, &f.member, &f.id, Action::Edit)
            .await
            .unwrap()
            .manage_access
    );
    update_grant(
        &mut tx,
        &f.owner,
        &f.id,
        "member",
        GrantUpdate {
            role: None,
            manage_access: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Commenter
    );
    change_member(&mut tx, &f.owner, &f.migrated_org, "member", None, None)
        .await
        .unwrap();
    assert!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn transfer_receipts_are_private_scoped_and_atomic() {
    use crate::store::transfer::{Incoming, Operation, Receipt};
    let f = Fixture::new().await;
    let local_dir = tempfile::tempdir().unwrap();
    let local = Store::open_directory(&local_dir.path().join("profile"))
        .await
        .unwrap();
    let source = local_dir.path().join("proposal.html");
    let make =
        |html: &str| portable::validate_html(html.as_bytes().to_vec(), source.clone()).unwrap();
    let (local_id, _) = local.register(make("<p>Original</p>")).await.unwrap();
    assert!(
        json!(local.list_reviews().await.unwrap())[0]
            .get("owner_name")
            .is_none()
    );
    let thread = local
        .comment(
            &local_id,
            &Uuid::new_v4().to_string(),
            "proposal".into(),
            "Original comment",
        )
        .await
        .unwrap();
    local
        .refresh_source(make("<p>Second revision</p>"), &local_id)
        .await
        .unwrap();
    local
        .reply(
            &local_id,
            &thread.thread,
            &Uuid::new_v4().to_string(),
            "Follow-up",
            Actor::agent(),
            false,
        )
        .await
        .unwrap();
    // Force multiple manifest chunks with non-ASCII text near a boundary.
    for _ in 0..35 {
        local
            .reply(
                &local_id,
                &thread.thread,
                &Uuid::new_v4().to_string(),
                &"🦀".repeat(8192),
                Actor::agent(),
                false,
            )
            .await
            .unwrap();
    }
    local
        .begin_transfer(
            &local_id,
            "https://example.org",
            Some(&f.migrated_org),
            &f.owner.user_id,
            false,
        )
        .await
        .unwrap();
    assert!(
        local
            .comment(
                &local_id,
                &Uuid::new_v4().to_string(),
                "proposal".into(),
                "Too late"
            )
            .await
            .is_err()
    );
    let frozen = local.transfer_state(&local_id).await.unwrap().unwrap();
    let mut manifest = Vec::new();
    let commit = loop {
        let operation = local
            .manifest_operation(&frozen.id, manifest.len() as i64)
            .await
            .unwrap();
        if matches!(operation, Operation::Commit { .. }) {
            break operation;
        }
        manifest.push(operation);
    };
    assert!(manifest.len() > 1);
    let transfer = Uuid::new_v4();
    let wrap = |operation| Incoming {
        organization: Some(f.migrated_org.clone()),
        publisher: f.owner.user_id.clone(),
        operation,
    };
    let (artifact, _) = local.preview_revision(&local_id).await.unwrap();
    let digests = local.local_revision_ids(&local_id).await.unwrap();
    for digest in &digests {
        let (html, _) = local.preview(&artifact, digest).await.unwrap();
        assert!(matches!(
            f.store
                .receive_transfer(
                    transfer,
                    Some(&f.owner),
                    wrap(Operation::Stage {
                        html: html.clone(),
                        digest: digest.clone()
                    })
                )
                .await
                .unwrap(),
            Receipt::Pending
        ));
        // Replaying the upload cannot create another staged revision.
        assert!(matches!(
            f.store
                .receive_transfer(
                    transfer,
                    Some(&f.owner),
                    wrap(Operation::Stage {
                        html,
                        digest: digest.clone()
                    })
                )
                .await
                .unwrap(),
            Receipt::Pending
        ));
    }
    assert!(
        f.store
            .receive_transfer(transfer, Some(&f.member), wrap(Operation::Cancel))
            .await
            .is_err()
    );
    for chunk in manifest {
        for _ in 0..2 {
            assert!(matches!(
                f.store
                    .receive_transfer(transfer, Some(&f.owner), wrap(chunk.clone()))
                    .await
                    .unwrap(),
                Receipt::Pending
            ));
        }
    }
    let (first, second) = tokio::join!(
        f.store
            .receive_transfer(transfer, Some(&f.owner), wrap(commit.clone())),
        f.store
            .receive_transfer(transfer, Some(&f.owner), wrap(commit.clone())),
    );
    let Receipt::Committed { review } = first.unwrap() else {
        panic!("expected receipt");
    };
    assert!(
        matches!(second.unwrap(), Receipt::Committed { review: recovered } if recovered == review)
    );
    assert!(
        matches!(f.store.receive_transfer(transfer, Some(&f.owner), wrap(Operation::Cancel)).await.unwrap(), Receipt::Committed { review: recovered } if recovered == review)
    );
    let review = review.to_string();
    let hosted = f.store.snapshot(&review).await.unwrap();
    assert_eq!(hosted.threads[0].thread.thread, thread.thread);
    assert_eq!(hosted.threads[0].thread.original_revision, digests[0]);
    assert_eq!(hosted.threads[0].replies[0].body, "Follow-up");
    assert_eq!(hosted.threads[0].replies.len(), 36);
    assert_eq!(hosted.threads[0].replies[35].body, "🦀".repeat(8192));
    assert_eq!(
        f.store
            .preview(&hosted.artifact, &digests[0])
            .await
            .unwrap()
            .0,
        "<p>Original</p>"
    );
    let mut tx = f.store.access_tx().await.unwrap();
    assert!(
        list(&mut tx, &f.owner)
            .await
            .unwrap()
            .iter()
            .any(|item| item.review == review
                && item.created_by_me
                && item.owner_name.as_deref() == Some("owner"))
    );
    assert!(
        authorize(&mut tx, &f.owner, &review, Action::Manage)
            .await
            .is_ok()
    );
    assert!(
        authorize(&mut tx, &f.member, &review, Action::View)
            .await
            .is_err()
    );
    assert!(
        authorize(&mut tx, &f.outsider, &review, Action::View)
            .await
            .is_err()
    );
    assert_eq!(
        crate::store::transfer::hosted_revision_ids(&mut tx, &review)
            .await
            .unwrap(),
        digests
    );
    tx.commit().await.unwrap();
    let prepared = f
        .store
        .prepare_revision(doc("Third"), Some(&review), None)
        .await
        .unwrap();
    let mut tx = f.store.access_tx().await.unwrap();
    let (_, third, _, _, _) = publish(
        &f.store,
        &mut tx,
        &f.owner,
        prepared,
        Some(&review),
        None,
        Some(&f.migrated_org),
    )
    .await
    .unwrap();
    let mut history = digests.clone();
    history.push(third);
    assert_eq!(
        crate::store::transfer::hosted_revision_ids(&mut tx, &review)
            .await
            .unwrap(),
        history
    );
    tx.commit().await.unwrap();

    let canceled = Uuid::new_v4();
    // The publisher can still cancel an interrupted transfer or recover an
    // accepted receipt after losing permission to create reviews in the org.
    let (html, _) = local.preview(&artifact, &digests[0]).await.unwrap();
    let stage = Operation::Stage {
        html,
        digest: digests[0].clone(),
    };
    assert!(matches!(
        f.store
            .receive_transfer(canceled, Some(&f.owner), wrap(stage.clone()))
            .await
            .unwrap(),
        Receipt::Pending
    ));
    sqlx::query("DELETE FROM hosted_memberships WHERE user_id=$1 AND org_id=$2")
        .bind(&f.owner.user_id)
        .bind(&f.migrated_org)
        .execute(f.store.pool())
        .await
        .unwrap();
    assert!(
        f.store
            .receive_transfer(canceled, Some(&f.owner), wrap(stage))
            .await
            .is_err()
    );
    assert!(matches!(
        f.store
            .receive_transfer(transfer, Some(&f.owner), wrap(commit.clone()))
            .await
            .unwrap(),
        Receipt::Committed { .. }
    ));
    assert!(matches!(
        f.store
            .receive_transfer(canceled, Some(&f.owner), wrap(Operation::Cancel))
            .await
            .unwrap(),
        Receipt::Canceled
    ));
    assert!(matches!(
        f.store
            .receive_transfer(canceled, Some(&f.owner), wrap(commit))
            .await
            .unwrap(),
        Receipt::Canceled
    ));
}

#[tokio::test]
async fn request_status_reports_direct_access_without_a_request() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let nonexistent = Uuid::new_v4().to_string();
    for review in [&f.id, &nonexistent] {
        assert_eq!(
            request_status(&mut tx, &f.member, review).await.unwrap(),
            json!({"status":"none"})
        );
    }
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    assert_eq!(
        request_status(&mut tx, &f.member, &f.id).await.unwrap(),
        json!({"status":"approved"})
    );
}

#[tokio::test]
async fn email_only_invitation_requires_verified_identity_and_manager_confirmation() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    request_access(&mut tx, &f.outsider, &f.id, "Ordinary request")
        .await
        .unwrap();
    assert_eq!(
        management(&mut tx, &f.id).await.unwrap()["requests"][0]["invited_role"],
        Value::Null
    );
    let token = invite(
        &mut tx,
        &f.owner,
        &f.id,
        InviteInput {
            email: "member@example.org".into(),
            role: ArtifactRole::Viewer,
            user_id: None,
        },
    )
    .await
    .unwrap();
    assert!(redeem(&mut tx, &f.outsider, &f.id, &token).await.is_err());
    assert_eq!(
        redeem(&mut tx, &f.member, &f.id, &token).await.unwrap()["status"],
        "pending"
    );
    assert!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .is_err()
    );
    let info = management(&mut tx, &f.id).await.unwrap();
    assert_eq!(info["requests"][1]["invited_role"], "viewer");
    let req = info["requests"][1]["id"].as_str().unwrap();
    decide(
        &mut tx,
        &f.owner,
        &f.id,
        req,
        Decision {
            decision: "approve".into(),
            role: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Viewer
    );
    assert_eq!(
        request_status(&mut tx, &f.member, &f.id).await.unwrap(),
        json!({"status":"approved"})
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM access_invitations WHERE redeemed_at IS NOT NULL"
        )
        .fetch_one(&mut *tx)
        .await
        .unwrap(),
        1
    );
}
#[tokio::test]
async fn concurrent_redemption_of_a_named_invitation_has_one_winner() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let token = invite(
        &mut tx,
        &f.owner,
        &f.id,
        InviteInput {
            email: "member@example.org".into(),
            role: ArtifactRole::Commenter,
            user_id: Some(f.member.user_id.clone()),
        },
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let claim = || async {
        let mut tx = f.store.access_tx().await.unwrap();
        let result = redeem(&mut tx, &f.member, &f.id, &token).await;
        if result.is_ok() {
            tx.commit().await.unwrap();
        }
        result.is_ok()
    };
    let (a, b) = tokio::join!(claim(), claim());
    assert_ne!(a, b);
    let mut tx = f.store.access_tx().await.unwrap();
    assert!(
        authorize(&mut tx, &f.member, &f.id, Action::Comment)
            .await
            .is_ok()
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM access_audit WHERE event='invite_claim'"
        )
        .fetch_one(&mut *tx)
        .await
        .unwrap(),
        1
    );
}
#[tokio::test]
async fn preview_tickets_and_service_credentials_recheck_current_access() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let service = issue_automation(&mut tx, &f.owner, &f.id, ArtifactRole::Viewer, 600)
        .await
        .unwrap();
    let principal = credential(&mut tx, service["id"].as_str().unwrap())
        .await
        .unwrap();
    assert!(
        authorize(&mut tx, &principal, &f.id, Action::Comment)
            .await
            .is_err()
    );
    assert!(human(&mut tx, &principal).await.is_err());
    grant(&mut tx, &f.id, "member", ArtifactRole::Editor, false)
        .await
        .unwrap();
    let url = ticket(
        &mut tx,
        &f.member,
        &f.id,
        Some(&f.rev),
        "https://preview.example.org",
    )
    .await
    .unwrap();
    let token = url.split_once("?ticket=").unwrap().1;
    assert!(
        consume_ticket(&mut tx, &f.artifact, "other", token)
            .await
            .is_err()
    );
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, token)
            .await
            .unwrap()
            .0
            .windows(7)
            .any(|w| w == b"private")
    );
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, token)
            .await
            .is_err()
    );
    let url = ticket(
        &mut tx,
        &f.member,
        &f.id,
        Some(&f.rev),
        "https://preview.example.org",
    )
    .await
    .unwrap();
    let token = url.split_once("?ticket=").unwrap().1;
    update_grant(
        &mut tx,
        &f.owner,
        &f.id,
        "member",
        GrantUpdate {
            role: None,
            manage_access: false,
        },
    )
    .await
    .unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, token)
            .await
            .is_err()
    );
    revoke_automation(&mut tx, &f.owner, &f.id, &principal.credential_id)
        .await
        .unwrap();
    assert!(matches!(
        authorize(&mut tx, &principal, &f.id, Action::View).await,
        Err(StoreError::Unauthorized)
    ));
}

struct Http {
    base: String,
    client: reqwest::Client,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Http {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl Http {
    async fn start(f: &Fixture) -> Self {
        Self::start_with_theme(f, None).await
    }
    async fn start_with_theme(f: &Fixture, theme: Option<&str>) -> Self {
        use crate::service::{
            hosted_access,
            hosted_auth::{HostedAuth, protected_router},
        };
        let mut store = f.database.open().await;
        store.1 = f.store.artifacts().clone();
        store.check_artifacts().await.unwrap();
        let app = HostedAuth::themed_test_app(
            store,
            "https://app.example.org",
            "https://preview.example.org",
            theme,
        )
        .unwrap();
        let private = hosted_access::router(app.clone())
            .merge(crate::service::publication_router(app.clone()));
        let router = protected_router(app, private);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        Self {
            base,
            client: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(10))
                .build()
                .unwrap(),
            task,
        }
    }
    fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.client
            .get(format!("{}{path}", self.base))
            .header("host", "app.example.org")
    }
    fn post(&self, path: &str) -> reqwest::RequestBuilder {
        self.client
            .post(format!("{}{path}", self.base))
            .header("host", "app.example.org")
    }
}

async fn status(request: RequestBuilder) -> u16 {
    request.send().await.unwrap().status().as_u16()
}

async fn read(request: RequestBuilder) -> Value {
    request
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap()
}

async fn browser(f: &Fixture, user: &str) -> (String, String) {
    let token = secret();
    sqlx::query("INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES($1,$2,'browser',$3,unixepoch()+600)")
        .bind(Uuid::new_v4().to_string()).bind(user).bind(hosted_auth::credential_digest(&token)).execute(f.store.pool()).await.unwrap();
    let p = f
        .store
        .hosted_principal(&token, true)
        .await
        .unwrap()
        .unwrap();
    (
        format!("__Host-scena-session={token}"),
        p.csrf_token().unwrap().to_owned(),
    )
}

async fn cli(store: &Store, user: &str) -> String {
    let token = secret();
    sqlx::query("INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES($1,$2,'cli',$3,unixepoch()+600)")
        .bind(Uuid::new_v4().to_string()).bind(user).bind(hosted_auth::credential_digest(&token)).execute(store.pool()).await.unwrap();
    token
}

#[tokio::test]
async fn postgres_migrates_each_schema_three_lineage_and_revokes_restored_permissions() {
    let f = Fixture::new().await;
    if !matches!(&f.database, Database::Postgres(_)) {
        return;
    }
    let allowed = vec!["https://api.example.org".to_owned()];
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    crate::store::connect::set(&mut tx, &f.id, &f.rev, &allowed)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let initial = f
        .store
        .connection_grant(&f.artifact, &f.rev)
        .await
        .unwrap()
        .unwrap();

    membership::downgrade(&f.database, &f.store).await;
    // Schema 3 on the API connections branch has no submission tables.
    sqlx::raw_sql(
        "DROP TABLE submission_grants, submission_instance, submissions;
        DROP VIEW artifact_effective_grants, board_artifact_grants, board_account_grants;
        DROP TABLE board_access_invitations, board_access_requests, board_review_shares, board_audiences;
        DROP TABLE hosted_admission_invites, hosted_admission_policy;
        ALTER TABLE hosted_users DROP COLUMN admission_source, DROP COLUMN disabled;
        ALTER TABLE hosted_oidc_login DROP COLUMN admission;
        UPDATE scena_schema SET version=3;",
    )
    .execute(f.store.pool())
    .await
    .unwrap();
    let merged = f.database.open().await;
    let retained = merged
        .connection_grant(&f.artifact, &f.rev)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(retained.id, initial.id);
    assert_eq!(retained.origins, initial.origins);
    let submission = merged
        .grant_account_submission(
            &f.owner,
            &f.id,
            "member",
            crate::store::submissions::Access::Submit,
            1,
        )
        .await
        .unwrap();
    let instance: String =
        sqlx::query_scalar("SELECT identity FROM submission_instance WHERE id=1")
            .fetch_one(merged.pool())
            .await
            .unwrap();

    membership::downgrade(&f.database, &merged).await;
    // Schema 3 on main has submissions, with no API connection table.
    sqlx::raw_sql("DROP TABLE preview_connections;
        DROP VIEW artifact_effective_grants, board_artifact_grants, board_account_grants;
        DROP TABLE board_access_invitations, board_access_requests, board_review_shares, board_audiences;
        DROP TABLE hosted_admission_invites, hosted_admission_policy;
        ALTER TABLE hosted_users DROP COLUMN admission_source, DROP COLUMN disabled;
        ALTER TABLE hosted_oidc_login DROP COLUMN admission;
        UPDATE scena_schema SET version=3;")
        .execute(merged.pool())
        .await
        .unwrap();
    let merged = f.database.open().await;
    let version: i32 = sqlx::query_scalar("SELECT version FROM scena_schema WHERE id=1")
        .fetch_one(merged.pool())
        .await
        .unwrap();
    assert_eq!(version, 11);
    let retained_instance: String =
        sqlx::query_scalar("SELECT identity FROM submission_instance WHERE id=1")
            .fetch_one(merged.pool())
            .await
            .unwrap();
    assert_eq!(retained_instance, instance);
    assert!(
        merged
            .connection_grant(&f.artifact, &f.rev)
            .await
            .unwrap()
            .is_none()
    );
    let mut tx = merged.access_tx().await.unwrap();
    assert!(
        Store::submission_scope(
            &mut tx,
            &f.id,
            crate::store::submissions::Caller::Account(&f.member)
        )
        .await
        .is_ok()
    );
    crate::store::connect::set(&mut tx, &f.id, &f.rev, &allowed)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    sqlx::raw_sql(include_str!("../../../deploy/postgres/after-restore.sql"))
        .execute(merged.pool())
        .await
        .unwrap();
    assert!(
        merged
            .connection_grant(&f.artifact, &f.rev)
            .await
            .unwrap()
            .is_none()
    );
    let revoked: Option<i64> =
        sqlx::query_scalar("SELECT revoked_at FROM submission_grants WHERE id=$1")
            .bind(submission.grant_id)
            .fetch_one(merged.pool())
            .await
            .unwrap();
    assert!(revoked.is_some());
}

#[tokio::test]
async fn hosted_submission_grants_are_scoped_to_the_review_and_credential_kind() {
    use crate::store::submissions::{Access, Caller};
    let f = Fixture::new().await;
    // Reopen a published review from the preceding PostgreSQL schema.
    if matches!(&f.database, Database::Postgres(_)) {
        membership::downgrade(&f.database, &f.store).await;
        sqlx::raw_sql(
            "DROP TABLE submission_grants, submission_instance, submissions, preview_connections;
             DROP TABLE hosted_admission_invites, hosted_admission_policy;
        ALTER TABLE hosted_users DROP COLUMN admission_source, DROP COLUMN disabled;
        ALTER TABLE hosted_oidc_login DROP COLUMN admission;
        UPDATE scena_schema SET version=2;",
        )
        .execute(f.store.pool())
        .await
        .unwrap();
        let migrated = f.database.open().await;
        assert_eq!(
            sqlx::query_scalar::<_, i32>("SELECT version FROM scena_schema")
                .fetch_one(migrated.pool())
                .await
                .unwrap(),
            11
        );
    }
    let user = Uuid::new_v4().to_string();
    let submitter = account(&f.store, &user, false).await;
    let token = secret();
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, &user, ArtifactRole::Viewer, false)
        .await
        .unwrap();
    sqlx::query("UPDATE hosted_credentials SET digest=$1 WHERE id=$2")
        .bind(hosted_auth::credential_digest(&token))
        .bind(&submitter.credential_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let submitter = f
        .store
        .hosted_principal(&token, true)
        .await
        .unwrap()
        .unwrap();
    let cookie = format!("__Host-scena-session={token}");
    let csrf = submitter.csrf_token().unwrap();
    let h = Http::start(&f).await;
    let manager = cli(&f.store, "owner").await;
    let worker = cli(&f.store, &user).await;
    let path = format!("/api/reviews/{}", f.id);
    let enqueue = format!("{path}/submissions");
    let grants = format!("{path}/submission-grants");
    let queue = format!("/api/submission-queue/reviews/{}/submissions", f.id);
    let snapshot = || h.get(&path).header("cookie", &cookie);
    let send = || {
        h.post(&enqueue)
            .header("cookie", &cookie)
            .header("origin", "https://app.example.org")
            .header("x-scena-csrf", csrf)
    };
    let input = json!({
        "schema_version":1, "revision":f.rev, "attempt":Uuid::new_v4(),
        "form_id":"priorities", "values":{"note":"private response", "budget":15.5}
    });
    let create = |access: &str| {
        h.post(&grants)
            .bearer_auth(&manager)
            .json(&json!({"user":user,"access":access,"ttl_days":7}))
    };
    assert!(
        snapshot()
            .send()
            .await
            .unwrap()
            .headers()
            .get("scena-submissions")
            .is_none()
    );
    assert_eq!(send().json(&input).send().await.unwrap().status(), 403);
    assert_eq!(
        h.post(&queue)
            .bearer_auth(&worker)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        h.post(&grants)
            .bearer_auth(&worker)
            .json(&json!({"user":user,"access":"submit","ttl_days":7}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let producer: Value = create("submit")
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let scope = snapshot().send().await.unwrap().headers()["scena-submissions"]
        .to_str()
        .unwrap()
        .to_owned();
    assert!(
        h.get(&path)
            .bearer_auth(&worker)
            .send()
            .await
            .unwrap()
            .headers()
            .get("scena-submissions")
            .is_none()
    );
    assert!(
        h.get(&format!("{path}?defer_preview=true"))
            .header("cookie", &cookie)
            .send()
            .await
            .unwrap()
            .headers()
            .get("scena-submissions")
            .is_none()
    );
    assert_eq!(
        h.post(&enqueue)
            .header("cookie", &cookie)
            .header("origin", "https://app.example.org")
            .json(&input)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        h.post(&enqueue)
            .header("cookie", &cookie)
            .header("origin", "https://preview.example.org")
            .header("x-scena-csrf", csrf)
            .json(&input)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(send().json(&input).send().await.unwrap().status(), 403);
    assert_eq!(
        h.post(&enqueue)
            .bearer_auth(&worker)
            .header("scena-submissions", &scope)
            .json(&input)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        h.client
            .post(format!("{}{enqueue}", h.base))
            .header("host", "preview.example.org")
            .header("cookie", &cookie)
            .header("origin", "https://app.example.org")
            .header("x-scena-csrf", csrf)
            .header("scena-submissions", &scope)
            .json(&input)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let approved = || send().header("scena-submissions", &scope).json(&input);
    let receipt: Value = approved()
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        approved()
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap(),
        receipt
    );
    assert_eq!(
        h.post(&queue)
            .bearer_auth(&worker)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let processor: Value = create("process")
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        h.post(&queue)
            .header("cookie", &cookie)
            .header("origin", "https://app.example.org")
            .header("x-scena-csrf", csrf)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let listed: Value = h
        .post(&queue)
        .bearer_auth(&worker)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(!listed.to_string().contains("private response"));
    assert_eq!(listed["submissions"].as_array().unwrap().len(), 1);
    let reference = receipt["submission"].as_str().unwrap();
    let item = format!("/api/submission-queue/submissions/{reference}");
    let detail: Value = h
        .post(&item)
        .bearer_auth(&worker)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(detail["detail"]["input"], input);
    let claim = || h.post(&format!("{item}/start")).bearer_auth(&worker).send();
    let (first, second) = tokio::join!(claim(), claim());
    let mut statuses = [
        first.unwrap().status().as_u16(),
        second.unwrap().status().as_u16(),
    ];
    statuses.sort();
    assert_eq!(statuses, [200, 409]);
    let revoke = |grant: &Value| {
        h.post(&format!(
            "{grants}/{}/revoke",
            grant["grant_id"].as_str().unwrap()
        ))
        .bearer_auth(&manager)
    };
    assert_eq!(revoke(&producer).send().await.unwrap().status(), 204);
    assert_eq!(approved().send().await.unwrap().status(), 403);
    assert!(
        snapshot()
            .send()
            .await
            .unwrap()
            .headers()
            .get("scena-submissions")
            .is_none()
    );
    let replacement = f
        .store
        .grant_account_submission(&f.owner, &f.id, &user, Access::Submit, 7)
        .await
        .unwrap();
    let new_scope = snapshot().send().await.unwrap().headers()["scena-submissions"]
        .to_str()
        .unwrap()
        .to_owned();
    assert_ne!(scope, new_scope);
    assert_eq!(approved().send().await.unwrap().status(), 403);
    // A receipt is stable through a grant replacement for the same account.
    assert_eq!(
        send()
            .header("scena-submissions", &new_scope)
            .json(&input)
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap(),
        receipt
    );
    sqlx::query("UPDATE submission_grants SET expires_at=unixepoch()-1 WHERE id=$1")
        .bind(replacement.grant_id)
        .execute(f.store.pool())
        .await
        .unwrap();
    assert_eq!(
        send()
            .header("scena-submissions", &new_scope)
            .json(&input)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        h.post(&format!("{item}/complete"))
            .bearer_auth(&worker)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let watching = tokio::spawn(
        h.post(&format!("{queue}/watch"))
            .bearer_auth(&worker)
            .send(),
    );
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert_eq!(revoke(&processor).send().await.unwrap().status(), 204);
    assert_eq!(watching.await.unwrap().unwrap().status(), 403);
    assert_eq!(
        h.post(&item)
            .bearer_auth(&worker)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    // Submission grants cannot keep an artifact readable after base access is revoked.
    create("process")
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    sqlx::query("DELETE FROM artifact_grants WHERE review=$1 AND user_id=$2")
        .bind(&f.id)
        .bind(&user)
        .execute(f.store.pool())
        .await
        .unwrap();
    assert_eq!(
        h.post(&item)
            .bearer_auth(&worker)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let reopened = f.database.open().await;
    assert_eq!(
        serde_json::to_value(
            reopened
                .submission(&f.id, reference.split_once('/').unwrap().1, Caller::Owner)
                .await
                .unwrap()
        )
        .unwrap()["status"],
        "completed"
    );
}
#[tokio::test]
async fn sqlite_authenticated_upgrade_initializes_connections_for_existing_reviews() {
    let mut f = Fixture::new().await;
    if !matches!(&f.database, Database::Sqlite(_)) {
        return;
    }
    // The protected volume predates optional external connections. Opening it
    // must initialize the schema without requiring a new artifact or grant.
    sqlx::query("DROP TABLE preview_connections")
        .execute(f.store.pool())
        .await
        .unwrap();
    for _ in 0..2 {
        f.store.pool().close().await;
        f.store = f.database.open().await;
        f.store.init_access().await.unwrap();
    }
    crate::store::hosted_publication::install(f.store.pool())
        .await
        .unwrap();
    let h = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let api = format!("/api/reviews/{}", f.id);
    let read = || h.get(&api).bearer_auth(&owner);
    let snapshot: Value = read()
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(snapshot["revision"], f.rev);
    assert!(snapshot["connect"].is_null());
    let published: Value = h
        .post("/api/publish")
        .bearer_auth(&owner)
        .json(&json!({"html":"<!doctype html><p>Updated contents</p>","review":f.id}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(published["review_id"], f.id);
    assert_ne!(published["revision"], f.rev);
    let updated: Value = read()
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(updated["revision"], published["revision"]);
    assert!(updated["connect"].is_null());
    assert_eq!(
        h.post(&format!("{api}/delete"))
            .bearer_auth(&owner)
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    assert_eq!(read().send().await.unwrap().status(), 404);
}

#[tokio::test]
async fn authenticated_connect_tickets_bind_revision_reader_and_grant() {
    let f = Fixture::new().await;
    let h = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let viewer = cli(&f.store, "member").await;
    let html = r#"<meta name="scena:connect" content="https://api.example.org"><p>Live data</p>"#;
    let publish = |origins: Value| {
        h.post("/api/publish")
            .bearer_auth(&owner)
            .json(&json!({"html":html,"review":f.id,"allow_connect":origins}))
    };
    assert_eq!(
        publish(json!(["https://wrong.example.org"]))
            .send()
            .await
            .unwrap()
            .status(),
        400
    );
    assert_eq!(
        publish(json!(["https://api.example.org"]))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let api = format!("/api/reviews/{}", f.id);
    let snap: Value = h
        .get(&format!("{api}?defer_preview=true"))
        .bearer_auth(&viewer)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = snap["connect"]["id"].as_str().unwrap();
    let revision = &snap["revision"];
    let issue = |connect: Value| {
        h.post(&format!("{api}/preview-ticket"))
            .bearer_auth(&viewer)
            .json(&json!({"revision":revision,"connect":connect}))
    };
    let request_preview = |url: &str| {
        h.client
            .get(format!(
                "{}{}",
                h.base,
                url.strip_prefix("https://preview.example.org").unwrap()
            ))
            .header("host", "preview.example.org")
            .header("sec-fetch-dest", "iframe")
    };
    let thumbnail: Value = h
        .get(&format!("{api}/thumbnail"))
        .bearer_auth(&viewer)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let offline = thumbnail["url"].as_str().unwrap();
    let forged = request_preview(&format!("{offline}&connect={id}"))
        .send()
        .await
        .unwrap();
    assert_eq!(forged.status(), 404);
    let response = request_preview(offline).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert!(
        response.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("connect-src 'none';")
    );
    let ticket: Value = issue(json!(id))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let online = ticket["url"].as_str().unwrap();
    assert_eq!(
        request_preview(online.split('&').next().unwrap())
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let response = request_preview(online).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert!(
        response.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("connect-src https://api.example.org;")
    );
    assert_eq!(request_preview(online).send().await.unwrap().status(), 404);
    let ticket: Value = issue(json!(id))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let online = ticket["url"].as_str().unwrap();
    assert_eq!(publish(json!([])).send().await.unwrap().status(), 200);
    assert_eq!(request_preview(online).send().await.unwrap().status(), 403);
    assert_eq!(issue(json!(id)).send().await.unwrap().status(), 403);
}
#[tokio::test]
async fn catalog_thumbnail_requires_view_access_and_issues_one_use_tickets() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    agent_comment(
        &mut tx,
        &f.owner,
        &f.id,
        &Uuid::new_v4().to_string(),
        "intro".into(),
        "Private comment",
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let h = Http::start(&f).await;
    let viewer = cli(&f.store, "member").await;
    let outsider = cli(&f.store, "outsider").await;
    let list = h
        .get("/api/reviews")
        .bearer_auth(&viewer)
        .send()
        .await
        .unwrap()
        .json::<Vec<ReviewSummary>>()
        .await
        .unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].latest_message.as_deref(), Some("Private comment"));
    let path = format!("/api/reviews/{}/thumbnail", f.id);
    assert_eq!(h.get(&path).send().await.unwrap().status(), 401);
    assert_eq!(
        h.get(&path)
            .bearer_auth(&outsider)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let thumbnail = h
        .get(&path)
        .bearer_auth(&viewer)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    assert_eq!(thumbnail.headers()["cache-control"], "no-store");
    let thumbnail = thumbnail.json::<Value>().await.unwrap();
    let url = thumbnail["url"].as_str().unwrap();
    let preview_path = url.strip_prefix("https://preview.example.org").unwrap();
    assert!(preview_path.starts_with(&format!("/preview/{}/{}?ticket=", f.artifact, f.rev)));
    let preview = || {
        h.client
            .get(format!("{}{preview_path}", h.base))
            .header("host", "preview.example.org")
            .header("sec-fetch-dest", "iframe")
    };
    let res = preview().send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert!(
        res.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("sandbox allow-scripts")
    );
    assert!(res.text().await.unwrap().contains("<p>private</p>"));
    assert_eq!(preview().send().await.unwrap().status(), 404);
}

#[tokio::test]
async fn hosted_agent_routes_attribute_cli_comments_and_replies_to_the_accounts_agent() {
    let f = Fixture::new().await;
    let h = Http::start(&f).await;
    let token = cli(&f.store, "owner").await;
    let review = format!("/api/reviews/{}", f.id);
    let comment = json!({"attempt":Uuid::new_v4(),"anchor":"intro","body":"Agent comment"});
    let post = |path: String, body: Value| {
        let req = h.post(&path).bearer_auth(&token).json(&body);
        async move {
            req.send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        }
    };
    let thread = post(format!("{review}/agent/threads"), comment.clone()).await;
    assert_eq!(thread["actor"]["role"], "agent");
    assert_eq!(thread["actor"]["name"], "owner");
    assert_eq!(
        post(format!("{review}/agent/threads"), comment).await,
        thread
    );

    let id = thread["thread"].as_str().unwrap();
    let path = format!("/api/threads/{}/{id}/agent/replies", f.id);
    let reply = post(
        path.clone(),
        json!({"attempt":Uuid::new_v4(),"body":"Agent reply"}),
    )
    .await;
    assert_eq!(reply["actor"], thread["actor"]);

    // Older CLI agent replies used the same attribution as the regular reply route.
    let legacy = json!({"attempt":Uuid::new_v4(),"body":"Previous reply"});
    let previous = post(format!("{review}/threads/{id}/replies"), legacy.clone()).await;
    assert_eq!(previous["actor"]["role"], "reviewer");
    assert_eq!(post(path, legacy).await, previous);
}

#[tokio::test]
async fn hosted_thread_deletion_respects_account_ownership_and_management() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Editor, false)
        .await
        .unwrap();
    grant(&mut tx, &f.id, "outsider", ArtifactRole::Commenter, false)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE hosted_users SET display_name='Same name' WHERE id IN ('member','outsider')",
    )
    .execute(&mut *tx)
    .await
    .unwrap();

    if matches!(f.database, Database::Sqlite(_)) {
        // Exercise startup on a protected volume created before deletion support.
        sqlx::raw_sql(
            "ALTER TABLE threads DROP COLUMN deleted;
             ALTER TABLE replies DROP COLUMN deleted;
             DROP TABLE deleted_thread_attempts;",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    tx.commit().await.unwrap();
    if matches!(f.database, Database::Sqlite(_)) {
        f.store.init_access().await.unwrap();
    }

    let h = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let member = cli(&f.store, "member").await;
    let outsider = cli(&f.store, "outsider").await;
    let review = format!("/api/reviews/{}", f.id);
    let input = json!({
        "attempt":Uuid::new_v4(),"revision":f.rev,"body":"First comment",
        "target":{"anchor":"intro","label":"Introduction","quote":"","before":"","after":"","truncated":false}
    });
    let root: Value = h
        .post(&format!("{review}/threads"))
        .bearer_auth(&member)
        .json(&input)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = root["thread"].as_str().unwrap();
    let reply_body = json!({"attempt":Uuid::new_v4(),"body":"Response from a different account"});
    let reply: Value = h
        .post(&format!("{review}/threads/{id}/replies"))
        .bearer_auth(&outsider)
        .json(&reply_body)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let post = |token: &str, body: Value| {
        let req = h
            .post(&format!("{review}/threads/{id}/delete"))
            .bearer_auth(token)
            .json(&body);
        async move { req.send().await.unwrap().status().as_u16() }
    };

    let reply_delete = json!({"kind":"reply","id":reply["id"]});
    let thread_delete = json!({"kind":"thread","message_count":2});
    assert_eq!(post(&outsider, json!({"kind":"comment"})).await, 403);
    assert_eq!(post(&owner, reply_delete.clone()).await, 403);
    assert_eq!(post(&member, thread_delete.clone()).await, 403);
    assert_eq!(post(&member, json!({"kind":"comment"})).await, 204);
    let current: Value = h
        .get(&review)
        .bearer_auth(&outsider)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let thread = &current["threads"][0];
    assert_eq!(thread["body"], "");
    assert_eq!(thread["deleted"], true);
    assert_eq!(thread["replies"][0]["body"], reply_body["body"]);
    assert_eq!(thread["replies"][0]["can_delete"], true);
    assert_eq!(post(&outsider, reply_delete.clone()).await, 204);
    assert_eq!(post(&outsider, reply_delete).await, 204);
    assert_eq!(post(&member, thread_delete.clone()).await, 403);

    let mut tx = f.store.access_tx().await.unwrap();
    observe_start(&mut tx, &f.owner, &f.id, id).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        post(&owner, json!({"kind":"thread","message_count":1})).await,
        409
    );
    assert_eq!(post(&owner, thread_delete).await, 204);
    assert!(matches!(
        f.store.lookup(&f.id, id).await,
        Err(StoreError::NotFound)
    ));
    assert_eq!(
        h.post(&format!("{review}/threads"))
            .bearer_auth(&member)
            .json(&input)
            .send()
            .await
            .unwrap()
            .status(),
        422
    );
}

#[tokio::test]
async fn private_http_routes_conceal_other_organizations_and_scope_service_actions() {
    let f = Fixture::new().await;
    let h = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let outsider = cli(&f.store, "outsider").await;
    let review = format!("/api/reviews/{}", f.id);
    let list = h
        .get("/api/reviews")
        .bearer_auth(&outsider)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(list, json!([]));
    let thread = Uuid::new_v4();
    for path in [
        review.clone(),
        format!("{review}/export"),
        format!("{review}/events"),
        format!("{review}/access"),
        format!("{review}/access/people?q=owner"),
        format!("/api/threads/{}/{thread}", f.id),
    ] {
        let res = h.get(&path).bearer_auth(&outsider).send().await.unwrap();
        assert_eq!(res.status(), 404, "{path}");
    }
    let attempt = Uuid::new_v4().to_string();
    let reply = json!({"attempt":attempt,"body":"reply"});
    let target = json!({"anchor":"intro","label":"Introduction","quote":"","before":"","after":"","truncated":false});
    let attach = json!({"revision":f.rev,"target":target});
    let input = json!({"attempt":attempt,"revision":f.rev,"target":target,"body":"comment"});
    for (path, body) in [
        (format!("{review}/threads"), input),
        (format!("{review}/threads/{thread}/attach"), attach),
        (format!("{review}/threads/{thread}/resolve"), json!({})),
        (format!("{review}/threads/{thread}/reopen"), json!({})),
        (format!("{review}/threads/{thread}/replies"), reply.clone()),
        (
            format!("/api/threads/{}/{thread}/agent/replies", f.id),
            reply,
        ),
        (
            format!("{review}/agent/threads"),
            json!({"attempt":attempt,"body":"text","anchor":"intro"}),
        ),
        (
            format!("{review}/observations/{thread}"),
            json!({"revision":f.rev,"status":"attached"}),
        ),
        (
            format!("{review}/preview-ticket"),
            json!({"revision":f.rev}),
        ),
        (format!("/api/threads/{}/{thread}", f.id), json!({})),
        (
            "/api/publish".into(),
            json!({"review":f.id,"html":"<!doctype html><html><body>revision</body></html>"}),
        ),
    ] {
        let res = h
            .post(&path)
            .bearer_auth(&outsider)
            .json(&body)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 404, "{path}: {}", res.text().await.unwrap());
    }
    let service = h
        .post(&format!("{review}/automation"))
        .bearer_auth(&owner)
        .json(&json!({"role":"viewer","expires_in":600}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    let token = service["token"].as_str().unwrap();
    assert_eq!(
        h.get(&review)
            .bearer_auth(token)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        h.post(&format!("{review}/agent/threads"))
            .bearer_auth(token)
            .json(&json!({"attempt":attempt,"body":"new","anchor":"intro"}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let mut stream = h
        .get(&format!("{review}/events"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    assert!(String::from_utf8_lossy(&stream.chunk().await.unwrap().unwrap()).contains("refresh"));
    let revoke = format!(
        "{review}/automation/{}/revoke",
        service["id"].as_str().unwrap()
    );
    assert_eq!(
        h.post(&revoke)
            .bearer_auth(&owner)
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    assert!(String::from_utf8_lossy(&stream.chunk().await.unwrap().unwrap()).contains("revoked"));
    assert!(stream.chunk().await.unwrap().is_none());
    assert_eq!(
        h.get(&review)
            .bearer_auth(token)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
}

#[tokio::test]
async fn event_streams_reject_a_full_credential_and_release_disconnected_slots() {
    use crate::service::hosted_access::MAX_STREAMS_PER_CREDENTIAL;

    let f = Fixture::new().await;
    let h = Http::start(&f).await;
    let token = cli(&f.store, "owner").await;
    let path = format!("/api/reviews/{}/events", f.id);
    let connect = || async { h.get(&path).bearer_auth(&token).send().await.unwrap() };
    let mut active = Vec::new();
    for _ in 0..MAX_STREAMS_PER_CREDENTIAL {
        active.push(connect().await.error_for_status().unwrap());
    }
    let denied = connect().await;
    assert_eq!(denied.status(), 429);
    assert_eq!(denied.headers()["retry-after"], "1");

    drop(active.pop());
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            let response = connect().await;
            if response.status() == 200 {
                break;
            }
            assert_eq!(response.status(), 429);
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn event_stream_closes_on_a_storage_error_and_reconnects_without_revocation() {
    let f = Fixture::new().await;
    let h = Http::start(&f).await;
    let token = cli(&f.store, "owner").await;
    let review = format!("/api/reviews/{}", f.id);
    let path = format!("{review}/events");
    let connect = || async {
        h.get(&path)
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
    };
    let mut stream = connect().await;
    assert!(String::from_utf8_lossy(&stream.chunk().await.unwrap().unwrap()).contains("refresh"));

    sqlx::query("ALTER TABLE access_observations RENAME TO unavailable_observations")
        .execute(f.store.pool())
        .await
        .unwrap();
    assert!(stream.chunk().await.unwrap().is_none());
    assert_eq!(
        h.get(&review)
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );

    sqlx::query("ALTER TABLE unavailable_observations RENAME TO access_observations")
        .execute(f.store.pool())
        .await
        .unwrap();
    let mut recovered = connect().await;
    assert!(
        String::from_utf8_lossy(&recovered.chunk().await.unwrap().unwrap()).contains("refresh")
    );
}

#[tokio::test]
async fn event_stream_delivers_an_observation_to_an_authorized_peer() {
    let f = Fixture::new().await;
    let h = Http::start(&f).await;
    let token = cli(&f.store, "owner").await;
    let thread = f
        .store
        .comment(
            &f.id,
            &Uuid::new_v4().to_string(),
            "intro".into(),
            "Review this",
        )
        .await
        .unwrap();
    let mut stream = h
        .get(&format!("/api/reviews/{}/events", f.id))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    assert!(String::from_utf8_lossy(&stream.chunk().await.unwrap().unwrap()).contains("refresh"));

    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    let (request, _) = observe_start(&mut tx, &f.member, &f.id, &thread.thread)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    let event = stream.chunk().await.unwrap().unwrap();
    let event = String::from_utf8_lossy(&event);
    assert!(event.contains("event: observe"));
    assert!(event.contains(&request));
    let observer = f
        .store
        .hosted_principal(&token, false)
        .await
        .unwrap()
        .unwrap();
    let mut tx = f.store.access_tx().await.unwrap();
    observe_submit(&mut tx, &observer, &f.id, &request, &f.rev, "attached")
        .await
        .unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn live_browser_downgrade_then_logout_closes_stream_and_outstanding_preview() {
    let f = Fixture::new().await;
    let h = Http::start(&f).await;
    let mut tx = f.store.access_tx().await.unwrap();
    set_audience(
        &mut tx,
        &f.owner,
        &f.id,
        Audience {
            audience: "organization".into(),
            organization_role: ArtifactRole::Viewer,
        },
    )
    .await
    .unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Editor, false)
        .await
        .unwrap();
    let token = secret();
    sqlx::query("UPDATE hosted_credentials SET digest=$1 WHERE id=$2")
        .bind(hosted_auth::credential_digest(&token))
        .bind(&f.member.credential_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let cookie = format!("__Host-scena-session={token}");
    let path = format!("/api/reviews/{}", f.id);
    let mut stream = h
        .get(&format!("{path}/events"))
        .header("cookie", &cookie)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    assert!(String::from_utf8_lossy(&stream.chunk().await.unwrap().unwrap()).contains("refresh"));
    let mut tx = f.store.access_tx().await.unwrap();
    update_grant(
        &mut tx,
        &f.owner,
        &f.id,
        "member",
        GrantUpdate {
            role: None,
            manage_access: false,
        },
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    assert!(
        String::from_utf8_lossy(&stream.chunk().await.unwrap().unwrap()).contains("event: access")
    );
    let snapshot = h
        .get(&path)
        .header("cookie", &cookie)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(snapshot["role"], "viewer");
    let preview = snapshot["preview"]
        .as_str()
        .unwrap()
        .strip_prefix("https://preview.example.org")
        .unwrap();
    let p = f
        .store
        .hosted_principal(&token, true)
        .await
        .unwrap()
        .unwrap();
    let logout = h
        .post("/api/auth/logout")
        .header("cookie", &cookie)
        .header("origin", "https://app.example.org")
        .header("x-scena-csrf", p.csrf_token().unwrap())
        .send()
        .await
        .unwrap();
    assert!(logout.status().is_success());
    assert!(
        String::from_utf8_lossy(&stream.chunk().await.unwrap().unwrap()).contains("event: revoked")
    );
    assert!(stream.chunk().await.unwrap().is_none());
    assert_eq!(
        h.client
            .get(format!("{}{preview}", h.base))
            .header("host", "preview.example.org")
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        h.get(&path)
            .header("cookie", cookie)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
}

#[tokio::test]
async fn canvas_roles_grant_artifact_access_with_an_independent_edit_and_manage_policy() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let board = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Private canvas"})).unwrap(),
    )
    .await
    .unwrap();
    let id = &board.id;
    let put = |version, objects| {
        serde_json::from_value(json!({"version":version,"put":objects})).unwrap()
    };
    let note = json!({"id":"note","kind":"note","x":20,"y":40,"w":10,"h":10});
    let reference = json!({"id":"ref","kind":"artifact","x":0,"y":0,"w":80,"h":50,"review":f.id});
    let hidden_thread = json!({"id":"private_thread","kind":"thread","x":4,"y":6,"w":10,"h":10,"anchor":"ref","messages":[{"name":"Owner","text":"Private feedback"}]});
    boards::mutate(
        &mut tx,
        Some(&f.owner),
        id,
        put(1, vec![note.clone(), reference, hidden_thread]),
        None,
    )
    .await
    .unwrap();
    assert!(matches!(
        boards::snapshot(&mut tx, Some(&f.member), id).await,
        Err(StoreError::NotFound)
    ));
    let board_grant =
        |role| serde_json::from_value(json!({"user_id":"member","role":role})).unwrap();
    boards::update_grant(&mut tx, &f.owner, id, board_grant("viewer"))
        .await
        .unwrap();
    let member = boards::snapshot(&mut tx, Some(&f.member), id)
        .await
        .unwrap();
    assert_eq!(member.role, ArtifactRole::Viewer);
    assert_eq!(member.objects.len(), 3);
    assert_eq!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Viewer
    );
    assert_eq!(list(&mut tx, &f.member).await.unwrap().len(), 1);
    assert!(matches!(
        boards::mutate(
            &mut tx,
            Some(&f.member),
            id,
            put(2, vec![note.clone()]),
            None
        )
        .await,
        Err(StoreError::Forbidden)
    ));
    boards::update_grant(&mut tx, &f.owner, id, board_grant("commenter"))
        .await
        .unwrap();
    assert!(matches!(
        boards::mutate(
            &mut tx,
            Some(&f.member),
            id,
            put(2, vec![note.clone()]),
            None
        )
        .await,
        Err(StoreError::Forbidden)
    ));
    let mut thread = json!({"id":"comment","kind":"thread","x":4,"y":6,"w":10,"h":10,"messages":[{"name":"Spoofed","text":"Board feedback"}]});
    let member = boards::mutate(
        &mut tx,
        Some(&f.member),
        id,
        put(2, vec![thread.clone()]),
        None,
    )
    .await
    .unwrap();
    assert_eq!(member.objects.len(), 4);
    let accepted = serde_json::to_value(
        member
            .objects
            .iter()
            .find(|object| object.id == "comment")
            .unwrap(),
    )
    .unwrap();
    assert_eq!(accepted["messages"][0]["name"], "member");
    thread["messages"][0]["text"] = json!("Replaced");
    assert!(matches!(
        boards::mutate(&mut tx, Some(&f.member), id, put(3, vec![thread]), None).await,
        Err(StoreError::Forbidden)
    ));
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    let member = boards::snapshot(&mut tx, Some(&f.member), id)
        .await
        .unwrap();
    assert_eq!(member.objects.len(), 4);
    boards::update_grant(&mut tx, &f.owner, id, board_grant("editor"))
        .await
        .unwrap();
    let caps = authorize(&mut tx, &f.member, &f.id, Action::View)
        .await
        .unwrap();
    assert_eq!(caps.role, ArtifactRole::Commenter);
    assert!(!caps.edit && !caps.manage_access);
    boards::update_grant(
        &mut tx,
        &f.owner,
        id,
        serde_json::from_value(json!({"user_id":"member","role":null})).unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Viewer
    );
    let outsider = boards::list(&mut tx, Some(&f.outsider)).await.unwrap();
    assert!(outsider.is_empty());
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn canvas_covers_use_only_direct_artifacts_the_reader_can_view() {
    use crate::store::boards;
    async fn cover(tx: &mut Tx, reader: &Principal, id: &str) -> Value {
        serde_json::to_value(boards::cover(tx, Some(reader), id).await.unwrap()).unwrap()
    }
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let (other, rev, _, _, _) = publish(
        &f.store,
        &mut tx,
        &f.owner,
        f.store
            .prepare_revision(doc("shared"), None, None)
            .await
            .unwrap(),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    grant(&mut tx, &other, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    let create = |title, objects: Vec<Value>| {
        serde_json::from_value(json!({"title":title,"objects":objects})).unwrap()
    };
    let first = json!({"id":"z","kind":"artifact","x":1,"y":2,"w":80,"h":60,"review":other});
    let chosen =
        json!({"id":"a","kind":"artifact","x":3,"y":4,"w":80,"h":60,"review":f.id,"cover":true});
    let child = boards::create(
        &mut tx,
        Some(&f.owner),
        create("Child", vec![first.clone(), chosen.clone()]),
    )
    .await
    .unwrap();
    let card = json!({"id":"nested","kind":"canvas","x":1,"y":2,"w":80,"h":60,"board":child.id});
    let parent = boards::create(
        &mut tx,
        Some(&f.owner),
        create("Parent", vec![card.clone()]),
    )
    .await
    .unwrap();
    let grant_member =
        |role| serde_json::from_value(json!({"user_id":"member","role":role})).unwrap();
    boards::update_grant(&mut tx, &f.owner, &parent.id, grant_member("editor"))
        .await
        .unwrap();
    assert_eq!(
        cover(&mut tx, &f.owner, &parent.id).await,
        json!({"title":"Parent","review":null,"revision":null,"can_delete":true})
    );
    assert!(matches!(
        boards::cover(&mut tx, Some(&f.member), &child.id).await,
        Err(StoreError::NotFound)
    ));
    let mut duplicate = card;
    duplicate["id"] = json!("copy");
    let edit = serde_json::from_value(json!({"version":parent.version,"put":[duplicate]})).unwrap();
    assert!(matches!(
        boards::mutate(&mut tx, Some(&f.member), &parent.id, edit, None).await,
        Err(StoreError::NotFound)
    ));
    // Simulate a pre-inheritance canvas with one unapproved reference and old grants.
    sqlx::query("DELETE FROM board_review_shares WHERE board_id=$1 AND review=$2")
        .bind(&child.id)
        .bind(&f.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    boards::grant(
        &mut tx,
        &child.id,
        "member",
        Some(ArtifactRole::Viewer),
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        cover(&mut tx, &f.owner, &child.id).await,
        json!({"title":"Child","review":f.id,"revision":f.rev,"can_delete":true})
    );
    let mut fallback = json!({"title":"Child","review":other,"revision":rev,"can_delete":false});
    assert_eq!(cover(&mut tx, &f.member, &child.id).await, fallback);
    boards::grant(
        &mut tx,
        &child.id,
        "member",
        Some(ArtifactRole::Editor),
        false,
    )
    .await
    .unwrap();
    let restricted = boards::snapshot(&mut tx, Some(&f.member), &child.id)
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(restricted).unwrap()["cover_locked"],
        true
    );
    let mut conflict = first;
    conflict["cover"] = json!(true);
    let edit = serde_json::from_value(json!({"version":child.version,"put":[conflict]})).unwrap();
    assert!(matches!(
        boards::mutate(&mut tx, Some(&f.owner), &child.id, edit, None).await,
        Err(StoreError::Invalid)
    ));
    let mut cleared = chosen;
    cleared.as_object_mut().unwrap().remove("cover");
    let edit = serde_json::from_value(json!({"version":child.version,"put":[cleared]})).unwrap();
    let saved = boards::mutate(&mut tx, Some(&f.owner), &child.id, edit, None)
        .await
        .unwrap();
    // z was inserted before a. A later upsert keeps this order.
    fallback["can_delete"] = json!(true);
    assert_eq!(cover(&mut tx, &f.owner, &child.id).await, fallback);
    let remove =
        serde_json::from_value(json!({"version":saved.summary.version,"remove":["z"]})).unwrap();
    boards::mutate(&mut tx, Some(&f.owner), &child.id, remove, None)
        .await
        .unwrap();
    assert_eq!(cover(&mut tx, &f.owner, &child.id).await["review"], f.id);
}

#[tokio::test]
async fn board_event_stream_requires_current_access() {
    let f = Fixture::new().await;
    let http = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let member = cli(&f.store, "member").await;
    let board: Value = http
        .post("/api/boards")
        .bearer_auth(&owner)
        .json(&json!({"title":"Live canvas","objects":[
            {"id":"preview","kind":"artifact","x":0,"y":0,"w":300,"h":200,"review":f.id},
            {"id":"mark","kind":"rect","x":10,"y":20,"w":30,"h":40,"anchor":"preview"},
            {"id":"note","kind":"note","x":500,"y":20,"w":100,"h":80,"text":"Shared"}
        ]}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let path = format!("/api/boards/{}", board["id"].as_str().unwrap());
    let events = format!("{path}/events");
    let presence = format!("{path}/presence");
    assert_eq!(
        http.get(&events)
            .bearer_auth(&member)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        http.post(&format!("{path}/access"))
            .bearer_auth(&owner)
            .json(&json!({"user_id":"member","role":"viewer"}))
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    let mut stream = http
        .get(&events)
        .bearer_auth(&member)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    assert!(
        String::from_utf8_lossy(&stream.chunk().await.unwrap().unwrap()).contains("data: refresh")
    );
    assert_eq!(
        http.post(&presence)
            .bearer_auth(&member)
            .json(&json!({"session":"viewer","name":"spoofed","agent":false,
                "selection":["preview","mark","note","unknown"]}))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let update = stream.chunk().await.unwrap().unwrap();
    assert!(String::from_utf8_lossy(&update).contains("event: presence"));
    let participants: Value = http
        .get(&presence)
        .bearer_auth(&member)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        participants[0]["selection"],
        json!(["preview", "mark", "note"])
    );
    let snapshot: Value = http
        .get(&path)
        .bearer_auth(&owner)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(snapshot["presence"][0]["name"], "member");
    assert_eq!(snapshot["presence"][0]["agent"], true);
    assert_eq!(
        snapshot["presence"][0]["selection"],
        json!(["preview", "mark", "note"])
    );
    assert_eq!(
        http.post(&format!("{path}/access"))
            .bearer_auth(&owner)
            .json(&json!({"user_id":"member","role":null}))
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    let revoked = stream.chunk().await.unwrap().unwrap();
    assert!(String::from_utf8_lossy(&revoked).contains("event: revoked"));
    assert!(stream.chunk().await.unwrap().is_none());
    let snapshot: Value = http
        .get(&path)
        .bearer_auth(&owner)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(snapshot["presence"], json!([]));
    assert_eq!(
        http.get(&presence)
            .bearer_auth(&member)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let participants: Value = http
        .get(&presence)
        .bearer_auth(&owner)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(participants, json!([]));
}

#[tokio::test]
async fn board_deferred_previews_use_independent_tickets_and_check_access() {
    let f = Fixture::new().await;
    let http = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let outsider = cli(&f.store, "outsider").await;
    let review = format!("/api/reviews/{}", f.id);
    let deferred = format!("{review}?defer_preview=true");
    let state: Value = http
        .get(&deferred)
        .bearer_auth(&owner)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let path = format!("/preview/{}/{}", f.artifact, f.rev);
    assert_eq!(
        state["preview"],
        format!("https://preview.example.org{path}")
    );
    assert_eq!(
        http.get(&deferred)
            .bearer_auth(&outsider)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let mut urls = Vec::new();
    for _ in 0..2 {
        let ticket: Value = http
            .post(&format!("{review}/preview-ticket"))
            .bearer_auth(&owner)
            .json(&json!({ "revision": f.rev }))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        urls.push(url::Url::parse(ticket["url"].as_str().unwrap()).unwrap());
    }
    assert_ne!(urls[0], urls[1]);
    let mut tx = f.store.access_tx().await.unwrap();
    for url in urls {
        assert_eq!(url.path(), path);
        let proof = url.query().unwrap().strip_prefix("ticket=").unwrap();
        consume_ticket(&mut tx, &f.artifact, &f.rev, proof)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn hosted_board_requests_check_recipient_access_at_send_and_read() {
    let fixture = Fixture::new().await;
    let http = Http::start(&fixture).await;
    let owner = cli(&fixture.store, "owner").await;
    let member = cli(&fixture.store, "member").await;
    let outsider = cli(&fixture.store, "outsider").await;
    let board: Value = http
        .post("/api/boards")
        .bearer_auth(&owner)
        .json(&json!({
            "title":"Private canvas",
            "objects":[
                {"id":"preview","kind":"artifact","x":0,"y":0,"w":300,"h":200,"review":fixture.id},
                {"id":"mark","kind":"rect","x":10,"y":20,"w":30,"h":40,"anchor":"preview"}
            ]
        }))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let path = format!("/api/boards/{}", board["id"].as_str().unwrap());
    let requests = format!("{path}/requests");
    for user in ["member", "outsider"] {
        assert_eq!(
            http.post(&format!("{path}/access"))
                .bearer_auth(&owner)
                .json(&json!({"user_id":user,"role":"viewer"}))
                .send()
                .await
                .unwrap()
                .status(),
            if user == "member" { 204 } else { 404 }
        );
    }
    let mut tx = fixture.store.access_tx().await.unwrap();
    sqlx::query("DELETE FROM board_review_shares WHERE board_id=$1")
        .bind(board["id"].as_str().unwrap())
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let session = Uuid::new_v4().to_string();
    assert_eq!(
        http.post(&format!("{path}/presence"))
            .bearer_auth(&member)
            .json(&json!({"session":session}))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let input = json!({
        "attempt":Uuid::new_v4(),
        "version":board["version"],
        "selection":["mark"],
        "agent_session":session,
        "message":"Private feedback"
    });
    assert_eq!(
        http.post(&requests)
            .bearer_auth(&owner)
            .json(&input)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let mut tx = fixture.store.access_tx().await.unwrap();
    grant(&mut tx, &fixture.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        http.post(&requests)
            .bearer_auth(&member)
            .json(&input)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let receipt: Value = http
        .post(&requests)
        .bearer_auth(&owner)
        .json(&input)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        http.post(&format!("{path}/presence"))
            .bearer_auth(&member)
            .json(&json!({"session":session,"leave":true}))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let recovered: Value = http
        .post(&requests)
        .bearer_auth(&owner)
        .json(&input)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(recovered, receipt);
    let request_id = receipt["id"].as_str().unwrap();
    assert_eq!(receipt["sent_by_you"], true);
    assert_eq!(receipt["sender_name"], "owner");
    let detail = format!("{requests}/{request_id}");
    for token in [&owner, &outsider] {
        assert_eq!(
            http.get(&detail)
                .bearer_auth(token)
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }
    let progress = format!("{detail}/progress");
    for token in [&owner, &outsider] {
        assert_eq!(
            http.post(&progress)
                .bearer_auth(token)
                .json("working")
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }
    assert_eq!(
        http.post(&progress)
            .bearer_auth(&member)
            .json("working")
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    let delivered: Value = http
        .get(&format!("{requests}/watch?agent_session={session}"))
        .bearer_auth(&member)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(delivered["request"], receipt["request"]);
    let frozen: Value = http
        .get(&detail)
        .bearer_auth(&member)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(frozen["sent_by_you"], false);
    assert_eq!(frozen["sender_name"], "owner");
    assert_eq!(frozen["status"], "working");
    assert_eq!(frozen["objects"].as_array().unwrap().len(), 2);
    assert!(
        frozen["objects"]
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["revision"] == fixture.rev)
    );

    let mut tx = fixture.store.access_tx().await.unwrap();
    sqlx::query("DELETE FROM artifact_grants WHERE review=$1 AND user_id='member'")
        .bind(&fixture.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        http.get(&detail)
            .bearer_auth(&member)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        http.post(&format!("{detail}/ack"))
            .bearer_auth(&member)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let hidden: Value = http
        .get(&requests)
        .bearer_auth(&member)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(hidden["requests"], json!([]));
}

#[tokio::test]
async fn hosted_board_dispatch_stream_is_scoped_and_revocable() {
    use std::time::Duration;
    use tokio::time::timeout;

    async fn event(stream: &mut reqwest::Response) -> String {
        let mut data = Vec::new();
        while !data.ends_with(b"\n\n") || !data.starts_with(b"event:") {
            let chunk = stream.chunk().await.unwrap().expect("queue event missing");
            data.extend(chunk);
            if data.starts_with(b":") && data.ends_with(b"\n\n") {
                data.clear();
            }
        }
        String::from_utf8(data).unwrap()
    }

    let fixture = Fixture::new().await;
    let http = Http::start(&fixture).await;
    let owner = cli(&fixture.store, "owner").await;
    let member = cli(&fixture.store, "member").await;
    let second_member = cli(&fixture.store, "member").await;
    let outsider = cli(&fixture.store, "outsider").await;
    let board: Value = http
        .post("/api/boards")
        .bearer_auth(&owner)
        .json(&json!({"title":"Dispatch stream"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let api = format!("/api/boards/{}", board["id"].as_str().unwrap());
    let requests = format!("{api}/requests");
    let listener = format!("{requests}/listener");
    let session = Uuid::new_v4();
    let events = format!("{requests}/events?agent_session={session}");
    let watch = format!("{requests}/watch?agent_session={session}&include_default=true&wait=false");
    assert_eq!(
        http.post(&format!("{api}/access"))
            .bearer_auth(&owner)
            .json(&json!({"user_id":"member","role":"viewer"}))
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    let presence = format!("{api}/presence");
    let registration = json!({"session":session});
    assert_eq!(
        http.post(&listener)
            .bearer_auth(&member)
            .json(&registration)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        http.post(&presence)
            .bearer_auth(&member)
            .json(&registration)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        http.post(&listener)
            .bearer_auth(&member)
            .json(&registration)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(http.get(&events).send().await.unwrap().status(), 401);
    for token in [&owner, &outsider, &second_member] {
        assert_eq!(
            http.get(&events)
                .bearer_auth(token)
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        assert_eq!(
            http.post(&listener)
                .bearer_auth(token)
                .json(&registration)
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }
    sqlx::query("INSERT INTO hosted_users(id,issuer,subject,display_name) VALUES('browser','https://issuer.example.org','browser','Browser')")
        .execute(fixture.store.pool()).await.unwrap();
    let browser_token = fixture
        .store
        .complete_oidc_login(
            hosted_auth::Identity {
                issuer: "https://issuer.example.org".into(),
                subject: "browser".into(),
                email: None,
                display_name: "Browser".into(),
                hosted_domain: None,
            },
            None,
            None,
            "provider",
            None,
        )
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    assert_eq!(
        http.get(&events)
            .header("cookie", format!("__Host-scena-session={browser_token}"))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let mut stream = http
        .get(&events)
        .bearer_auth(&member)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    assert!(event(&mut stream).await.starts_with("event: queue"));
    let send = |session: Option<Uuid>| {
        http.post(&requests).bearer_auth(&owner).json(&json!({
            "attempt":Uuid::new_v4(),
            "version":board["version"],
            "region":{"x":0,"y":0,"w":100,"h":100},
            "agent_session":session,
            "message":"Private context"
        }))
    };
    // Another account's default queue must not wake this listener.
    assert_eq!(send(None).send().await.unwrap().status(), 202);
    assert!(
        timeout(Duration::from_millis(200), stream.chunk())
            .await
            .is_err()
    );
    let receipt: Value = send(Some(session))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let signal = event(&mut stream).await;
    assert_eq!(signal, "event: queue\ndata: refresh\n\n");
    let durable: Value = http
        .get(&watch)
        .bearer_auth(&member)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(durable["request"], receipt["request"]);
    let claim = format!("{requests}/{}/delivery", receipt["id"].as_str().unwrap());
    assert_eq!(
        http.post(&claim)
            .bearer_auth(&second_member)
            .json(&registration)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    for expected in ["claimed", "paused"] {
        let outcome: String = http
            .post(&claim)
            .bearer_auth(&member)
            .json(&registration)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(outcome, expected);
    }
    let credential = fixture
        .store
        .hosted_principal(&member, false)
        .await
        .unwrap()
        .unwrap()
        .credential_id;
    assert!(fixture.store.revoke_credential(&credential).await.unwrap());
    assert_eq!(
        event(&mut stream).await,
        "event: revoked\ndata: refresh\n\n"
    );
    assert!(stream.chunk().await.unwrap().is_none());
    assert_eq!(
        http.get(&watch)
            .bearer_auth(&member)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
}

#[tokio::test]
async fn full_board_queue_reclaims_only_requests_with_revoked_grants() {
    use crate::store::boards::{self, requests};

    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let board = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({
            "title":"Dispatch", "objects":[
                {"id":"note","kind":"note","x":100,"y":0,"w":10,"h":10},
                {"id":"preview","kind":"artifact","x":0,"y":0,"w":10,"h":10,"review":f.id}
            ]
        }))
        .unwrap(),
    )
    .await
    .unwrap();
    let member_grant = |role: Option<&str>| {
        serde_json::from_value(json!({"user_id":"member","role":role})).unwrap()
    };
    boards::update_grant(&mut tx, &f.owner, &board.id, member_grant(Some("viewer")))
        .await
        .unwrap();
    // This legacy placement has no canvas sharing approval.
    sqlx::query("DELETE FROM board_review_shares WHERE board_id=$1")
        .bind(&board.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    // This recipient can view the review through organization membership.
    sqlx::query("UPDATE artifact_access SET org_role='viewer' WHERE review=$1")
        .bind(&f.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    let input = |object: &str| {
        serde_json::from_value(json!({
            "attempt":Uuid::new_v4(),"version":board.version,"selection":[object]
        }))
        .unwrap()
    };
    let mut member_requests = Vec::new();
    for object in ["note", "preview"] {
        let receipt = requests::send(
            &mut tx,
            Some(&f.owner),
            requests::SendAuthority::default(),
            Some(&f.member),
            &board.id,
            input(object),
        )
        .await
        .unwrap();
        member_requests.push(receipt.id);
    }
    for _ in 2..64 {
        requests::send(
            &mut tx,
            Some(&f.owner),
            requests::SendAuthority::default(),
            Some(&f.owner),
            &board.id,
            input("note"),
        )
        .await
        .unwrap();
    }
    sqlx::query("UPDATE hosted_credentials SET revoked_at=unixepoch() WHERE id=$1")
        .bind(&f.member.credential_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(matches!(
        requests::send(
            &mut tx,
            Some(&f.owner),
            requests::SendAuthority::default(),
            Some(&f.owner),
            &board.id,
            input("note")
        )
        .await,
        Err(requests::SendError::Full)
    ));
    sqlx::query("UPDATE artifact_access SET org_role=NULL WHERE review=$1")
        .bind(&f.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    requests::send(
        &mut tx,
        Some(&f.owner),
        requests::SendAuthority::default(),
        Some(&f.owner),
        &board.id,
        input("note"),
    )
    .await
    .unwrap();
    let retained: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM board_requests WHERE board_id=$1 AND recipient='member'",
    )
    .bind(&board.id)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(retained, &member_requests[..1]);
    boards::update_grant(&mut tx, &f.owner, &board.id, member_grant(None))
        .await
        .unwrap();
    requests::send(
        &mut tx,
        Some(&f.owner),
        requests::SendAuthority::default(),
        Some(&f.owner),
        &board.id,
        input("note"),
    )
    .await
    .unwrap();
    let owner_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM board_requests WHERE board_id=$1 AND recipient='owner'",
    )
    .bind(&board.id)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(owner_count, 64);
}

#[tokio::test]
async fn combined_hosted_board_requests_keep_account_ownership_and_review_permissions() {
    use crate::store::boards::{self, requests};

    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let board = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({
            "title":"Discussion",
            "objects":[{"id":"preview","kind":"artifact","x":0,"y":0,"w":40,"h":80,"review":f.id}]
        }))
        .unwrap(),
    )
    .await
    .unwrap();
    let id = &board.id;
    boards::update_grant(
        &mut tx,
        &f.owner,
        id,
        serde_json::from_value(json!({"user_id":"member","role":"commenter"})).unwrap(),
    )
    .await
    .unwrap();
    sqlx::query("DELETE FROM board_review_shares WHERE board_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap();
    let snapshot = boards::snapshot(&mut tx, Some(&f.owner), id).await.unwrap();
    let observed = serde_json::to_value(
        requests::context(
            &mut tx,
            Some(&f.owner),
            id,
            serde_json::from_value(json!({
                "version":board.version,"context_key":snapshot.context_key,"selection":["preview"]
            }))
            .unwrap(),
        )
        .await
        .unwrap(),
    )
    .unwrap();
    let attempt = Uuid::new_v4();
    let input = || {
        serde_json::from_value(json!({
        "version":board.version,"attempt":attempt,"selection":["preview"],
        "observed_context":observed["key"],"message":"Check this","discussion":{"name":"impersonation"}
    })).unwrap()
    };
    assert!(matches!(
        requests::send(
            &mut tx,
            Some(&f.owner),
            requests::SendAuthority::default(),
            Some(&f.member),
            id,
            input()
        )
        .await,
        Err(requests::SendError::Store(StoreError::Forbidden))
    ));
    assert!(matches!(
        requests::send(
            &mut tx,
            Some(&f.member),
            requests::SendAuthority::default(),
            Some(&f.owner),
            id,
            input()
        )
        .await,
        Err(requests::SendError::Store(StoreError::NotFound))
    ));
    assert_eq!(
        boards::snapshot(&mut tx, Some(&f.owner), id)
            .await
            .unwrap()
            .summary
            .version,
        board.version
    );

    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    let receipt = requests::send(
        &mut tx,
        Some(&f.member),
        requests::SendAuthority::default(),
        Some(&f.owner),
        id,
        input(),
    )
    .await
    .unwrap();
    let destination = serde_json::to_value(&receipt).unwrap();
    let thread = destination["canvas_thread"].as_str().unwrap();
    let snapshot = boards::snapshot(&mut tx, Some(&f.member), id)
        .await
        .unwrap();
    let object = snapshot
        .objects
        .iter()
        .find(|object| object.id == thread)
        .unwrap();
    let object = serde_json::to_value(object).unwrap();
    assert_eq!(object["messages"][0]["name"], "member");
    assert_eq!(object["revision"], f.rev);
    let author = boards::discussions::identity(id, Some(&f.member), None).unwrap();
    let rights =
        boards::discussions::permissions(&mut tx, id, &snapshot.objects, Some(&author), false)
            .await
            .unwrap();
    assert_eq!(
        serde_json::to_value(&rights[thread]).unwrap(),
        json!({"messages":[0],"thread":true})
    );

    sqlx::query("DELETE FROM artifact_grants WHERE review=$1 AND user_id='member'")
        .bind(&f.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(
        requests::list(&mut tx, Some(&f.member), id)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(matches!(
        requests::retry(&mut tx, Some(&f.member), false, id, &input(), None).await,
        Err(StoreError::NotFound)
    ));
}

#[tokio::test]
async fn board_authorship_survives_redaction_and_foreign_replies_require_management() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let board = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Discussion"})).unwrap(),
    )
    .await
    .unwrap();
    let id = &board.id;
    let update = |v, o| serde_json::from_value(json!({"version":v,"put":[o]})).unwrap();
    let remove =
        |v| serde_json::from_value(json!({"version":v,"remove":["conversation"]})).unwrap();
    let grant = |role| serde_json::from_value(json!({"user_id":"member","role":role})).unwrap();
    boards::update_grant(&mut tx, &f.owner, id, grant("commenter"))
        .await
        .unwrap();
    let first = json!({"id":"conversation","kind":"thread","x":1,"y":2,"w":24,"h":24,"messages":[{"id":"question","name":"me","text":"Where?"}]});
    let saved = boards::mutate(&mut tx, Some(&f.member), id, update(1, first.clone()), None)
        .await
        .unwrap();
    let mut item = serde_json::to_value(&saved.objects[0]).unwrap();
    item["messages"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"reply","name":"me","text":"Here"}));
    let saved = boards::mutate(&mut tx, Some(&f.owner), id, update(2, item), None)
        .await
        .unwrap();
    let item = serde_json::to_value(&saved.objects[0]).unwrap();
    let redact = |i: usize| {
        let mut redacted = item.clone();
        redacted["messages"][i]["text"] = json!("");
        redacted["messages"][i]["deleted"] = json!(true);
        redacted
    };
    assert!(matches!(
        boards::mutate(&mut tx, Some(&f.member), id, update(3, redact(1)), None).await,
        Err(StoreError::Forbidden)
    ));
    boards::mutate(&mut tx, Some(&f.member), id, update(3, redact(0)), None)
        .await
        .unwrap();
    boards::update_grant(&mut tx, &f.owner, id, grant("editor"))
        .await
        .unwrap();
    assert!(matches!(
        boards::mutate(&mut tx, Some(&f.member), id, remove(4), None).await,
        Err(StoreError::Forbidden)
    ));
    boards::mutate(&mut tx, Some(&f.owner), id, remove(4), None)
        .await
        .unwrap();
    boards::update_grant(&mut tx, &f.owner, id, grant("commenter"))
        .await
        .unwrap();
    boards::mutate(&mut tx, Some(&f.member), id, update(5, first), None)
        .await
        .unwrap();
    boards::mutate(&mut tx, Some(&f.member), id, remove(6), None)
        .await
        .unwrap();
}

#[tokio::test]
async fn bootstrap_and_login_survive_reopening_the_store() {
    use hosted_auth::{Identity, Login, PendingLogin};
    let (db, store) = Database::new().await;
    let token = store.issue_bootstrap().await.unwrap();
    let login = Login {
        nonce: "nonce".into(),
        verifier: "verifier".into(),
        return_to: "/reviews".into(),
        cli_flow: None,
        admission: Some(crate::store::admission::bootstrap_proof(&token)),
    };
    assert!(matches!(
        store
            .create_oidc_login("state", "browser", "provider", &login)
            .await
            .unwrap(),
        PendingLogin::Created(())
    ));
    store.pool().close().await;
    let store = db.open().await;
    let pending = store
        .take_oidc_login("state", "browser", "provider")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(pending.verifier, login.verifier);
    let identity = Identity {
        issuer: "https://id.example.test".into(),
        subject: "first".into(),
        email: None,
        display_name: "First admin".into(),
        hosted_domain: None,
    };
    let browser = store
        .complete_oidc_login(
            identity,
            None,
            None,
            "provider",
            pending.admission.as_deref(),
        )
        .await
        .unwrap()
        .unwrap()
        .browser_token
        .unwrap();
    let principal = store
        .hosted_principal(&browser, true)
        .await
        .unwrap()
        .unwrap();
    assert!(
        store
            .hosted_user(&principal.user_id)
            .await
            .unwrap()
            .instance_admin
    );
    assert!(store.issue_bootstrap().await.is_err());
    let verifier = "verifier";
    let PendingLogin::Created(flow) = store
        .create_cli_login("http://localhost", &hosted_auth::cli_challenge(verifier))
        .await
        .unwrap()
    else {
        panic!("no pending logins")
    };
    assert!(store.cli_login_pending(&flow).await.unwrap());
    assert!(
        store
            .revoke_credential(&principal.credential_id)
            .await
            .unwrap()
    );
    assert!(
        store
            .hosted_principal(&browser, true)
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn revocation_waits_for_an_authorized_write() {
    let f = Fixture::new().await;
    let admin = f.database.open().await;
    let mut tx = f.store.access_tx().await.unwrap();
    live(&mut tx, &f.owner).await.unwrap();
    let revoke = admin.revoke_credential(&f.owner.credential_id);
    tokio::pin!(revoke);
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(100), &mut revoke)
            .await
            .is_err()
    );
    tx.commit().await.unwrap();
    assert!(revoke.await.unwrap());
    let mut tx = f.store.access_tx().await.unwrap();
    assert!(matches!(
        live(&mut tx, &f.owner).await,
        Err(StoreError::Unauthorized)
    ));
}

#[tokio::test]
async fn external_revision_preserves_inline_history_and_checks_grants_before_reads() {
    let mut f = Fixture::new().await;
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    f.store.1 = artifacts::ArtifactStore::filesystem(&root).await.unwrap();
    let h = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let outsider = cli(&f.store, "outsider").await;
    let html = doc("external").html;
    let published = h
        .post("/api/publish")
        .bearer_auth(&owner)
        .json(&json!({"review":f.id,"html":html}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    let key = root
        .join("sha256")
        .join(published["revision"].as_str().unwrap());
    assert_eq!(std::fs::read_to_string(&key).unwrap(), html);
    let export = format!("/api/reviews/{}/export", f.id);
    let read = |path: &str| h.get(path).bearer_auth(&owner).send();
    assert_eq!(read(&export).await.unwrap().text().await.unwrap(), html);
    assert_eq!(
        read(&format!("{export}?revision={}", f.rev))
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
        doc("private").html
    );
    let ticket = read(&format!("/api/reviews/{}/thumbnail", f.id))
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    let path = ticket["url"]
        .as_str()
        .unwrap()
        .strip_prefix("https://preview.example.org")
        .unwrap();
    let preview = h
        .client
        .get(format!("{}{path}", h.base))
        .header("host", "preview.example.org")
        .header("sec-fetch-dest", "iframe")
        .send()
        .await
        .unwrap();
    assert!(preview.text().await.unwrap().contains("<p>external</p>"));
    std::fs::write(key, vec![b'x'; html.len()]).unwrap();
    assert_eq!(
        h.get(&export)
            .bearer_auth(&outsider)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(read(&export).await.unwrap().status(), 500);
    assert!(f.database.open().await.check_artifacts().await.is_err());
}

#[tokio::test]
async fn catalog_deletion_checks_target_management_and_cleans_persisted_dependencies() {
    use crate::store::{boards, hosted_publication};
    let f = Fixture::new().await;
    hosted_publication::install(f.store.pool()).await.unwrap();
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Editor, true)
        .await
        .unwrap();
    let title = list(&mut tx, &f.owner).await.unwrap()[0].title.clone();
    let public = hosted_publication::pin(&mut tx, &f.id, &f.rev, &title)
        .await
        .unwrap()
        .unwrap()
        .publication
        .id;
    let automation = issue_automation(&mut tx, &f.owner, &f.id, ArtifactRole::Editor, 600)
        .await
        .unwrap();
    let service_token = automation["token"].as_str().unwrap();
    let preview = ticket(
        &mut tx,
        &f.owner,
        &f.id,
        None,
        "https://preview.example.org",
    )
    .await
    .unwrap();
    let child = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Child"})).unwrap(),
    )
    .await
    .unwrap();
    boards::update_grant(
        &mut tx,
        &f.owner,
        &child.id,
        serde_json::from_value(json!({"user_id":"member","role":"editor"})).unwrap(),
    )
    .await
    .unwrap();
    let parent = boards::create(
        &mut tx,
        Some(&f.member),
        serde_json::from_value(json!({
            "title":"Parent", "objects":[
                {"id":"a","kind":"artifact","review":f.id,"cover":true,"x":0,"y":0,"w":300,"h":200},
                {"id":"b","kind":"artifact","review":f.id,"x":350,"y":0,"w":300,"h":200},
                {"id":"rect","kind":"rect","anchor":"a","x":10,"y":10,"w":30,"h":40},
                {"id":"connection","kind":"connection","from":"a","to":"b","x":0,"y":0,"w":1,"h":1},
                {"id":"child","kind":"canvas","board":child.id,"x":700,"y":0,"w":300,"h":200},
                {"id":"note","kind":"note","text":"Keep","x":0,"y":250,"w":80,"h":80}
            ]
        }))
        .unwrap(),
    )
    .await
    .unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Editor, false)
        .await
        .unwrap();
    let version = boards::snapshot(&mut tx, Some(&f.member), &parent.id)
        .await
        .unwrap()
        .summary
        .version;
    // The saved capture remains accessible to the recipient even if its live placement changes.
    sqlx::query("INSERT INTO board_requests(board_id,id,attempt,sender,recipient,input,objects,reviews) VALUES($1,'captured','attempt','member','member','{}',$2,$3)")
        .bind(&parent.id).bind(json!([{"review":f.id}]).to_string()).bind(json!([f.id]).to_string()).execute(&mut *tx).await.unwrap();
    sqlx::query(
        "INSERT INTO board_context(board_id,object_id,reviews,png) VALUES($1,'note',$2,$3)",
    )
    .bind(&parent.id)
    .bind(json!([f.id]).to_string())
    .bind(vec![0u8])
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let (_, public_ticket) =
        hosted_publication::issue_ticket(f.store.pool(), Uuid::parse_str(&public).unwrap())
            .await
            .unwrap()
            .unwrap();
    let browser = secret();
    sqlx::query("INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES($1,'owner','browser',$2,unixepoch()+600)")
        .bind(Uuid::new_v4().to_string()).bind(hosted_auth::credential_digest(&browser)).execute(f.store.pool()).await.unwrap();
    let browser_principal = f
        .store
        .hosted_principal(&browser, true)
        .await
        .unwrap()
        .unwrap();
    let h = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let member = cli(&f.store, "member").await;
    let review_path = format!("/api/reviews/{}/delete", f.id);
    let child_path = format!("/api/boards/{}/delete", child.id);
    for (origin, csrf) in [
        ("https://app.example.org", "wrong"),
        (
            "https://preview.example.org",
            browser_principal.csrf_token().unwrap(),
        ),
    ] {
        assert_eq!(
            h.post(&review_path)
                .header("cookie", format!("__Host-scena-session={browser}"))
                .header("origin", origin)
                .header("x-scena-csrf", csrf)
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
    }
    assert_eq!(
        h.post(&review_path)
            .header("cookie", format!("__Host-scena-session={browser}"))
            .header("x-scena-csrf", browser_principal.csrf_token().unwrap())
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    for (path, token, expected) in [
        (&review_path, member.as_str(), 403),
        (&review_path, service_token, 403),
        (&child_path, member.as_str(), 403),
    ] {
        let response = h
            .post(path)
            .header("origin", "https://app.example.org")
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        assert_eq!(
            response.status(),
            expected,
            "{}",
            response.text().await.unwrap()
        );
    }
    assert_eq!(
        h.post(&review_path)
            .header("cookie", format!("__Host-scena-session={browser}"))
            .header("origin", "https://app.example.org")
            .header("x-scena-csrf", browser_principal.csrf_token().unwrap())
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    assert_eq!(
        h.post(&child_path)
            .header("origin", "https://app.example.org")
            .bearer_auth(&owner)
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    let mut tx = f.store.access_tx().await.unwrap();
    let remaining = boards::snapshot(&mut tx, Some(&f.member), &parent.id)
        .await
        .unwrap();
    assert_eq!(remaining.summary.version, version + 2);
    assert_eq!(
        remaining
            .objects
            .iter()
            .map(|o| o.id.as_str())
            .collect::<Vec<_>>(),
        vec!["note"]
    );
    assert!(remaining.screenshots.is_empty());
    assert!(
        boards::requests::list(&mut tx, Some(&f.member), &parent.id)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(list(&mut tx, &f.owner).await.unwrap().is_empty());
    assert!(matches!(
        boards::snapshot(&mut tx, Some(&f.owner), &child.id).await,
        Err(StoreError::NotFound)
    ));
    let preview = url::Url::parse(&preview).unwrap();
    let proof = preview.query().unwrap().strip_prefix("ticket=").unwrap();
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, proof)
            .await
            .is_err()
    );
    tx.commit().await.unwrap();
    assert!(
        hosted_publication::redeem_ticket(
            f.store.pool(),
            Uuid::parse_str(&public).unwrap(),
            Uuid::parse_str(&public_ticket).unwrap()
        )
        .await
        .unwrap()
        .is_none()
    );
    assert!(f.store.preview(&f.artifact, &f.rev).await.is_err());
}

#[tokio::test]
async fn board_background_is_versioned_and_only_editors_can_change_it() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let board = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Drawing"})).unwrap(),
    )
    .await
    .unwrap();
    let id = &board.id;
    let background = |version, color| {
        serde_json::from_value(json!({"version":version,"background":color})).unwrap()
    };
    assert!(matches!(
        boards::mutate(&mut tx, Some(&f.owner), id, background(1, "red"), None).await,
        Err(StoreError::Invalid)
    ));
    let edit = boards::mutate(&mut tx, Some(&f.owner), id, background(1, "#dccbb8"), None)
        .await
        .unwrap();
    assert_eq!(edit.summary.version, 2);
    assert_eq!(serde_json::to_value(edit).unwrap()["background"], "#dccbb8");
    assert!(matches!(
        boards::mutate(&mut tx, Some(&f.owner), id, background(1, "#102030"), None).await,
        Err(StoreError::Stale)
    ));
    let unchanged = boards::mutate(&mut tx, Some(&f.owner), id, background(2, "#dccbb8"), None)
        .await
        .unwrap();
    assert_eq!(unchanged.summary.version, 2);
    for role in ["viewer", "commenter", "editor"] {
        boards::update_grant(
            &mut tx,
            &f.owner,
            id,
            serde_json::from_value(json!({"user_id":"member","role":role})).unwrap(),
        )
        .await
        .unwrap();
        let read = boards::snapshot(&mut tx, Some(&f.member), id)
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(read).unwrap()["background"], "#dccbb8");
        let result = boards::mutate(&mut tx, Some(&f.member), id, background(2, ""), None).await;
        if role == "editor" {
            let reset = result.unwrap();
            assert_eq!(reset.summary.version, 3);
            assert!(
                serde_json::to_value(reset)
                    .unwrap()
                    .get("background")
                    .is_none()
            );
        } else {
            assert!(matches!(result, Err(StoreError::Forbidden)));
        }
    }
    let imported = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Imported","background":"#112233"})).unwrap(),
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let mut tx = f.store.access_tx().await.unwrap();
    let retained = boards::snapshot(&mut tx, Some(&f.owner), &imported.id)
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(retained).unwrap()["background"],
        "#112233"
    );
}

#[tokio::test]
async fn slide_publication_capability_is_read_only_and_revocable() {
    let f = Fixture::new().await;
    let http = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let member = cli(&f.store, "member").await;
    let board: Value = http.post("/api/boards").bearer_auth(&owner).json(&json!({
        "title":"Private board", "objects":[
            {"id":"first", "kind":"frame", "x":0,"y":0,"w":640,"h":360,"slide_no_download":true},
            {"id":"secret", "kind":"frame", "x":700,"y":0,"w":640,"h":360,"slide_skip":true}
        ]
    })).send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
    let api = format!("/api/boards/{}", board["id"].as_str().unwrap());
    let manage = format!("{api}/slides");
    let snapshot: Value = http
        .get(&api)
        .bearer_auth(&owner)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=";
    let payload = json!({"version":snapshot["version"],"context_key":snapshot["context_key"],"deck":{"slides":[[png]]}});
    let issue = |auth| {
        http.post(&manage)
            .bearer_auth(auth)
            .header("Origin", "https://app.example.org")
            .json(&payload)
    };
    assert_eq!(
        http.post(&format!("{api}/access"))
            .bearer_auth(&owner)
            .json(&json!({"user_id":"member","role":"editor"}))
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    assert_eq!(issue(&member).send().await.unwrap().status(), 403);
    assert_eq!(
        http.post(&manage)
            .bearer_auth(&owner)
            .json(&payload)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let publication: Value = issue(&owner)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(publication["allow_download"], false);
    let id = publication["id"].as_str().unwrap();
    let token = publication["token"].as_str().unwrap();
    let route = format!("/api/slides/{id}");
    let link = format!("/slides/{id}");
    assert_eq!(http.get(&route).send().await.unwrap().status(), 404);
    assert_eq!(
        http.get(&route)
            .header("x-scena-slides", "f".repeat(64))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let page = http.get(&link).send().await.unwrap();
    assert_eq!(page.status(), 200);
    assert!(
        page.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("frame-ancestors http: https:")
    );
    let response = http
        .get(&route)
        .header("x-scena-slides", token)
        .send()
        .await
        .unwrap();
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert_eq!(
        response.json::<Value>().await.unwrap(),
        json!({"deck":{"slides":[[png]]},"allow_download":false})
    );
    assert_eq!(
        http.get(&api)
            .header("x-scena-slides", token)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        http.post(&api)
            .header("x-scena-slides", token)
            .json(&json!({"version":snapshot["version"],"remove":["first"]}))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        http.get(&format!("/api/reviews/{}", f.id))
            .header("x-scena-slides", token)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    let replacement: Value = issue(&owner)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_ne!(publication["id"], replacement["id"]);
    assert_eq!(
        http.get(&route)
            .header("x-scena-slides", token)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let route = format!("/api/slides/{}", replacement["id"].as_str().unwrap());
    let token = replacement["token"].as_str().unwrap();
    drop(http);
    let http = Http::start(&f).await;
    assert_eq!(
        http.get(&route)
            .header("x-scena-slides", token)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let revoke = |auth| {
        http.client
            .delete(format!("{}{manage}", http.base))
            .header("Host", "app.example.org")
            .header("Origin", "https://app.example.org")
            .bearer_auth(auth)
    };
    assert_eq!(revoke(&member).send().await.unwrap().status(), 403);
    assert_eq!(revoke(&owner).send().await.unwrap().status(), 204);
    assert_eq!(
        http.get(&route)
            .header("x-scena-slides", token)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
}

#[tokio::test]
async fn slide_publication_requires_management_of_included_reviews() {
    let f = Fixture::new().await;
    crate::store::hosted_publication::install(f.store.pool())
        .await
        .unwrap();
    let http = Http::start(&f).await;
    let member = cli(&f.store, "member").await;
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, true)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let artifact = |frame: &str| json!({"id":"artifact","kind":"artifact","review":f.id,"frame":frame,"x":10,"y":10,"w":400,"h":300});
    let board: Value = http.post("/api/boards").bearer_auth(&member).json(&json!({
        "title":"Slide review grants", "objects":[
            {"id":"included","kind":"frame","x":0,"y":0,"w":640,"h":360},
            {"id":"skipped","kind":"frame","x":800,"y":0,"w":640,"h":360,"slide_skip":true},
            {"id":"template","kind":"frame","x":1600,"y":0,"w":640,"h":360,"slide_template":true},
            artifact("included")
        ]
    })).send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let api = format!("/api/boards/{}", board["id"].as_str().unwrap());
    let publication = format!("{api}/slides");
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=";
    let mut final_publication = Value::Null;
    for (frame, expected) in [
        ("included", 403),
        ("skipped", 200),
        ("template", 200),
        ("included", 200),
    ] {
        let snapshot: Value = http
            .get(&api)
            .bearer_auth(&member)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(snapshot["manage_access"], true);
        let moved: Value = http
            .post(&api)
            .bearer_auth(&member)
            .json(&json!({"version":snapshot["version"],"put":[artifact(frame)]}))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        if frame == "included" && expected == 200 {
            let mut tx = f.store.access_tx().await.unwrap();
            grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, true)
                .await
                .unwrap();
            tx.commit().await.unwrap();
        }
        let response = http.post(&publication).bearer_auth(&member).header("Origin","https://app.example.org")
            .json(&json!({"version":moved["version"],"context_key":moved["context_key"],"deck":{"slides":[[png]]}})).send().await.unwrap();
        assert_eq!(response.status().as_u16(), expected, "{frame}");
        if expected == 200 {
            final_publication = response.json().await.unwrap();
        }
    }
    // Removing the drawing placement cannot remove the captured review's
    // dependency. Deleting that review must revoke its published pixels.
    let snapshot: Value = http
        .get(&api)
        .bearer_auth(&member)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    http.post(&api)
        .bearer_auth(&member)
        .json(&json!({"version":snapshot["version"],"remove":["artifact"]}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let path = format!("/api/slides/{}", final_publication["id"].as_str().unwrap());
    let token = final_publication["token"].as_str().unwrap();
    assert_eq!(
        http.get(&path)
            .header("x-scena-slides", token)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let owner = cli(&f.store, "owner").await;
    let deletion = http
        .post(&format!("/api/reviews/{}/delete", f.id))
        .bearer_auth(&owner)
        .send()
        .await
        .unwrap();
    let status = deletion.status();
    assert_eq!(status, 204, "{}", deletion.text().await.unwrap());
    assert_eq!(
        http.get(&path)
            .header("x-scena-slides", token)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
}

#[tokio::test]
async fn catalog_counts_only_distinct_canvases_visible_to_the_caller() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let placement = |id| json!({"id":id,"kind":"artifact","x":0,"y":0,"w":80,"h":50,"review":f.id});
    let input = || {
        serde_json::from_value(json!({
            "title":"Canvas", "objects":[placement("first"),placement("second")]
        }))
        .unwrap()
    };
    let a = boards::create(&mut tx, Some(&f.owner), input())
        .await
        .unwrap();
    assert_eq!(
        list(&mut tx, &f.owner).await.unwrap()[0].canvas_id.as_ref(),
        Some(&a.id)
    );
    assert!(list(&mut tx, &f.member).await.unwrap().is_empty());

    let service = issue_automation(&mut tx, &f.owner, &f.id, ArtifactRole::Viewer, 600)
        .await
        .unwrap();
    let principal = credential(&mut tx, service["id"].as_str().unwrap())
        .await
        .unwrap();
    assert!(
        json!(list(&mut tx, &principal).await.unwrap()[0])
            .get("canvas_id")
            .is_none()
    );

    let b = boards::create(&mut tx, Some(&f.owner), input())
        .await
        .unwrap();
    assert!(
        list(&mut tx, &f.owner).await.unwrap()[0]
            .canvas_id
            .is_none()
    );
    let access = |role: Option<&str>| {
        serde_json::from_value(json!({"user_id":"member","role":role})).unwrap()
    };
    boards::update_grant(&mut tx, &f.owner, &a.id, access(Some("viewer")))
        .await
        .unwrap();
    assert_eq!(
        list(&mut tx, &f.member).await.unwrap()[0]
            .canvas_id
            .as_ref(),
        Some(&a.id)
    );
    boards::update_grant(&mut tx, &f.owner, &b.id, access(Some("viewer")))
        .await
        .unwrap();
    assert!(
        list(&mut tx, &f.member).await.unwrap()[0]
            .canvas_id
            .is_none()
    );
    boards::update_grant(&mut tx, &f.owner, &a.id, access(None))
        .await
        .unwrap();
    assert_eq!(
        list(&mut tx, &f.member).await.unwrap()[0]
            .canvas_id
            .as_ref(),
        Some(&b.id)
    );

    // A direct artifact grant survives revocation of the last canvas grant.
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    boards::update_grant(&mut tx, &f.owner, &b.id, access(None))
        .await
        .unwrap();
    assert!(
        json!(list(&mut tx, &f.member).await.unwrap()[0])
            .get("canvas_id")
            .is_none()
    );
}

#[tokio::test]
async fn catalog_ignores_hidden_legacy_placements_before_counting_canvases() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let (review, ..) = publish(
        &f.store,
        &mut tx,
        &f.owner,
        f.store
            .prepare_revision(doc("readable"), None, None)
            .await
            .unwrap(),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let placement =
        json!({"id":"visible","kind":"artifact","review":review,"x":0,"y":0,"w":80,"h":50});
    let create =
        |title, objects| serde_json::from_value(json!({"title":title,"objects":objects})).unwrap();
    let legacy = boards::create(&mut tx, Some(&f.owner), create("Legacy", json!([
        {"id":"private","kind":"artifact","review":f.id,"x":0,"y":0,"w":80,"h":50},
        {"id":"first","kind":"artifact","review":review,"anchor":"private","x":0,"y":0,"w":80,"h":50},
        {"id":"second","kind":"artifact","review":review,"anchor":"first","x":0,"y":0,"w":80,"h":50},
        {"id":"feedback","kind":"thread","anchor":"second","x":0,"y":0,"w":24,"h":24,
         "messages":[{"name":"Author","text":"Private feedback"}]}
    ]))).await.unwrap();
    // A legacy canvas grant doesn't confer access to every placed review.
    sqlx::query("DELETE FROM board_review_shares WHERE board_id=$1 AND review=$2")
        .bind(&legacy.id)
        .bind(&f.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    boards::grant(
        &mut tx,
        &legacy.id,
        "member",
        Some(ArtifactRole::Viewer),
        false,
    )
    .await
    .unwrap();
    let snapshot = boards::snapshot(&mut tx, Some(&f.member), &legacy.id)
        .await
        .unwrap();
    assert!(snapshot.objects.is_empty());
    let member = json!(boards::list(&mut tx, Some(&f.member)).await.unwrap());
    assert_eq!(member[0]["total_threads"], 0);
    assert_eq!(member[0]["open_threads"], 0);
    assert_eq!(member[0]["context_key"], snapshot.context_key);
    let owner = json!(boards::list(&mut tx, Some(&f.owner)).await.unwrap());
    assert_eq!(owner[0]["total_threads"], 1);
    assert_eq!(owner[0]["open_threads"], 1);
    assert_ne!(member[0]["context_key"], owner[0]["context_key"]);

    // A direct grant reveals the entire chain without a board mutation.
    for role in [Some(ArtifactRole::Viewer), None] {
        update_grant(
            &mut tx,
            &f.owner,
            &f.id,
            "member",
            GrantUpdate {
                role,
                manage_access: false,
            },
        )
        .await
        .unwrap();
        let snapshot = boards::snapshot(&mut tx, Some(&f.member), &legacy.id)
            .await
            .unwrap();
        let catalog = json!(boards::list(&mut tx, Some(&f.member)).await.unwrap());
        assert_eq!(snapshot.summary.version, legacy.version);
        assert_eq!(catalog[0]["context_key"], snapshot.context_key);
        let expected = if role.is_some() { &owner } else { &member };
        assert_eq!(catalog[0]["context_key"], expected[0]["context_key"]);
    }
    let summaries = list(&mut tx, &f.member).await.unwrap();
    assert_eq!(summaries.len(), 1);
    assert_eq!(summaries[0].review, review);
    assert!(summaries[0].canvas_id.is_none());

    let other = boards::create(&mut tx, Some(&f.owner), create("Other", json!([placement])))
        .await
        .unwrap();
    boards::grant(
        &mut tx,
        &other.id,
        "member",
        Some(ArtifactRole::Viewer),
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        list(&mut tx, &f.member).await.unwrap()[0]
            .canvas_id
            .as_ref(),
        Some(&other.id)
    );

    // The same legacy canvas can also have an independent, visible placement.
    boards::mutate(
        &mut tx,
        Some(&f.owner),
        &legacy.id,
        serde_json::from_value(json!({"version":legacy.version, "put":[placement]})).unwrap(),
        None,
    )
    .await
    .unwrap();
    let snapshot = boards::snapshot(&mut tx, Some(&f.member), &legacy.id)
        .await
        .unwrap();
    assert_eq!(snapshot.objects.len(), 1);
    assert!(
        list(&mut tx, &f.member).await.unwrap()[0]
            .canvas_id
            .is_none()
    );
}

#[tokio::test]
async fn canvas_sources_revoke_independently_and_legacy_sharing_requires_consent() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let artifact = json!({"id":"ref","kind":"artifact","x":0,"y":0,"w":80,"h":50,"review":f.id});
    let input =
        || serde_json::from_value(json!({"title":"Canvas","objects":[artifact.clone()]})).unwrap();
    let a = boards::create(&mut tx, Some(&f.owner), input())
        .await
        .unwrap();
    let b = boards::create(&mut tx, Some(&f.owner), input())
        .await
        .unwrap();
    let grant_input =
        |role| serde_json::from_value(json!({"user_id":"member","role":role})).unwrap();
    boards::update_grant(&mut tx, &f.owner, &a.id, grant_input("viewer"))
        .await
        .unwrap();
    boards::update_grant(&mut tx, &f.owner, &b.id, grant_input("editor"))
        .await
        .unwrap();
    let info = management_for(&mut tx, &f.id, Some("owner")).await.unwrap();
    let member = info["people"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "member")
        .unwrap();
    assert_eq!(member["role"], Value::Null);
    assert_eq!(member["canvas_sources"].as_array().unwrap().len(), 2);
    assert_eq!(member["canvas_sources"][0]["title"], "Canvas");
    let empty = boards::create(
        &mut tx,
        Some(&f.member),
        serde_json::from_value(json!({"title":"New"})).unwrap(),
    )
    .await
    .unwrap();
    let denied = boards::mutate(
        &mut tx,
        Some(&f.member),
        &empty.id,
        serde_json::from_value(json!({"version":1,"put":[artifact.clone()]})).unwrap(),
        None,
    )
    .await;
    assert!(matches!(denied, Err(StoreError::SharePermission)));
    let snapshot = boards::snapshot(&mut tx, Some(&f.member), &empty.id)
        .await
        .unwrap();
    assert!(snapshot.objects.is_empty());
    // An old reference could have been placed by a viewer. Sharing that old
    // canvas requires an artifact manager; existing permissions can be lowered.
    sqlx::query("INSERT INTO board_objects(board_id,id,object) VALUES($1,'ref',$2)")
        .bind(&empty.id)
        .bind(artifact.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    boards::grant(
        &mut tx,
        &empty.id,
        "owner",
        Some(ArtifactRole::Editor),
        false,
    )
    .await
    .unwrap();
    assert!(matches!(
        boards::update_grant(
            &mut tx,
            &f.member,
            &empty.id,
            serde_json::from_value(json!({"user_id":"owner","role":"viewer","manage_access":true}))
                .unwrap()
        )
        .await,
        Ok(())
    ));
    assert!(matches!(
        boards::update_grant(
            &mut tx,
            &f.member,
            &empty.id,
            serde_json::from_value(json!({"user_id":"owner","role":"commenter"})).unwrap()
        )
        .await,
        Err(StoreError::SharePermission)
    ));
    assert!(
        boards::sharing::management(&mut tx, &f.member, &empty.id)
            .await
            .unwrap()["needs_artifact_approval"]
            .as_bool()
            .unwrap()
    );
    assert!(matches!(
        boards::sharing::approve_legacy(&mut tx, &f.member, &empty.id).await,
        Err(StoreError::SharePermission)
    ));
    boards::sharing::approve_legacy(&mut tx, &f.owner, &empty.id)
        .await
        .unwrap();
    assert_eq!(
        boards::sharing::management(&mut tx, &f.owner, &empty.id)
            .await
            .unwrap()["needs_artifact_approval"],
        false
    );
    boards::mutate(
        &mut tx,
        Some(&f.member),
        &empty.id,
        serde_json::from_value(json!({"version":1,"remove":["ref"]})).unwrap(),
        None,
    )
    .await
    .unwrap();
    // Remove the stronger source. The other canvas still supplies a Viewer.
    boards::mutate(
        &mut tx,
        Some(&f.owner),
        &b.id,
        serde_json::from_value(json!({"version":b.version,"remove":["ref"]})).unwrap(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Viewer
    );
    let issued = ticket(
        &mut tx,
        &f.member,
        &f.id,
        None,
        "https://preview.example.org",
    )
    .await
    .unwrap();
    let token = url::Url::parse(&issued)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == "ticket")
        .unwrap()
        .1
        .into_owned();
    boards::update_grant(
        &mut tx,
        &f.owner,
        &a.id,
        serde_json::from_value(json!({"user_id":"member","role":null})).unwrap(),
    )
    .await
    .unwrap();
    assert!(matches!(
        authorize(&mut tx, &f.member, &f.id, Action::View).await,
        Err(StoreError::NotFound)
    ));
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, &token)
            .await
            .is_err()
    );
    boards::update_grant(&mut tx, &f.owner, &a.id, grant_input("viewer"))
        .await
        .unwrap();
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, &token)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn canvas_requests_invitations_and_audience_share_artifacts() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let board = boards::create(&mut tx,Some(&f.owner),serde_json::from_value(json!({
        "title":"Canvas","objects":[{"id":"ref","kind":"artifact","x":0,"y":0,"w":80,"h":50,"review":f.id}]
    })).unwrap()).await.unwrap();
    let id = &board.id;
    request_access_for(AccessKind::Board, &mut tx, &f.outsider, id, "Join")
        .await
        .unwrap();
    let overview = boards::sharing::management(&mut tx, &f.owner, id)
        .await
        .unwrap();
    assert_eq!(overview["requests"][0]["person"]["id"], "outsider");
    decide_for(
        AccessKind::Board,
        &mut tx,
        &f.owner,
        id,
        overview["requests"][0]["id"].as_str().unwrap(),
        Decision {
            decision: "approve".into(),
            role: Some(ArtifactRole::Editor),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        authorize(&mut tx, &f.outsider, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Commenter
    );
    let (token, _) = invite_for(
        AccessKind::Board,
        &mut tx,
        &f.owner,
        id,
        InviteInput {
            email: "member@example.org".into(),
            role: ArtifactRole::Viewer,
            user_id: Some("member".into()),
        },
    )
    .await
    .unwrap();
    redeem_for(AccessKind::Board, &mut tx, &f.member, id, &token)
        .await
        .unwrap();
    assert_eq!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Viewer
    );
    boards::sharing::audience(
        &mut tx,
        &f.owner,
        id,
        Audience {
            audience: "organization".into(),
            organization_role: ArtifactRole::Commenter,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Commenter
    );
    boards::update_grant(
        &mut tx,
        &f.owner,
        id,
        serde_json::from_value(json!({"user_id":"member","role":null})).unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Commenter
    );
    boards::sharing::audience(
        &mut tx,
        &f.owner,
        id,
        Audience {
            audience: "specific".into(),
            organization_role: ArtifactRole::Viewer,
        },
    )
    .await
    .unwrap();
    assert!(matches!(
        authorize(&mut tx, &f.member, &f.id, Action::View).await,
        Err(StoreError::NotFound)
    ));
}

async fn preview_proof(tx: &mut Tx, p: &Principal, id: &str) -> String {
    let issued = ticket(tx, p, id, None, "https://preview.example.org")
        .await
        .unwrap();
    url::Url::parse(&issued)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == "ticket")
        .unwrap()
        .1
        .into_owned()
}

#[tokio::test]
async fn transitive_canvas_deletion_revokes_artifact_sharing_and_only_affected_tickets() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let child = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Child"})).unwrap(),
    )
    .await
    .unwrap();
    let parent = boards::create(&mut tx,Some(&f.owner),serde_json::from_value(json!({
        "title":"Parent","objects":[
            {"id":"child","kind":"canvas","board":child.id,"x":0,"y":0,"w":100,"h":100},
            {"id":"ref","kind":"artifact","anchor":"child","review":f.id,"x":5,"y":5,"w":80,"h":60}
        ]
    })).unwrap()).await.unwrap();
    boards::update_grant(
        &mut tx,
        &f.owner,
        &parent.id,
        serde_json::from_value(json!({"user_id":"member","role":"viewer"})).unwrap(),
    )
    .await
    .unwrap();
    grant(&mut tx, &f.id, "outsider", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    let member_ticket = preview_proof(&mut tx, &f.member, &f.id).await;
    let outsider_ticket = preview_proof(&mut tx, &f.outsider, &f.id).await;
    boards::deletion::delete(
        &mut tx,
        Some(&f.owner),
        boards::deletion::Resource::Board,
        &child.id,
    )
    .await
    .unwrap();
    let snapshot = boards::snapshot(&mut tx, Some(&f.owner), &parent.id)
        .await
        .unwrap();
    assert!(snapshot.objects.is_empty());
    assert!(matches!(
        authorize(&mut tx, &f.member, &f.id, Action::View).await,
        Err(StoreError::NotFound)
    ));
    consume_ticket(&mut tx, &f.artifact, &f.rev, &outsider_ticket)
        .await
        .unwrap();

    let note = json!({"id":"note","kind":"note","x":0,"y":0,"w":100,"h":100});
    let mutation = |version, objects| {
        serde_json::from_value(json!({"version":version,"put":objects})).unwrap()
    };
    let note_edit = boards::mutate(
        &mut tx,
        Some(&f.owner),
        &parent.id,
        mutation(snapshot.summary.version, vec![note]),
        None,
    )
    .await
    .unwrap();
    assert!(!note_edit.sharing_changed);
    let placement = json!({"id":"ref","kind":"artifact","review":f.id,"x":5,"y":5,"w":80,"h":60});
    let restored = boards::mutate(
        &mut tx,
        Some(&f.owner),
        &parent.id,
        mutation(note_edit.summary.version, vec![placement.clone()]),
        None,
    )
    .await
    .unwrap();
    assert!(restored.sharing_changed);
    assert!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .is_ok()
    );
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, &member_ticket)
            .await
            .is_err()
    );
    let mut duplicate = placement;
    duplicate["id"] = json!("copy");
    let duplicated = boards::mutate(
        &mut tx,
        Some(&f.owner),
        &parent.id,
        mutation(restored.summary.version, vec![duplicate]),
        None,
    )
    .await
    .unwrap();
    assert!(!duplicated.sharing_changed);
}

#[tokio::test]
async fn canvas_role_changes_preserve_tickets_for_unaffected_accounts() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let board = boards::create(&mut tx,Some(&f.owner),serde_json::from_value(json!({
        "title":"Canvas","objects":[{"id":"ref","kind":"artifact","review":f.id,"x":0,"y":0,"w":100,"h":100}]
    })).unwrap()).await.unwrap();
    let board_id = &board.id;
    let member_grant = |role: Option<&str>| {
        serde_json::from_value(json!({"user_id":"member","role":role})).unwrap()
    };
    let owner_ticket = preview_proof(&mut tx, &f.owner, &f.id).await;
    boards::update_grant(&mut tx, &f.owner, board_id, member_grant(Some("viewer")))
        .await
        .unwrap();
    consume_ticket(&mut tx, &f.artifact, &f.rev, &owner_ticket)
        .await
        .unwrap();
    let member_ticket = preview_proof(&mut tx, &f.member, &f.id).await;
    boards::update_grant(&mut tx, &f.owner, board_id, member_grant(Some("editor")))
        .await
        .unwrap();
    consume_ticket(&mut tx, &f.artifact, &f.rev, &member_ticket)
        .await
        .unwrap();
    let member_ticket = preview_proof(&mut tx, &f.member, &f.id).await;
    boards::update_grant(&mut tx, &f.owner, board_id, member_grant(Some("commenter")))
        .await
        .unwrap();
    consume_ticket(&mut tx, &f.artifact, &f.rev, &member_ticket)
        .await
        .unwrap();

    let member_ticket = preview_proof(&mut tx, &f.member, &f.id).await;
    let owner_ticket = preview_proof(&mut tx, &f.owner, &f.id).await;
    boards::update_grant(&mut tx, &f.owner, board_id, member_grant(Some("viewer")))
        .await
        .unwrap();
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, &member_ticket)
            .await
            .is_err()
    );
    consume_ticket(&mut tx, &f.artifact, &f.rev, &owner_ticket)
        .await
        .unwrap();

    let audience = |value| Audience {
        audience: value,
        organization_role: ArtifactRole::Commenter,
    };
    boards::sharing::audience(&mut tx, &f.owner, board_id, audience("organization".into()))
        .await
        .unwrap();
    let member_ticket = preview_proof(&mut tx, &f.member, &f.id).await;
    boards::update_grant(&mut tx, &f.owner, board_id, member_grant(None))
        .await
        .unwrap();
    consume_ticket(&mut tx, &f.artifact, &f.rev, &member_ticket)
        .await
        .unwrap(); // audience still Commenter
    let member_ticket = preview_proof(&mut tx, &f.member, &f.id).await;
    let owner_ticket = preview_proof(&mut tx, &f.owner, &f.id).await;
    boards::sharing::audience(&mut tx, &f.owner, board_id, audience("specific".into()))
        .await
        .unwrap();
    consume_ticket(&mut tx, &f.artifact, &f.rev, &owner_ticket)
        .await
        .unwrap();
    boards::update_grant(&mut tx, &f.owner, board_id, member_grant(Some("viewer")))
        .await
        .unwrap();
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, &member_ticket)
            .await
            .is_err()
    );

    boards::sharing::audience(&mut tx, &f.owner, board_id, audience("organization".into()))
        .await
        .unwrap();
    let member_ticket = preview_proof(&mut tx, &f.member, &f.id).await;
    change_member(&mut tx, &f.owner, &f.migrated_org, "member", None, None)
        .await
        .unwrap();
    assert_eq!(
        authorize(&mut tx, &f.member, &f.id, Action::View)
            .await
            .unwrap()
            .role,
        ArtifactRole::Viewer
    );
    assert!(
        consume_ticket(&mut tx, &f.artifact, &f.rev, &member_ticket)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn hosted_notifications_follow_effective_access_and_ignore_own_messages() {
    use crate::store::notification_preferences::hosted_items;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    set_audience(
        &mut tx,
        &f.owner,
        &f.id,
        Audience {
            audience: "organization".into(),
            organization_role: ArtifactRole::Commenter,
        },
    )
    .await
    .unwrap();
    let comment = agent_comment(
        &mut tx,
        &f.owner,
        &f.id,
        &Uuid::new_v4().to_string(),
        "Target".into(),
        "Owner feedback\nMore detail",
    )
    .await
    .unwrap();
    let actor = actor(&mut tx, &f.member, false).await.unwrap();
    let (reply, _) = Store::reply_in(
        &mut tx,
        &f.id,
        &comment.thread,
        &Uuid::new_v4().to_string(),
        "Member reply",
        actor,
        false,
    )
    .await
    .unwrap();
    let automation = issue_automation(&mut tx, &f.owner, &f.id, ArtifactRole::Commenter, 600)
        .await
        .unwrap();
    let agent = credential(&mut tx, automation["id"].as_str().unwrap())
        .await
        .unwrap();
    agent_comment(
        &mut tx,
        &agent,
        &f.id,
        &Uuid::new_v4().to_string(),
        "Other target".into(),
        "Owner automation",
    )
    .await
    .unwrap();
    let notices = |items| serde_json::to_value(items).unwrap();
    let owner = notices(hosted_items(&mut tx, &f.owner, &[]).await.unwrap());
    assert_eq!(owner.as_array().unwrap().len(), 1);
    assert_eq!(owner[0]["body"], "Member reply");
    assert_eq!(owner[0]["reply"], true);
    assert!(owner[0]["id"].as_str().unwrap().ends_with(&reply.id));
    let member = notices(hosted_items(&mut tx, &f.member, &[]).await.unwrap());
    assert_eq!(member.as_array().unwrap().len(), 2);
    assert!(
        member
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["body"] == "Owner feedback" && item["agent"] == false)
    );
    assert!(
        member
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["body"] == "Owner automation" && item["agent"] == true)
    );
    use crate::store::notification_preferences::Quiet;
    // Quiet intervals apply before the latest-100 limit. Old eligible notices
    // stay visible even if newer messages fill the result with suppressed ones.
    let january_2 = 1767312000000;
    let january_3 = 1767398400000;
    sqlx::query(
        "UPDATE threads SET created_at='2026-01-01T00:00:00.000Z' WHERE review=$1 AND thread=$2",
    )
    .bind(&f.id)
    .bind(&comment.thread)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE threads SET created_at='2026-01-02T00:00:00.000Z' WHERE review=$1 AND thread!=$2",
    )
    .bind(&f.id)
    .bind(&comment.thread)
    .execute(&mut *tx)
    .await
    .unwrap();
    let quiet = [Quiet {
        review: None,
        from: january_2,
        until: Some(january_3),
    }];
    let filtered = notices(hosted_items(&mut tx, &f.member, &quiet).await.unwrap());
    assert_eq!(filtered.as_array().unwrap().len(), 1);
    assert_eq!(filtered[0]["body"], "Owner feedback");
    let agent_actor =
        serde_json::to_string(&super::actor(&mut tx, &agent, true).await.unwrap()).unwrap();
    for _ in 0..101 {
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO replies(review,thread,id,attempt,body,actor,created_at)
                     VALUES($1,$2,$3,$4,'Suppressed',$5,'2026-01-02T01:00:00.000Z')",
        )
        .bind(&f.id)
        .bind(&comment.thread)
        .bind(&id)
        .bind(&id)
        .bind(&agent_actor)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    assert_eq!(
        hosted_items(&mut tx, &f.member, &[]).await.unwrap().len(),
        100
    );
    let filtered = notices(hosted_items(&mut tx, &f.member, &quiet).await.unwrap());
    assert_eq!(filtered.as_array().unwrap().len(), 1);
    assert_eq!(filtered[0]["body"], "Owner feedback");
    let review_quiet = [Quiet {
        review: Some(Uuid::parse_str(&f.id).unwrap()),
        from: 0,
        until: Some(january_2),
    }];
    let review_filtered = notices(
        hosted_items(&mut tx, &f.member, &review_quiet)
            .await
            .unwrap(),
    );
    assert!(
        review_filtered
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["body"] != "Owner feedback")
    );
    let invalid = [Quiet {
        review: None,
        from: january_3,
        until: Some(january_2),
    }];
    assert!(matches!(
        hosted_items(&mut tx, &f.member, &invalid).await,
        Err(StoreError::Invalid)
    ));
    sqlx::query("DELETE FROM replies WHERE review=$1 AND body='Suppressed'")
        .bind(&f.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(
        hosted_items(&mut tx, &f.outsider, &[])
            .await
            .unwrap()
            .is_empty()
    );
    assert!(matches!(
        hosted_items(&mut tx, &agent, &[]).await,
        Err(StoreError::Forbidden)
    ));
    set_audience(
        &mut tx,
        &f.owner,
        &f.id,
        Audience {
            audience: "specific".into(),
            organization_role: ArtifactRole::Viewer,
        },
    )
    .await
    .unwrap();
    assert!(
        hosted_items(&mut tx, &f.member, &[])
            .await
            .unwrap()
            .is_empty()
    );
    grant(&mut tx, &f.id, "member", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    assert_eq!(
        hosted_items(&mut tx, &f.member, &[]).await.unwrap().len(),
        2
    );
    sqlx::query("UPDATE threads SET deleted=1 WHERE review=$1 AND thread=$2")
        .bind(&f.id)
        .bind(&comment.thread)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(
        hosted_items(&mut tx, &f.member, &[]).await.unwrap().len(),
        1
    );
    sqlx::query("UPDATE hosted_credentials SET revoked_at=unixepoch() WHERE id=$1")
        .bind(&f.member.credential_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(matches!(
        hosted_items(&mut tx, &f.member, &[]).await,
        Err(StoreError::Unauthorized)
    ));
}

#[tokio::test]
async fn catalog_rename_requires_management_and_preserves_the_revision() {
    use crate::store::boards::{self, deletion::Resource};
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let board = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Original"})).unwrap(),
    )
    .await
    .unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Editor, false)
        .await
        .unwrap();
    boards::update_grant(
        &mut tx,
        &f.owner,
        &board.id,
        serde_json::from_value(json!({"user_id":"member","role":"editor"})).unwrap(),
    )
    .await
    .unwrap();
    for (resource, id) in [(Resource::Review, &f.id), (Resource::Board, &board.id)] {
        assert!(matches!(
            boards::rename(&mut tx, Some(&f.member), resource, id, "Changed", false).await,
            Err(StoreError::Forbidden)
        ));
        assert!(matches!(
            boards::rename(&mut tx, Some(&f.owner), resource, id, "  ", false).await,
            Err(StoreError::Invalid)
        ));
        boards::rename(&mut tx, Some(&f.owner), resource, id, "Renamed", false)
            .await
            .unwrap();
    }
    let changed = list(&mut tx, &f.member).await.unwrap();
    assert_eq!(changed[0].title, "Renamed");
    assert_eq!(changed[0].revision, f.rev);
    let updated = f
        .store
        .prepare_revision(doc("updated"), Some(&f.id), None)
        .await
        .unwrap();
    let (_, revision, _, title, _) = publish(
        &f.store,
        &mut tx,
        &f.member,
        updated,
        Some(&f.id),
        Some("Changed"),
        None,
    )
    .await
    .unwrap();
    assert_ne!(revision, f.rev);
    assert_eq!(title, "Renamed");
    let entry = boards::list(&mut tx, Some(&f.member)).await.unwrap();
    assert_eq!(entry[0].version, board.version + 1);
    assert_eq!(serde_json::to_value(&entry[0]).unwrap()["title"], "Renamed");
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn catalog_omits_unknown_owners_and_identity_fallbacks() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "outsider", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    for name in [
        "owner@example.org",
        "  Owner@EXAMPLE.org  ",
        "other@example.net",
        "Ana <other@example.net>",
        "Scena user",
        "  ",
    ] {
        sqlx::query("UPDATE hosted_users SET display_name=$1 WHERE id='owner'")
            .bind(name)
            .execute(&mut *tx)
            .await
            .unwrap();
        let reviews = list(&mut tx, &f.owner).await.unwrap();
        assert!(reviews[0].created_by_me);
        assert!(json!(reviews)[0].get("owner_name").is_none());
        let shared = list(&mut tx, &f.outsider).await.unwrap();
        assert_eq!(shared[0].review, f.id);
        assert!(json!(shared)[0].get("owner_name").is_none());
    }
    sqlx::query("UPDATE hosted_users SET display_name='Ana Silva' WHERE id='owner'")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("INSERT INTO hosted_migrated_artifacts(artifact,organization_id) VALUES ($1,$2)")
        .bind(&f.artifact)
        .bind(&f.migrated_org)
        .execute(&mut *tx)
        .await
        .unwrap();
    let reviews = list(&mut tx, &f.owner).await.unwrap();
    assert!(!reviews[0].created_by_me);
    assert!(reviews[0].owner_name.is_none());
}

#[tokio::test]
async fn catalog_organizations_follow_resource_grants() {
    use crate::store::boards;
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    let board = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Shared canvas"})).unwrap(),
    )
    .await
    .unwrap();
    let hidden = boards::create(
        &mut tx,
        Some(&f.owner),
        serde_json::from_value(json!({"title":"Private canvas"})).unwrap(),
    )
    .await
    .unwrap();
    let (direct, _, _, _, _) = publish(
        &f.store,
        &mut tx,
        &f.owner,
        f.store
            .prepare_revision(doc("direct"), None, None)
            .await
            .unwrap(),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert!(list(&mut tx, &f.outsider).await.unwrap().is_empty());
    assert!(
        boards::list(&mut tx, Some(&f.outsider))
            .await
            .unwrap()
            .is_empty()
    );
    grant(&mut tx, &direct, "outsider", ArtifactRole::Editor, true)
        .await
        .unwrap();
    publish(
        &f.store,
        &mut tx,
        &f.outsider,
        f.store
            .prepare_revision(doc("updated"), None, None)
            .await
            .unwrap(),
        Some(&direct),
        None,
        None,
    )
    .await
    .unwrap();
    assert!(
        list(&mut tx, &f.owner)
            .await
            .unwrap()
            .iter()
            .any(|item| item.review == direct && item.created_by_me)
    );
    assert!(
        boards::list(&mut tx, Some(&f.owner))
            .await
            .unwrap()
            .iter()
            .any(|item| item.id == board.id && item.created_by_me == Some(true))
    );
    grant(&mut tx, &direct, "outsider", ArtifactRole::Viewer, false)
        .await
        .unwrap();
    boards::mutate(
        &mut tx,
        Some(&f.owner),
        &board.id,
        serde_json::from_value(json!({"version":board.version,"put":[
            {"id":"ref","kind":"artifact","x":0,"y":0,"w":80,"h":50,"review":f.id}
        ]}))
        .unwrap(),
        None,
    )
    .await
    .unwrap();
    request_access_for(AccessKind::Board, &mut tx, &f.outsider, &board.id, "Join")
        .await
        .unwrap();
    let overview = boards::sharing::management(&mut tx, &f.owner, &board.id)
        .await
        .unwrap();
    decide_for(
        AccessKind::Board,
        &mut tx,
        &f.owner,
        &board.id,
        overview["requests"][0]["id"].as_str().unwrap(),
        Decision {
            decision: "approve".into(),
            role: Some(ArtifactRole::Viewer),
        },
    )
    .await
    .unwrap();
    sqlx::query("UPDATE hosted_users SET display_name='Ana Silva' WHERE id='owner'")
        .execute(&mut *tx)
        .await
        .unwrap();
    let reviews = list(&mut tx, &f.outsider).await.unwrap();
    assert_eq!(reviews.len(), 2);
    assert!(reviews.iter().any(|item| item.review == direct));
    assert!(reviews.iter().any(|item| item.review == f.id));
    for item in reviews {
        assert_eq!(item.owner_name.as_deref(), Some("Ana Silva"));
        assert!(!item.created_by_me);
        let org = item.organization.unwrap();
        assert_eq!(org.id, f.migrated_org);
        assert_eq!(org.name, "Imported");
    }
    let canvases = boards::list(&mut tx, Some(&f.outsider)).await.unwrap();
    assert_eq!(canvases.len(), 1);
    assert_eq!(canvases[0].created_by_me, Some(false));
    assert_eq!(canvases[0].id, board.id);
    assert_ne!(canvases[0].id, hidden.id);
    assert_eq!(
        canvases[0].organization.as_ref().unwrap().id,
        f.migrated_org
    );
    assert_eq!(canvases[0].organization.as_ref().unwrap().name, "Imported");
    boards::sharing::audience(
        &mut tx,
        &f.owner,
        &board.id,
        Audience {
            audience: "organization".into(),
            organization_role: ArtifactRole::Viewer,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        boards::list(&mut tx, Some(&f.member)).await.unwrap()[0]
            .organization
            .as_ref()
            .unwrap()
            .id,
        f.migrated_org
    );
    assert_eq!(
        list(&mut tx, &f.member).await.unwrap()[0]
            .organization
            .as_ref()
            .unwrap()
            .id,
        f.migrated_org
    );
    boards::update_grant(
        &mut tx,
        &f.owner,
        &board.id,
        serde_json::from_value(json!({"user_id":"outsider","role":null})).unwrap(),
    )
    .await
    .unwrap();
    assert!(
        boards::list(&mut tx, Some(&f.outsider))
            .await
            .unwrap()
            .is_empty()
    );
    let reviews = list(&mut tx, &f.outsider).await.unwrap();
    assert_eq!(reviews.len(), 1);
    assert_eq!(reviews[0].review, direct);
}
