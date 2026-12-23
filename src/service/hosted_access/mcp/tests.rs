use super::*;
use crate::{
    service::{hosted_access, hosted_auth::HostedAuth},
    store::{Store, hosted_auth},
};
use serde_json::Value;

#[tokio::test]
async fn read_scope_omits_write_routes_and_publish_rejects_network_grants() {
    let (_dir, writer) = caller().await;
    let reader = Caller {
        write: false,
        ..writer.clone()
    };
    let read_routes = router(&reader);
    let write_routes = router(&writer);
    assert_eq!(read_routes.list_all().len(), 7);
    assert_eq!(write_routes.list_all().len(), 10);
    for tool in write_routes.list_all() {
        let read = tool.annotations.unwrap().read_only_hint.unwrap();
        assert_eq!(read, read_routes.has_route(&tool.name));
        assert_eq!(
            read,
            !matches!(tool.name.as_ref(), "publish" | "comment" | "reply")
        );
        assert!(tool.description.is_some());
    }
    let publish = &write_routes.get("publish").unwrap().input_schema;
    assert_eq!(publish["required"], json!(["html"]));
    assert!(publish["properties"].get("allow_connect").is_none());
    let feedback = &read_routes.get("read_feedback").unwrap().input_schema;
    assert_eq!(feedback["required"], json!(["review_id"]));
    assert!(feedback["properties"].get("offset").is_some());
    assert!(
        serde_json::from_value::<PublishHtml>(json!({
            "html":"<html></html>", "allow_connect":["https://api.example.org"]
        }))
        .is_err()
    );
}

