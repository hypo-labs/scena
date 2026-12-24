use super::*;
use crate::store::catalog::Published;
use boards::deletion::{Resource, delete};

async fn post(http: &Http, path: &str, token: &str, body: &Value) -> reqwest::Response {
    http.post(path)
        .bearer_auth(token)
        .json(body)
        .send()
        .await
        .unwrap()
}

async fn accepted(response: reqwest::Response) -> Value {
    response.error_for_status().unwrap().json().await.unwrap()
}

async fn import(f: &Fixture, attempt: Uuid, allowed: Vec<String>) -> Result<Published> {
    f.store
        .publish_with_connect(
            doc(r#"<meta name="scena:connect" content="https://api.example.org">Live data"#),
            None,
            Some("Dashboard"),
            allowed,
            Some(attempt),
            Some((&f.owner, None)),
        )
        .await
}

#[tokio::test]
async fn failed_receipt_write_rolls_back_the_import_and_allows_retry() {
    let f = Fixture::new().await;
    let attempt = Uuid::new_v4();
    let publish = || import(&f, attempt, vec!["https://api.example.org".into()]);
    // Allow receipt lookup but force the final insert to fail.
    sqlx::query("ALTER TABLE catalog_attempts ADD COLUMN required_value TEXT NOT NULL")
        .execute(f.store.pool())
        .await
        .unwrap();
    assert!(matches!(
        publish().await,
        Err(StoreError::Storage(sqlx::Error::Database(error)))
            if error.kind() == sqlx::error::ErrorKind::NotNullViolation
    ));
    let counts: (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM registrations WHERE review != $1),
                (SELECT count(*) FROM revisions WHERE artifact != $2),
                (SELECT count(*) FROM preview_connections),
                (SELECT count(*) FROM access_audit WHERE event='connect_approval'),
                (SELECT count(*) FROM catalog_attempts)",
    )
    .bind(&f.id)
    .bind(&f.artifact)
    .fetch_one(f.store.pool())
    .await
    .unwrap();
    assert_eq!(counts, (0, 0, 0, 0, 0));

    sqlx::query("ALTER TABLE catalog_attempts DROP COLUMN required_value")
        .execute(f.store.pool())
        .await
        .unwrap();
    let created = publish().await.unwrap();
    assert!(created.changed);
    let replay = publish().await.unwrap();
    assert!(!replay.changed);
    assert_eq!(replay.review_id, created.review_id);
    assert_eq!(replay.connect_allowed, ["https://api.example.org"]);
}

#[tokio::test]
async fn import_replay_after_reopen_preserves_revocation_and_later_revisions() {
    let mut f = Fixture::new().await;
    let attempt = Uuid::new_v4();
    let allowed = vec!["https://api.example.org".into()];
    let created = import(&f, attempt, allowed.clone()).await.unwrap();
    assert!(
        f.store
            .set_connection_grant(&created.review_id, &created.revision, &[])
            .await
            .unwrap()
    );
    f.store.pool().close().await;
    f.store = f.database.open().await;

    // The original input still identifies the attempt, even after revocation.
    assert!(matches!(
        import(&f, attempt, vec![]).await,
        Err(StoreError::Conflict)
    ));
    let replay = import(&f, attempt, allowed.clone()).await.unwrap();
    assert!(!replay.changed);
    assert_eq!(replay.review_id, created.review_id);
    assert_eq!(replay.version, created.version + 1);
    assert!(replay.connect_allowed.is_empty());
    let stored = f.store.snapshot(&created.review_id).await.unwrap();
    assert!(
        f.store
            .connection_grant(&stored.artifact, &stored.revision)
            .await
            .unwrap()
            .is_none()
    );

    let edited = f
        .store
        .publish_with_connect(
            doc("Offline"),
            Some(&created.review_id),
            Some("Snapshot"),
            vec![],
            None,
            Some((&f.owner, None)),
        )
        .await
        .unwrap();
    let replay = import(&f, attempt, allowed).await.unwrap();
    assert!(!replay.changed);
    assert_eq!(replay.review_id, created.review_id);
    assert_eq!(replay.revision, edited.revision);
    assert_eq!(replay.version, edited.version);
    assert_eq!(replay.title, "Snapshot");
    assert!(replay.connect_allowed.is_empty());
}

#[tokio::test]
async fn invalid_canvas_import_leaves_the_attempt_and_automatic_title_available() {
    let f = Fixture::new().await;
    let http = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let path = "/api/boards";
    let shape = json!({"id":"box","kind":"rect","x":0,"y":0,"w":10,"h":10});
    let mut body = json!({
        "attempt":Uuid::new_v4(), "title":"Untitled canvas", "automatic_title":true,
        "objects":[shape,shape]
    });
    // The initial graph is validated after the board and its receipt are inserted.
    assert_eq!(post(&http, path, &owner, &body).await.status(), 400);
    body["objects"] = json!([shape]);
    let saved = accepted(post(&http, path, &owner, &body).await).await;
    assert_eq!(saved["title"], "Untitled canvas");
    assert_eq!(
        accepted(post(&http, path, &owner, &body).await).await,
        saved
    );

    body.as_object_mut().unwrap().remove("attempt");
    let next = accepted(post(&http, path, &owner, &body).await).await;
    assert_eq!(next["title"], "Untitled canvas 2");
    assert_ne!(next["id"], saved["id"]);
}

