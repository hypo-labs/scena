use super::*;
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