pub(super) async fn caller() -> (tempfile::TempDir, Caller) {
    let directory = tempfile::tempdir().unwrap();
    hosted_auth::init(directory.path()).await.unwrap();
    let store = Store::open_protected(directory.path()).await.unwrap();
    store.init_access().await.unwrap();
    sqlx::raw_sql(
        "
        INSERT INTO hosted_users(id,issuer,subject,display_name) VALUES('user','local','u','Alex');
        INSERT INTO hosted_organizations(id,name) VALUES('org','Example');
        INSERT INTO hosted_memberships(org_id,user_id,role) VALUES('org','user','member');
    ",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let token = hosted_auth::random_token().unwrap();
    sqlx::query(
        "INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at)
        VALUES('cli','user','cli',$1,unixepoch()+3600)",
    )
    .bind(hosted_auth::credential_digest(&token))
    .execute(store.pool())
    .await
    .unwrap();
    let principal = store
        .hosted_principal(&token, false)
        .await
        .unwrap()
        .unwrap();
    let app = HostedAuth::test_app(store, "https://app.test", "https://preview.test").unwrap();
    (
        directory,
        Caller {
            app,
            principal,
            write: true,
            canvas_read: false,
            canvas_write: false,
            placement_write: false,
            submissions_read: false,
            submissions_write: false,
        },
    )
}

pub(super) fn arguments<T: serde::de::DeserializeOwned>(value: Value) -> Parameters<T> {
    Parameters(serde_json::from_value(value).unwrap())
}

#[tokio::test]
async fn published_revisions_use_cli_validation_storage_and_permissions() {
    let (_dir, c) = caller().await;
    let invalid = arguments(json!({"html": "<html><img src='https://a.test/x'></html>"}));
    assert!(matches!(
        Tools.publish(Extension(c.clone()), invalid).await,
        Err(StoreError::Invalid)
    ));
    let html = "<!doctype html><html><body>🌎 café</body></html>";
    let published = Tools
        .publish(Extension(c.clone()), arguments(json!({"html":html})))
        .await
        .unwrap()
        .structured_content
        .unwrap();
    let id = published["review_id"].as_str().unwrap();
    let (_, source, digest) = hosted_access::export_revision(&c.app, &c.principal, id, None)
        .await
        .unwrap();
    assert_eq!(source, html);
    assert_eq!(digest, published["revision"]);
    let update = arguments(json!({"html":html.replace("café", "tea"), "review_id":id}));
    Tools.publish(Extension(c.clone()), update).await.unwrap();
    let offset = html.find('🌎').unwrap();
    let page = arguments(json!({"review_id":id,"revision":digest,"offset":offset,"limit":6}));
    let result = Tools
        .read_html(Extension(c.clone()), page)
        .await
        .unwrap()
        .structured_content
        .unwrap();
    assert_eq!(result["html"], "🌎 café");
    assert_eq!(result["next_offset"], offset + 6);
    sqlx::query("UPDATE artifact_grants SET role='viewer',manage=0")
        .execute(c.app.store.pool())
        .await
        .unwrap();
    let update = arguments(json!({"html":html,"review_id":id}));
    assert!(matches!(
        Tools.publish(Extension(c.clone()), update).await,
        Err(StoreError::Forbidden)
    ));
    c.app
        .store
        .revoke_credential(&c.principal.credential_id)
        .await
        .unwrap();
    let page = arguments(json!({"review_id":id}));
    assert!(matches!(
        Tools.read_html(Extension(c), page).await,
        Err(StoreError::Unauthorized)
    ));
}

#[tokio::test]
async fn stale_comments_reject_new_attempts_but_recover_accepted_ones() {
    let (_dir, c) = caller().await;
    let html = "<!doctype html><html><body><p data-scena-anchor='x'>Test</p></body></html>";
    let published = Tools
        .publish(Extension(c.clone()), arguments(json!({"html":html})))
        .await
        .unwrap()
        .structured_content
        .unwrap();
    let id = &published["review_id"];
    let revision = &published["revision"];
    let comment = |attempt: Uuid| {
        arguments(json!({
            "review_id":id, "revision":revision, "anchor":"x", "body":"Question", "attempt":attempt
        }))
    };
    let attempt = Uuid::new_v4();
    let accepted = Tools
        .comment(Extension(c.clone()), comment(attempt))
        .await
        .unwrap();
    let update =
        arguments(json!({"review_id":id, "html":html.replace(" data-scena-anchor='x'", "")}));
    Tools.publish(Extension(c.clone()), update).await.unwrap();

    assert!(matches!(
        Tools
            .comment(Extension(c.clone()), comment(Uuid::new_v4()))
            .await,
        Err(StoreError::Stale)
    ));
    let retry = Tools.comment(Extension(c), comment(attempt)).await.unwrap();
    assert_eq!(retry.structured_content, accepted.structured_content);
}

#[tokio::test]
async fn cli_and_mcp_share_attempts_and_feedback_without_preview_or_identity_data() {
    let (_dir, c) = caller().await;
    let published = hosted_access::publish_revision(
        &c.app,
        &c.principal,
        Publish {
            html: "<!doctype html><html><body><p id='x' data-scena-anchor>Test</p></body></html>"
                .into(),
            title: None,
            review: None,
            organization_id: None,
            allow_connect: vec![],
        },
    )
    .await
    .unwrap();
    let id = published["review_id"].as_str().unwrap();
    let attempt = Uuid::new_v4().to_string();
    let thread = hosted_access::post_comment(
        &c.app,
        &c.principal,
        id,
        AgentComment {
            attempt: attempt.clone(),
            anchor: "x".into(),
            body: "Question".into(),
        },
        None,
    )
    .await
    .unwrap()
    .thread;
    let comment =
        arguments(json!({"review_id":id,"anchor":"x","body":"Question","attempt":attempt}));
    let saved = Tools
        .comment(Extension(c.clone()), comment)
        .await
        .unwrap()
        .structured_content
        .unwrap();
    assert_eq!(saved["thread_id"], thread);
    let attempt = Uuid::new_v4().to_string();
    let reply =
        arguments(json!({"review_id":id,"thread_id":thread,"body":"Answer","attempt":attempt}));
    let saved = Tools
        .reply(Extension(c.clone()), reply)
        .await
        .unwrap()
        .structured_content
        .unwrap();
    let retried =
        hosted_access::save_reply(&c.app, &c.principal, id, &thread, &attempt, "Answer", true)
            .await
            .unwrap();
    assert_eq!(saved["reply_id"], retried.id);
    let page = arguments(json!({"review_id":id,"thread_id":thread,"offset":1,"limit":1}));
    let result = Tools
        .read_feedback(Extension(c.clone()), page)
        .await
        .unwrap()
        .structured_content
        .unwrap();
    assert_eq!(
        result["messages"][0]["actor"],
        json!({"role":"agent","name":"Alex"})
    );
    assert_eq!(result["messages"][0]["reply_id"], retried.id);
    assert_eq!(result["messages"][0]["body"], "Answer");
    assert_eq!(result["next_offset"], Value::Null);
    for key in [
        "preview",
        "capabilities",
        "connect",
        "principal_id",
        "can_delete",
    ] {
        assert!(!result.to_string().contains(key));
    }
    let tickets: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM access_preview_tickets")
        .fetch_one(c.app.store.pool())
        .await
        .unwrap();
    assert_eq!(tickets, 0);
}