#[tokio::test]
async fn catalog_retries_preserve_current_access_and_do_not_resurrect_deleted_items() {
    let f = Fixture::new().await;
    hosted_publication::install(f.store.pool()).await.unwrap();
    // Start from an existing catalog without receipts.
    sqlx::query("DROP TABLE catalog_attempts")
        .execute(f.store.pool())
        .await
        .unwrap();
    match &f.database {
        Database::Sqlite(_) => f.store.init_access().await.unwrap(),
        Database::Postgres(_) => {
            sqlx::query("UPDATE scena_schema SET version=10")
                .execute(f.store.pool())
                .await
                .unwrap();
        }
    }
    let http = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let member = cli(&f.store, "member").await;
    let mut tx = f.store.access_tx().await.unwrap();
    let second = create_org(&mut tx, &f.owner, "Another", "owner", true)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    // Both operations and both accounts intentionally use the same UUID.
    let attempt = Uuid::new_v4();
    for (path, key, resource, body) in [
        (
            "/api/boards",
            "id",
            Resource::Board,
            json!({
                "attempt":attempt, "organization_id":f.migrated_org,
                "title":"Untitled canvas", "automatic_title":true
            }),
        ),
        (
            "/api/publish",
            "review_id",
            Resource::Review,
            json!({
                "attempt":attempt, "organization_id":f.migrated_org,
                "title":"Document", "html":"<!doctype html><html><body>Original</body></html>"
            }),
        ),
    ] {
        let (a, b) = tokio::join!(
            post(&http, path, &owner, &body),
            post(&http, path, &owner, &body)
        );
        let original = accepted(a).await;
        assert_eq!(original, accepted(b).await);
        let id = original[key].as_str().unwrap();
        let other = accepted(post(&http, path, &member, &body).await).await;
        let other_id = other[key].as_str().unwrap();
        assert_ne!(id, other_id);

        let mut changed = body.clone();
        changed["organization_id"] = second["id"].clone();
        assert_eq!(post(&http, path, &owner, &changed).await.status(), 422);
        let mut changed = body.clone();
        match resource {
            Resource::Board => changed["automatic_title"] = json!(false),
            Resource::Review => {
                changed["review"] = json!(id);
                assert_eq!(post(&http, path, &owner, &changed).await.status(), 400);
                changed = body.clone();
                changed["html"] = json!("<!doctype html><html><body>Changed</body></html>");
            }
        }
        assert_eq!(post(&http, path, &owner, &changed).await.status(), 422);

        let mut tx = f.store.access_tx().await.unwrap();
        delete(&mut tx, Some(&f.member), resource, other_id)
            .await
            .unwrap();
        boards::rename(&mut tx, Some(&f.owner), resource, id, "Renamed", false)
            .await
            .unwrap();
        match resource {
            Resource::Board => {
                boards::grant(&mut tx, id, "owner", Some(ArtifactRole::Viewer), false)
                    .await
                    .unwrap()
            }
            Resource::Review => grant(&mut tx, id, "owner", ArtifactRole::Viewer, false)
                .await
                .unwrap(),
        }
        tx.commit().await.unwrap();
        assert_eq!(post(&http, path, &member, &body).await.status(), 404);
        let current = accepted(post(&http, path, &owner, &body).await).await;
        assert_eq!(current[key], id);
        assert_eq!(current["title"], "Renamed");
        if matches!(resource, Resource::Board) {
            assert_eq!(current["can_delete"], false);
        }

        let mut tx = f.store.access_tx().await.unwrap();
        match resource {
            Resource::Board => boards::grant(&mut tx, id, "owner", None, false)
                .await
                .unwrap(),
            Resource::Review => {
                sqlx::query("DELETE FROM artifact_grants WHERE review=$1 AND user_id='owner'")
                    .bind(id)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
        }
        tx.commit().await.unwrap();
        assert_eq!(post(&http, path, &owner, &body).await.status(), 404);
    }
}

#[tokio::test]
async fn external_import_replay_never_reuploads_a_committed_revision() {
    let mut f = Fixture::new().await;
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    f.store.1 = artifacts::ArtifactStore::filesystem(&root).await.unwrap();
    let http = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let path = "/api/publish";
    let body = json!({"attempt":Uuid::new_v4(), "html":doc("external").html});
    let board = json!({"attempt":Uuid::new_v4(), "title":"Original"});
    let created = accepted(post(&http, "/api/boards", &owner, &board).await).await;
    let original = accepted(post(&http, path, &owner, &body).await).await;

    // Replays use the original resource, even after the account loses its default organization.
    let mut tx = f.store.access_tx().await.unwrap();
    create_org(&mut tx, &f.owner, "Another", "owner", true)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        accepted(post(&http, "/api/boards", &owner, &board).await).await,
        created
    );
    let key = root
        .join("sha256")
        .join(original["revision"].as_str().unwrap());
    std::fs::remove_file(&key).unwrap();
    let replay = accepted(post(&http, path, &owner, &body).await).await;
    assert_eq!(replay, original);
    assert!(!key.exists());
}
